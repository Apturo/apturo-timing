import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

/** Plain HTML pages: How it works (index.html), Apturo Slalom (slalom.html) and Get started (setup.html). */
export default defineConfig({
  plugins: [tailwindcss()],
  server: { port: 5175 },
  build: { outDir: 'dist', target: 'es2022', assetsInlineLimit: 0, rollupOptions: { input: ['index.html', 'slalom.html', 'setup.html'] } },
});
