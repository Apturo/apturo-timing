import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/**
 * Three pages: the app (index.html), and the website's How it works and Get started, which are plain
 * HTML so they open at once while a hosted app sleeps, and search engines can read them.
 *
 * In development the page runs on Vite and passes API calls to a slalom app on port 3200.
 */
export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    port: 5174,
    proxy: Object.fromEntries(['/v1', '/auth'].map((p) => [p, { target: process.env.SLALOM_URL ?? 'http://127.0.0.1:3200', changeOrigin: true }])),
  },
  build: { outDir: 'dist', target: 'es2022', sourcemap: true, assetsInlineLimit: 0, rollupOptions: { input: ['index.html', 'timing.html', 'setup.html'] } },
});
