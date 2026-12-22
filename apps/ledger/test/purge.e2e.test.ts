import { randomUUID } from 'node:crypto';
import { parseTimeOfDay } from '@apturo-timing/exact-time';
import { ConsoleClient } from '@apturo-timing/race-sheet';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Purge } from '../src/common/purge.js';
import { startTestLedger, type TestLedger } from './helpers.js';

let t: TestLedger;
let c: ConsoleClient;
let purge: Purge;
const DAY = 86_400_000;

/** An impulse received `daysAgo` days ago (inserts are allowed; only changes are refused). */
async function impulseAgo(uploaderId: string, channel: string, deviceTime: string, daysAgo: number): Promise<string> {
  const tod = parseTimeOfDay(deviceTime);
  const r = await t.sql(
    `insert into ledger.impulses (id, uploader_id, channel, device_time, time_micros, decimals, received_at)
     values ($1, $2, $3, $4, $5, $6, now() - make_interval(days => $7)) returning seq`,
    [randomUUID(), uploaderId, channel, deviceTime, tod.micros.toString(), tod.decimals, daysAgo],
  );
  return String(r.rows[0].seq);
}

/** An action recorded `daysAgo` days ago. */
const actionAgo = (eventId: string, action: object, daysAgo: number) =>
  t.sql(`insert into console.event_actions (event_id, actor, at, action) values ($1, 'Sam', now() - make_interval(days => $3), $2)`, [eventId, JSON.stringify(action), daysAgo]);

const exists = async (seq: string) => (await t.sql('select 1 from ledger.impulses where seq = $1', [seq])).rowCount === 1;
const uploader = async (name: string) => (await t.admin().createUploader({ name })).uploader.id;
const columns = (u: string) => [
  { id: 'start', name: 'Start', role: 'start', channels: [{ uploaderId: u, channel: 'C0' }], hidden: false },
  { id: 'finish', name: 'Finish', role: 'finish', channels: [{ uploaderId: u, channel: 'C5' }], hidden: false },
];

beforeAll(async () => {
  t = await startTestLedger();
  c = new ConsoleClient({ baseUrl: t.url, actor: 'Sam' });
  purge = t.app.get(Purge);
});
afterAll(async () => t?.close());

describe('the purge', () => {
  const s: Record<string, string> = {};
  let stale = '', open = '';

  it('sets up: a loose old impulse, an open event with old impulses, a stale event with a race', async () => {
    const a = await uploader('Timy A'), b = await uploader('Timy B');
    // Before any event: no one can use it.
    s.loose = await impulseAgo(a, 'C0', '09:00:00.000', 100);

    // Open, used recently, but its impulses are old (a long-running event): they all stay.
    open = (await c.create({ name: 'Season series' })).event.id;
    await c.act(open, { type: 'uploaders', uploaderIds: [a] });
    s.openOld = await impulseAgo(a, 'C0', '10:00:00.000', 100);

    // Stale: made, raced and last touched 100 days ago, on Timy B.
    stale = (await c.create({ name: 'Autumn race', date: '2026-01-01' })).event.id;
    await t.sql(`update console.events set created_at = now() - interval '100 days', uploader_ids = $2 where id = $1`, [stale, [b]]);
    const floor = String((await t.sql('select floor_seq from console.events where id = $1', [stale])).rows[0].floor_seq);
    await actionAgo(stale, { type: 'uploaders', uploaderIds: [b] }, 100);
    await actionAgo(stale, { type: 'columns', columns: columns(b) }, 100);
    await actionAgo(stale, { type: 'set.add', setId: 'heats', name: 'Heats', rows: [{ id: 'r1', bib: '1', name: 'Jo', sched: '', label: '' }] }, 100);
    await actionAgo(stale, { type: 'live', setId: 'heats', afterSeq: floor }, 100);
    s.start = await impulseAgo(b, 'C0', '11:00:00.000', 100);
    s.split = await impulseAgo(b, 'C3', '11:00:30.000', 100);
    s.finish = await impulseAgo(b, 'C5', '11:01:35.120', 100);
    // Old but under the limit, and brand new: kept.
    s.recentish = await impulseAgo(b, 'C0', '12:00:00.000', 60);
    s.now = await impulseAgo(b, 'C0', '13:00:00.000', 0);

    const ev = (await c.list()).find((e) => e.id === stale)!;
    expect(Date.parse(ev.archivesAt!)).toBeLessThan(Date.now());
    expect(Date.parse((await c.list()).find((e) => e.id === open)!.archivesAt!)).toBeGreaterThan(Date.now() + 89 * DAY);
  });

  it('a dry run says what it would do and changes nothing', async () => {
    const r = await purge.run({ dryRun: true });
    expect(r).toMatchObject({ outcome: 'done', eventsArchived: 1 });
    // The stale event isn't archived in a dry run, so its impulses still count as used.
    expect(r.impulsesDeleted).toBe(1);
    expect((await c.get(stale)).event.archivedAt).toBeNull();
    for (const k of Object.keys(s)) expect(await exists(s[k]!), k).toBe(true);
  });

  it('archives the stale event, then removes old impulses nobody can use, and keeps an open event whole', async () => {
    const r = await purge.run();
    expect(r).toMatchObject({ outcome: 'done', eventsArchived: 1, impulsesDeleted: 4 });

    const d = await c.get(stale);
    expect(d.event.archivedAt).toBeTruthy();
    expect(d.archive!.sets[0]!.rows[0]).toMatchObject({ bib: '1', start: { time: '11:00:00.000' }, finish: { time: '11:01:35.120' }, elapsed: '95.120' });

    expect(await exists(s.loose!)).toBe(false);
    for (const k of ['start', 'split', 'finish']) expect(await exists(s[k]!), k).toBe(false);
    expect(await exists(s.openOld!)).toBe(true);
    expect(await exists(s.recentish!)).toBe(true);
    expect(await exists(s.now!)).toBe(true);
    // The archived sheet still reads, with nothing left in the ledger behind it.
    expect((await c.get(stale)).archive!.sets[0]!.rows).toHaveLength(1);

    const runs = await t.sql(`select outcome, dry_run, events_archived, impulses_deleted from ledger.purge_runs order by id`);
    expect(runs.rows).toEqual([
      { outcome: 'done', dry_run: true, events_archived: 1, impulses_deleted: 1 },
      { outcome: 'done', dry_run: false, events_archived: 1, impulses_deleted: 4 },
    ]);
  });

  it('is due once a day', async () => {
    expect(await purge.due()).toBe(false);
    expect(await purge.due(new Date(Date.now() + DAY + 60_000))).toBe(true);
  });

  it('only ever deletes old impulses, and only for the purge', async () => {
    await expect(t.sql('delete from ledger.impulses where seq = $1', [s.openOld])).rejects.toThrow(/append-only/);
    // Even the purge can't remove an impulse under 30 days old.
    const db = new pg.Client({ connectionString: t.databaseUrl });
    await db.connect();
    try {
      await db.query('begin');
      await db.query(`select set_config('ledger.impulse_purge', 'on', true)`);
      await expect(db.query('delete from ledger.impulses where seq = $1', [s.now])).rejects.toThrow(/append-only/);
      await db.query('rollback');
    } finally {
      await db.end();
    }
    await expect(t.sql(`update ledger.impulses set channel = 'X' where seq = $1`, [s.openOld])).rejects.toThrow(/append-only/);
    expect(await exists(s.now!)).toBe(true);
  });

  it('skips while a race is on, and runs anyway after a week of skipping', async () => {
    const race = (await c.create({ name: 'Racing now' })).event.id;
    await c.act(race, { type: 'set.add', setId: 'h', name: 'Heats', rows: [{ id: 'r', bib: '1' }] });
    await c.act(race, { type: 'live', setId: 'h' });
    expect(await purge.run()).toMatchObject({ outcome: 'skipped', note: 'A race is on: Racing now' });

    await t.sql(`update ledger.purge_runs set started_at = now() - interval '8 days' where outcome = 'skipped'`);
    await t.sql(`update ledger.purge_runs set started_at = now() - interval '9 days' where outcome = 'done'`);
    const r = await purge.run();
    expect(r.outcome).toBe('done');
    expect(r.note).toMatch(/after a week of skipping/);
    expect(await purge.run({ force: true })).toMatchObject({ outcome: 'done' });
  });
});
