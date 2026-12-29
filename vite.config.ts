import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: 'dist/web',
  plugins: [cloudflare({ types: { generate: false } })],
});
