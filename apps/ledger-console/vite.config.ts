import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/** In development the page runs on Vite and passes API calls to a ledger on port 3100. */
export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    port: 5173,
    proxy: { '/v1': { target: process.env.LEDGER_URL ?? 'http://127.0.0.1:3100', changeOrigin: true } },
  },
  // Never inline files as data: addresses: the console's CSP allows fonts from its own origin only.
  build: { outDir: 'dist', target: 'es2022', sourcemap: true, assetsInlineLimit: 0 },
});
