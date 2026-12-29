import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { buildApp } from '../scripts/build.mjs';
import { localWorker, migrate } from '../scripts/runtime.mjs';

export async function fixture() {
  await buildApp();
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const password = randomBytes(24).toString('base64url');
  const verifier = createHash('sha256').update(password).digest('hex');
  const worker = localWorker({ origin, verifier, port, test: true });
  await migrate(worker);

  const request = (url, options = {}) => fetch(new URL(url, origin), {
    ...options, redirect: 'manual',
    headers: { ...(options.method && options.method !== 'GET' ? { Origin: origin } : {}), ...options.headers },
  });
  const jsonRequest = (url, body, headers, method = 'POST') => request(url, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });

  async function browserSession() {
    const response = await jsonRequest('/api/login', { password, remember: false });
    if (!response.ok) throw new Error(`ログインに失敗しました。${response.status} ${await response.text()}`);
    const cookie = response.headers.get('Set-Cookie').split(';')[0];
    return { cookie, async api(url, body, method) {
      const response = body === undefined ? await request(url, { headers: { Cookie: cookie } })
        : await jsonRequest(url, body, { Cookie: cookie }, method);
      if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
      return response.json();
    } };
  }

  async function oauthToken(cookie) {
    const redirect = 'http://127.0.0.1:49999/callback';
    const registration = await jsonRequest('/oauth/register', {
      client_name: 'カイリュー MCP 接続テスト', redirect_uris: [redirect],
      token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    });
    if (!registration.ok) throw new Error(`登録 ${registration.status} ${await registration.text()}`);
    const { client_id } = await registration.json();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = randomUUID();
    const params = {
      client_id, redirect_uri: redirect, response_type: 'code', state,
      code_challenge: challenge, code_challenge_method: 'S256',
      resource: origin + '/mcp', scope: 'tasks:manage',
    };
    const consent = await request('/oauth/authorize?' + new URLSearchParams(params), { headers: { Cookie: cookie } });
    const page = await consent.text();
    if (!consent.ok) throw new Error(`接続許可 ${consent.status} ${page}`);
    const handle = page.match(/name="handle" value="([^"]+)"/)?.[1];
    const consentCookie = consent.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const decision = await request('/oauth/authorize', {
      method: 'POST', headers: { Cookie: `${cookie}; ${consentCookie}` },
      body: new URLSearchParams({ handle, decision: 'approve' }),
    });
    if (decision.status !== 302) throw new Error(`接続許可の処理 ${decision.status} ${await decision.text()}`);
    const callback = new URL(decision.headers.get('Location'));
    const code = callback.searchParams.get('code');
    if (!code || callback.searchParams.get('state') !== state || callback.searchParams.get('iss') !== origin) throw new Error('コールバックが無効です。');
    const tokenParams = { client_id, redirect_uri: redirect, grant_type: 'authorization_code', code, code_verifier: verifier, resource: origin + '/mcp' };
    const tokenResponse = await request('/oauth/token', { method: 'POST', body: new URLSearchParams(tokenParams) });
    if (!tokenResponse.ok) throw new Error(`トークン発行 ${tokenResponse.status} ${await tokenResponse.text()}`);
    return { ...(await tokenResponse.json()), client_id };
  }

  return { origin, password, worker, oauthToken, browserSession, request, jsonRequest, close: () => worker.dispose() };
}
