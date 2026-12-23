/** Test support: not used by the running service. */
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { LedgerClient } from '@apturo-timing/ledger-client';
import { MemoryMailer } from '@apturo-timing/mail';
import pg from 'pg';
import { createLedgerApp } from './app.js';
import { loadConfig, type LedgerConfig } from './config.js';
import { runMigrations } from './db/migrate.js';

/** Admin connection used to create a throwaway database per test file. Start it with `pnpm db:up`. */
const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5433/ledger';

export interface TestLedger {
  app: INestApplication;
  url: string;
  databaseUrl: string;
  config: LedgerConfig;
  /** Every email the ledger sent. */
  mail: MemoryMailer;
  admin(token?: string): LedgerClient;
  sql(text: string, params?: unknown[]): Promise<pg.QueryResult>;
  close(): Promise<void>;
}

/**
 * Start a ledger on a free port with its own throwaway database, for tests in
 * this and other packages. Needs Postgres (pnpm db:up) or TEST_DATABASE_URL.
 */
export async function startTestLedger(env: Record<string, string> = {}): Promise<TestLedger> {
  const dbName = `ledger_test_${randomBytes(5).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const u = new URL(ADMIN_URL);
  u.pathname = `/${dbName}`;
  const databaseUrl = u.toString();

  await runMigrations(databaseUrl);
  const config = loadConfig({ DATABASE_URL: databaseUrl, PORT: '0', RATE_LIMITS: 'off', ...env });
  const mail = new MemoryMailer();
  const app = await createLedgerApp(config, { logger: false, mailer: mail });
  // PORT in env: a port chosen beforehand, for tests that need the ledger's address in PUBLIC_URL.
  await app.listen(config.PORT, '127.0.0.1');
  const addr = app.getHttpServer().address() as { port: number };
  const url = `http://127.0.0.1:${addr.port}`;
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });

  return {
    app, url, databaseUrl, config, mail,
    admin: (token?: string) => new LedgerClient({ baseUrl: url, token }),
    sql: (text, params) => pool.query(text, params),
    async close() {
      await app.close();
      await pool.end();
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      // pool.end() returns before its connections have finished closing. Dropping with FORCE
      // while one still is kills it, and its client reports that as an unhandled error.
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

export const impulse = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  channel: 'C0',
  deviceTime: '17:05:07.6410',
  ...over,
});
