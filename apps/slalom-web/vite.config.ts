import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/**
 * The app (index.html), and the website's old addresses (timing.html and setup.html), which send people to
 * timing.apturo.app (apps/website).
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
