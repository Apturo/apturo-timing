import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../src/db/migrate.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5433/ledger';
const dbName = `slalom_mig_${randomBytes(5).toString('hex')}`;
let url: string;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const u = new URL(ADMIN_URL);
  u.pathname = `/${dbName}`;
  url = u.toString();
});
afterAll(async () => {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.end();
});

/** Migrate only as far as migration `upTo` (its number), as an older release would have. */
async function migrateTo(upTo: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'slalom-mig-'));
  try {
    cpSync(MIGRATIONS_DIR, dir, { recursive: true });
    const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8'));
    journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= upTo);
    writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
    const pool = new pg.Pool({ connectionString: url, max: 1 });
    try { await migrate(drizzle(pool), { migrationsFolder: dir }); } finally { await pool.end(); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('migrations', () => {
  it('bring a database with history from before sign-in up to date (history stays append-only)', async () => {
    await migrateTo(3);
    const db = new pg.Client({ connectionString: url });
    await db.connect();
    try {
      const { rows: [e] } = await db.query(`insert into slalom.events (name, created_by) values ('Old race', 'Ann') returning id`);
      await db.query(`insert into slalom.cell_history (event_id, cell, new, actor, reason) values ($1, $2, '{}', 'Ann', 'created')`, [e.id, `event:${e.id}`]);
      await runMigrations(url);
      const { rows } = await db.query('select actor, actor_id from slalom.cell_history');
      expect(rows).toEqual([{ actor: 'Ann', actor_id: 'Ann' }]);
      await expect(db.query(`update slalom.cell_history set actor = 'Bob'`)).rejects.toThrow(/append-only/);
    } finally {
      await db.end();
    }
  });
});
