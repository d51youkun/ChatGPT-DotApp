import { Miniflare } from 'miniflare';
import { readFile } from 'node:fs/promises';

export function localWorker({ origin, verifier, port, host = '127.0.0.1', persist, test = false }) {
  return new Miniflare({
    modules: true,
    scriptPath: 'dist/worker.mjs',
    compatibilityDate: '2026-07-28',
    compatibilityFlags: ['global_fetch_strictly_public', 'nodejs_compat'],
    port, host,
    bindings: { APP_ORIGIN: origin, OWNER_KEY_HASH: verifier, LOCAL_DEV: '1', LOCAL_OAUTH: test ? '1' : '0' },
    d1Databases: ['DB'],
    kvNamespaces: ['OAUTH_KV'],
    d1Persist: persist ? `${persist}/d1` : false,
    kvPersist: persist ? `${persist}/kv` : false,
    assets: { directory: 'dist/web', binding: 'ASSETS', routerConfig: { invoke_user_worker_ahead_of_assets: true, has_user_worker: true } },
  });
}

export async function migrate(worker) {
  const db = await worker.getD1Database('DB');
  const sql = await readFile('migrations/0001_initial.sql', 'utf8');
  // D1 batch keeps migration statements together. Trigger bodies end on their own END; line.
  const statements = sql.match(/CREATE TRIGGER[\s\S]*?^END;|[^;\s][^;]*;/gm) ?? [];
  await db.batch(statements.map(statement => db.prepare(statement)));
}
