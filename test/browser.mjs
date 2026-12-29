import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { chromium, devices, expect } from '@playwright/test';
import { fixture } from './fixture.mjs';

const app = await fixture();
const out = process.env.KAIRYU_SCREENSHOTS ?? '.local/screenshots';
await mkdir(out, { recursive: true });
const executablePath = process.env.CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const browser = await chromium.launch({ executablePath });
const unexpected = [];
const time = 11000;

async function login(page) {
  page.on('pageerror', error => unexpected.push(error.message));
  await page.goto(app.origin);
  await page.getByLabel('合言葉', { exact: true }).fill(app.password);
  await page.getByRole('button', { name: 'タスク箱を開く' }).click();
  await expect(page.locator('#app')).toBeVisible();
}
async function open(page, title) {
  await page.locator('#task-list').getByRole('button', { name: new RegExp(title) }).click();
  await expect(page.locator('#task-title')).toHaveText(title);
  await expect(page.locator('#task-menu')).toBeVisible();
}
async function make(page, body) {
  await page.getByRole('button', { name: '新規タスク' }).click();
  await page.getByLabel('最初の依頼').fill(body);
  await page.getByRole('button', { name: '作成', exact: true }).click();
  await expect(page.locator('#task-title')).toHaveText(body.split('\n')[0]);
  await expect(page.locator('#task-menu')).toBeVisible();
}

try {
  const { api, cookie } = await app.browserSession();
  const { access_token: access } = await app.oauthToken(cookie);
  const headers = { Authorization: `Bearer ${access}`, Accept: 'application/json, text/event-stream' };
  let rpcId = 0;
  async function dot(name, args) {
    const response = await app.jsonRequest('/mcp', {
      jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args },
    }, headers);
    assert.equal(response.status, 200, await response.clone().text());
    const data = (await response.json()).result;
    assert.ok(data && !data.isError, JSON.stringify(data));
    return data.structuredContent;
  }
  const context = await browser.newContext({ ...devices['iPad Pro 11 landscape'], viewport: { width: 1366, height: 1024 },
    permissions: ['clipboard-read', 'clipboard-write'] });
  const ipad = await context.newPage();
  await login(ipad);
  await ipad.getByRole('button', { name: '設定', exact: true }).click();
  await ipad.getByLabel('カイリューの画像').setInputFiles('web/icon-192.png');
  await expect(ipad.locator('#avatar img')).toBeVisible();
  const changedIcon = ipad.waitForResponse(response => response.url().endsWith('/api/app-icon') && response.request().method() === 'PUT');
  await ipad.getByLabel('アプリアイコン', { exact: true }).setInputFiles('web/icon-512.png');
  assert.equal((await changedIcon).status(), 200);
  const customManifest = await ipad.request.get(app.origin + '/manifest.webmanifest');
  assert.ok((await customManifest.json()).icons.every(icon => icon.src.startsWith('/api/app-icon?')));
  const customAsset = await ipad.request.get(app.origin + '/api/app-icon?size=512');
  assert.equal(customAsset.headers()['content-type'], 'image/png');
  await ipad.getByRole('button', { name: 'アプリアイコンを既定に戻す' }).click();
  await expect(ipad.locator('#toast')).toHaveText('アプリアイコンを既定に戻しました。');
  await ipad.getByRole('button', { name: '文字アイコンに戻す' }).click();
  await expect(ipad.locator('#avatar')).toHaveText('カ');
  await ipad.locator('#settings-close').click();
  await make(ipad, '週末の予定を整理\n京都への日帰り案をまとめてほしい。');
  const first = '週末の予定を整理';
  const second = '学校の提出物';
  const message = ipad.getByRole('textbox', { name: '依頼や返信を書く' });
  await message.fill('京都の下書き');
  await make(ipad, second + '\n提出順を整理する。');
  await expect(message).toHaveValue('');
  await message.fill('学校の下書き');
  await open(ipad, first);
  await expect(message).toHaveValue('京都の下書き');
  await expect(ipad.locator('#entries')).not.toContainText('提出順を整理');
  await open(ipad, second);
  await expect(message).toHaveValue('学校の下書き');
  await expect(ipad.locator('#entries')).not.toContainText('京都への日帰り');
  await ipad.reload();
  await open(ipad, first);
  await expect(message).toHaveValue('京都の下書き');
  await open(ipad, second);
  await expect(message).toHaveValue('学校の下書き');

  await open(ipad, first);
  await message.evaluate(node => {
    node.dispatchEvent(new CompositionEvent('compositionstart', { data: '京都' }));
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, isComposing: true, bubbles: true }));
    node.dispatchEvent(new CompositionEvent('compositionend', { data: '京都' }));
  });
  await expect(ipad.locator('#entries')).not.toContainText('京都の下書き');
  await expect(message).toHaveValue('京都の下書き');
  await ipad.getByRole('button', { name: '送信' }).click();
  await expect(ipad.locator('#entries')).toContainText('京都の下書き');
  await expect(message).toHaveValue('');
  await message.fill('電車で移動します。');
  await message.press('Meta+Enter');
  await expect(ipad.locator('#entries')).toContainText('電車で移動します。');

  const { tasks } = await api('/api/tasks');
  const a = tasks.find(task => task.title === first);
  const b = tasks.find(task => task.title === second);
  await api(`/api/tasks/${b.id}`, { pinned: true }, 'PATCH');
  const claim = await dot('claim_task', { task_id: a.id });
  await dot('post_update', {
    task_id: a.id, claim_token: claim.claim_token,
    body: '移動時間と混雑を確認しました。\n\n- 午前は東山\n- 午後は岡崎\n\n```text\n京都駅 → 岡崎\n```',
  });
  await dot('ask_user', { task_id: a.id, claim_token: claim.claim_token, body: '出発時刻は **9時** でよいですか？' });
  await expect(ipad.locator('#task-status')).toHaveText('確認待ち', { timeout: time });
  await expect(ipad.locator('#entries')).toContainText('出発時刻は');
  await ipad.getByRole('button', { name: 'コピー', exact: true }).click();
  await expect(ipad.getByRole('button', { name: 'コピー済み' })).toBeVisible();
  assert.match(await ipad.evaluate(() => navigator.clipboard.readText()), /京都駅 → 岡崎/);
  await message.fill('9時でお願いします。');
  await ipad.getByRole('button', { name: '送信' }).click();
  await expect(ipad.locator('#task-status')).toHaveText('未着手');

  const fresh = await dot('claim_task', { task_id: a.id });
  await dot('complete_task', { task_id: a.id, claim_token: fresh.claim_token, body: '9時出発で行程を確定しました。' });
  await expect(ipad.locator('#task-status')).toHaveText('完了', { timeout: time });
  await message.fill('雨天用の案も追加してください。');
  await ipad.getByRole('button', { name: '送信' }).click();
  await expect(ipad.locator('#task-status')).toHaveText('未着手');

  const branch = await api('/api/tasks', { body: '参考資料をまとめる', parent_id: a.id, summary: '京都の外出プランの参考資料。' });
  await api(`/api/tasks/${branch.task.id}`, { archived: true }, 'PATCH');
  const photo = await api('/api/tasks', { body: '写真の整理' });
  const photoClaim = await dot('claim_task', { task_id: photo.task.id });
  await dot('complete_task', { task_id: photo.task.id, claim_token: photoClaim.claim_token, body: 'アルバムごとに分類しました。' });
  const working = await api('/api/tasks', { body: '読書メモをまとめる' });
  await dot('claim_task', { task_id: working.task.id });
  const pending = await api('/api/tasks', { body: '図書館の予約を確認' });
  assert.ok(pending.task.id);
  await api('/api/tasks/main/messages', { body: 'タスク箱の運用メモ', message_id: randomUUID() });

  const final = await dot('claim_task', { task_id: a.id });
  await dot('ask_user', { task_id: a.id, claim_token: final.claim_token, body: '雨の場合は屋内の美術館を中心にしますか？' });
  await expect(ipad.locator('#entries')).toContainText('屋内の美術館', { timeout: time });
  await expect(ipad.locator('#task-list')).toContainText('写真の整理');
  await message.fill('美術館を中心にお願いします。');
  await ipad.locator('#thread-scroll').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await ipad.screenshot({ path: `${out}/ipad-1366.png` });
  await ipad.locator('#thread-scroll').evaluate(node => { node.scrollTop = 0; });
  await expect(ipad.locator('#avatar')).toBeInViewport();
  await ipad.screenshot({ path: `${out}/ipad-top-1366.png` });

  const mobile = await browser.newContext({ ...devices['iPhone 15'], colorScheme: 'dark' });
  const iphone = await mobile.newPage();
  await login(iphone);
  await iphone.getByRole('button', { name: 'タスク一覧を開く' }).click();
  await expect(iphone.locator('#sidebar')).toBeVisible();
  await iphone.screenshot({ path: `${out}/iphone-list-393.png` });
  await open(iphone, first);
  await expect(iphone.locator('#sidebar')).not.toBeVisible();
  await expect(iphone.locator('#entries')).toContainText('屋内の美術館');
  await expect(iphone.getByRole('button', { name: '送信' })).toBeVisible();
  await iphone.screenshot({ path: `${out}/iphone-393.png` });
  for (const page of [ipad, iphone]) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true);
    const compose = await page.locator('#composer').boundingBox();
    assert.ok(compose && compose.x >= 0 && compose.y + compose.height <= page.viewportSize().height);
  }
  assert.deepEqual(unexpected, []);
  console.log('iPad/iPhone表示、IME、Cmd+Enter、コードのコピー、履歴/下書きの分離、Dotのポーリング、完了と再開を確認しました。');
} finally {
  await browser.close();
  await app.close();
}
