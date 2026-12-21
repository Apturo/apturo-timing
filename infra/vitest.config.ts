import { defineConfig } from 'vitest/config';

// Only the TypeScript sources: tsc also writes compiled copies of the tests to dist/.
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
