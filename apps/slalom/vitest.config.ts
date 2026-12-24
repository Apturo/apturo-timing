import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC compiles the Nest decorators (with metadata) that Vitest's default transform can't.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  // At most 4 files at once: each starts a ledger and an app with their own pools, and Postgres allows 100 connections.
  test: { testTimeout: 20_000, hookTimeout: 30_000, maxWorkers: 4 },
});
