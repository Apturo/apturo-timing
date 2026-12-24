/** Test support: not used by the running service. */
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { MemoryMailer } from '@apturo-timing/mail';
import pg from 'pg';
import { createSlalomApp } from './app.js';
import { loadConfig, type SlalomConfig } from './config.js';
import { runMigrations } from './db/migrate.js';

/** Admin connection used to create a throwaway database per test file. Start it with `pnpm db:up`. */
const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5433/ledger';

export interface TestSlalom {
  app: INestApplication;
  url: string;
  config: SlalomConfig;
  /** Every email the app sent. */
  mail: MemoryMailer;
  sql(text: string, params?: unknown[]): Promise<pg.QueryResult>;
  close(): Promise<void>;
}

/** Start a slalom app on a free port with its own throwaway database. Give it LEDGER_URL (and LEDGER_KEY). */
export async function startTestSlalom(env: Record<string, string>): Promise<TestSlalom> {
  const dbName = `slalom_test_${randomBytes(5).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const u = new URL(ADMIN_URL);
  u.pathname = `/${dbName}`;
  const databaseUrl = u.toString();

  await runMigrations(databaseUrl);
  // Small pools: many test files run at once against one Postgres (100 connections by default).
  const config = loadConfig({ DATABASE_URL: databaseUrl, PORT: '0', DATABASE_POOL_MAX: '4', RATE_LIMITS: 'off', ...env });
  const mail = new MemoryMailer();
  const app = await createSlalomApp(config, { logger: false, mailer: mail });
  await app.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });

  return {
    app, url, config, mail,
    sql: (text, params) => pool.query(text, params),
    async close() {
      await app.close();
      await pool.end();
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      for (let i = 0; i < 50; i++) {
        const r = await c.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1', [dbName]);
        if (r.rows[0].n === 0) break;
        await new Promise((ok) => setTimeout(ok, 100));
      }
      await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await c.end();
    },
  };
}
