import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export async function buildApp() {
  await mkdir('dist/web', { recursive: true });
  const assets = (await readdir('web')).filter(name => !['app.js', 'sw.js'].includes(name));
  await Promise.all([
    ...assets.map(name => copyFile(`web/${name}`, `dist/web/${name}`)),
    build({ entryPoints: ['src/worker.js'], outfile: 'dist/worker.mjs', bundle: true, minify: true, format: 'esm',
      platform: 'browser', conditions: ['workerd', 'worker', 'browser'], target: 'es2022', external: ['cloudflare:*', 'node:*'] }),
    build({ entryPoints: ['web/app.js'], outfile: 'dist/web/app.js', bundle: true, minify: true, format: 'esm', target: 'es2022' }),
  ]);
  const hash = createHash('sha256');
  for (const name of [...assets, 'app.js']) hash.update(await readFile(`dist/web/${name}`));
  const version = hash.digest('hex').slice(0, 16);
  const sw = await readFile('web/sw.js', 'utf8');
  await writeFile('dist/web/sw.js', sw.replace('__ASSET_VERSION__', version));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await buildApp();
