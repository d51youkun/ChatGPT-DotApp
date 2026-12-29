import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'kairyu-dot-app',
    entrypoint: './src/worker.js',
    compatibilityDate: '2026-07-28',
    compatibilityFlags: ['global_fetch_strictly_public', 'nodejs_compat'],
    workersDev: true,
    previewUrls: false,
    assets: { runWorkerFirst: true },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ id: process.env.KAIRYU_D1_ID, name: 'kairyu-dot' }),
      OAUTH_KV: bindings.kv({ id: process.env.KAIRYU_OAUTH_KV_ID }),
      APP_ORIGIN: bindings.text(process.env.KAIRYU_APP_ORIGIN ?? 'http://127.0.0.1:3000'),
      OWNER_KEY_HASH: bindings.secret(),
    },
  },
});
