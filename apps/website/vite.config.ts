import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/** Two plain HTML pages: How it works (index.html) and Get started (setup.html). */
export default defineConfig({
  plugins: [tailwindcss()],
  server: { port: 5175 },
  build: { outDir: 'dist', target: 'es2022', assetsInlineLimit: 0, rollupOptions: { input: ['index.html', 'setup.html'] } },
});
