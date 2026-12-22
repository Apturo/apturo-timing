import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  schemaFilter: ['slalom'],
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5433/slalom' },
});
