import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { buildApp } from './build.mjs';
import { localWorker, migrate } from './runtime.mjs';

const { values } = parseArgs({ options: {
  host: { type: 'string', default: '127.0.0.1' },
  port: { type: 'string', default: '3000' },
  origin: { type: 'string' },
} });
let verifier;
try {
  ({ OWNER_KEY_HASH: verifier } = JSON.parse(await readFile('.local/local.json', 'utf8')));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  console.error('先に npm run setup を実行してください。');
  process.exit(1);
}
const port = Number(values.port);
const origin = values.origin ?? `http://127.0.0.1:${port}`;
await buildApp();
const worker = localWorker({ origin, verifier, host: values.host, port, persist: '.local/state' });
try {
  await migrate(worker);
  console.log(`カイリュー · ${origin}`);
  await new Promise(resolve => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
} finally {
  await worker.dispose();
}
