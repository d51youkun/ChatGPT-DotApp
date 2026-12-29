import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';

const name = process.argv[2] === '--production' ? 'production' : 'local';
await mkdir('.local', { recursive: true, mode: 0o700 });
const phrase = randomBytes(24).toString('base64url');
const OWNER_KEY_HASH = createHash('sha256').update(phrase).digest('hex');
try {
  await writeFile(`.local/${name}-login.txt`, phrase + '\n', { mode: 0o600, flag: 'wx' });
  await writeFile(`.local/${name}.json`, JSON.stringify({ OWNER_KEY_HASH }) + '\n', { mode: 0o600 });
  console.log(`合言葉を .local/${name}-login.txt に保存しました。パスワード管理アプリに登録してください。`);
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.error('設定済みです。現在の合言葉は .local 内のログイン用ファイルで確認できます。');
  process.exitCode = 1;
}
