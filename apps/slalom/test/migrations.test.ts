import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, runMigrations } from '../src/db/migrate.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5433/ledger';
let dbName: string;
let url: string;

beforeEach(async () => {
  dbName = `slalom_mig_${randomBytes(5).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const u = new URL(ADMIN_URL);
  u.pathname = `/${dbName}`;
  url = u.toString();
});
afterEach(async () => {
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

  it('keeps crowd judging where people gave a gate different penalties, and turns it off elsewhere', async () => {
    await migrateTo(13);
    const db = new pg.Client({ connectionString: url });
    await db.connect();
    try {
      const race = async (name: string, marks: [string, number | null][]) => {
        const id = async (q: string, v: unknown[]) => (await db.query(q, v)).rows[0].id as string;
        const e = await id(`insert into slalom.events (name, created_by) values ($1, 'Ann') returning id`, [name]);
        const s = await id(`insert into slalom.sets (event_id, name, position) values ($1, 'Run 1', 1) returning id`, [e]);
        const p = await id(`insert into slalom.paddlers (event_id, name) values ($1, 'Aroha') returning id`, [e]);
        const r = await id(`insert into slalom.runs (event_id, set_id, position, bib, paddler_id) values ($1, $2, 1, '11', $3) returning id`, [e, s, p]);
        for (const [judge, value] of marks) await db.query(`insert into slalom.penalty_marks (run_id, gate, judge, event_id, value) values ($1, 1, $2, $3, $4)`, [r, judge, e, value]);
      };
      await race('Disagreed', [['Sam', 2], ['Kim', 50]]);
      await race('Agreed', [['Sam', 2], ['Kim', 2], ['Lee', null]]);
      await race('No marks', []);
      await runMigrations(url);
      const { rows } = await db.query(`select name, crowd_judging as crowd from slalom.events order by name`);
      expect(rows).toEqual([{ name: 'Agreed', crowd: false }, { name: 'Disagreed', crowd: true }, { name: 'No marks', crowd: false }]);
    } finally {
      await db.end();
    }
  });
});
