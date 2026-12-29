import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fixture } from './fixture.mjs';

let app;
before(async () => { app = await fixture(); });
after(async () => { await app?.close(); });

test('匿名のタスクAPI・MCP書き込みを拒否してOAuthメタデータを返す', async () => {
  assert.equal((await app.request('/api/tasks')).status, 401);
  assert.equal((await app.jsonRequest('/api/tasks', { body: '匿名の依頼' })).status, 401);
  const request = { jsonrpc: '2.0', method: 'tools/call', id: 1, params: { name: 'complete_task', arguments: { task_id: 'main' } } };
  const response = await app.jsonRequest('/mcp', request, { Accept: 'application/json, text/event-stream' });
  assert.equal(response.status, 401);
  assert.match(response.headers.get('WWW-Authenticate'), /resource_metadata/);
  const metadata = await (await app.request('/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(metadata.resource, app.origin + '/mcp');
  assert.deepEqual(metadata.authorization_servers, [app.origin]);
  const server = await (await app.request('/.well-known/oauth-authorization-server')).json();
  assert.ok(server.code_challenge_methods_supported.includes('S256'));
  assert.equal(server.authorization_response_iss_parameter_supported, true);
  const rejectedOrigin = await fetch(app.origin + '/mcp', { method: 'POST', headers: { Origin: 'https://untrusted.example' } });
  assert.equal(rejectedOrigin.status, 403);
});

test('D1 の履歴・検索・要約は分離され、追記で完了から再開する', async () => {
  const { api } = await app.browserSession();
  const a = await api('/api/tasks', { body: '映画とA固有の依頼\n雨が降る場合の案' });
  const b = await api('/api/tasks', { body: '買い物とB固有の依頼' });
  const path = `/api/tasks/${a.task.id}`;
  const note = { body: 'A専用の追記', message_id: randomUUID() };
  await api(`${path}/messages`, note);
  await api(`${path}/messages`, note);
  await api(path, { status: 'done' }, 'PATCH');
  assert.equal((await api(path)).task.status, 'done');
  await api(`${path}/messages`, { body: 'Aだけを再開', message_id: randomUUID() });
  const reloaded = await api(path);
  assert.equal(reloaded.task.status, 'pending');
  assert.equal(reloaded.entries.filter(entry => entry.body === note.body).length, 1);
  assert.deepEqual(reloaded.entries.filter(entry => entry.kind === 'status').map(entry => entry.body), ['done', 'pending']);
  assert.deepEqual((await api(`/api/tasks/${b.task.id}`)).entries.map(entry => entry.body), ['買い物とB固有の依頼']);
  assert.equal((await api('/api/tasks?q=雨が降る場合の案')).tasks[0].id, a.task.id);
  const branch = await api('/api/tasks', { body: '分岐先だけの依頼', summary: '映画の予定を比較', parent_id: a.task.id });
  assert.deepEqual(branch.entries.map(entry => entry.body), ['映画の予定を比較', '分岐先だけの依頼']);
  await api(path, null, 'DELETE');
  assert.equal((await api(`/api/tasks/${branch.task.id}`)).task.parent_id, null);
  const synced = await api('/api/poll?after=0');
  assert.equal(synced.changed, true);
  assert.equal((await api(`/api/poll?after=${synced.cursor}`)).changed, false);
});

test('公式MCP SDKで7ツールを呼び出し、二重claim、質問、返信、完了まで通す', async () => {
  const { api, cookie } = await app.browserSession();
  const { task } = await api('/api/tasks', { body: 'MCPで作業するテスト' });
  const tokens = await app.oauthToken(cookie);
  const makeClient = async () => {
    const client = new Client({ name: 'kairyu-integration', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(app.origin + '/mcp'), {
      requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
    }));
    return client;
  };
  const client = await makeClient();
  const other = await makeClient();
  const invoke = (name, args) => client.callTool({ name, arguments: args });
  async function tool(name, args) {
    const result = await invoke(name, args);
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    return result.structuredContent;
  }
  try {
    const tools = (await client.listTools()).tools;
    assert.deepEqual(tools.map(tool => tool.name), ['list_tasks','get_task','claim_task','post_update','ask_user','complete_task','create_task']);
    assert.deepEqual(tools.map(tool => tool.annotations.readOnlyHint), [true, true, false, false, false, false, false]);
    assert.ok(tools.every(tool => tool.annotations.destructiveHint === false));
    assert.ok((await tool('list_tasks', { status: 'pending' })).tasks.some(item => item.id === task.id));
    assert.equal((await tool('get_task', { task_id: task.id })).entries[0].body, 'MCPで作業するテスト');
    const [one, two] = await Promise.all([
      invoke('claim_task', { task_id: task.id }),
      other.callTool({ name: 'claim_task', arguments: { task_id: task.id } }),
    ]);
    assert.equal([one, two].filter(result => result.isError === true).length, 1);
    const claim = (one.isError ? two : one).structuredContent.claim_token;
    const work = { task_id: task.id, claim_token: claim };
    assert.equal((await tool('post_update', { ...work, body: '資料を確認しました。' })).status, 'working');
    assert.equal((await tool('ask_user', { ...work, body: '優先順位を教えてください。' })).status, 'waiting');
    assert.equal((await api(`/api/tasks/${task.id}`)).task.unread, 1);
    assert.equal((await invoke('complete_task', { ...work, body: '期限切れの担当権' })).isError, true);
    await api(`/api/tasks/${task.id}/messages`, { body: '先に調査してください。', message_id: randomUUID() });
    assert.equal((await api(`/api/tasks/${task.id}`)).task.status, 'pending');
    const fresh = (await tool('claim_task', { task_id: task.id })).claim_token;
    assert.notEqual(fresh, claim);
    assert.equal((await tool('complete_task', { task_id: task.id, claim_token: fresh, body: '調査が完了しました。' })).status, 'done');
    assert.equal((await api(`/api/tasks/${task.id}`)).task.status, 'done');
    const sub = await tool('create_task', { parent_id: task.id, summary: '調査結果への対応', body: '優先事項の整理' });
    assert.deepEqual(sub.entries.map(entry => entry.body), ['調査結果への対応', '優先事項の整理']);
    const refresh = await app.request('/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token,
        client_id: tokens.client_id, resource: app.origin + '/mcp' }),
    });
    assert.equal(refresh.status, 200, await refresh.clone().text());
  } finally {
    await Promise.all([client.close(), other.close()]);
  }
});

test('端末追加コードは一度だけ使え、ログイン試行を制限する', async () => {
  const { api } = await app.browserSession();
  const { code } = await api('/api/device/new', {});
  const responses = await Promise.all(Array.from({ length: 2 }, () => app.jsonRequest('/api/device/redeem', { code, remember: true })));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 401]);
  const cookie = responses.find(response => response.ok).headers.get('Set-Cookie');
  assert.match(cookie, /HttpOnly; SameSite=Lax; Max-Age=15552000/);
  const attempts = [];
  for (let n = 0; n < 9; n++) attempts.push((await app.jsonRequest('/api/login', { password: '無効', remember: false })).status);
  assert.ok(attempts.includes(401));
  assert.equal(attempts.at(-1), 429);
});
