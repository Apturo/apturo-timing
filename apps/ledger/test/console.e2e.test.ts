import { randomUUID } from 'node:crypto';
import { LedgerClient, LedgerError, type Impulse } from '@apturo-timing/ledger-client';
import { type ActionEntry, ConsoleClient, foldLog, fromLedger, replay } from '@apturo-timing/race-sheet';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConsoleService } from '../src/console/console.service.js';
import { impulse, startTestLedger, type TestLedger } from './helpers.js';

let t: TestLedger;
let timyA: { client: LedgerClient; id: string };
let timyB: { client: LedgerClient; id: string };
let c: ConsoleClient;

async function timy(name: string) {
  const s = await t.admin().createUploader({ name });
  return { client: new LedgerClient({ baseUrl: t.url, token: s.key.key }), id: s.uploader.id };
}
const fire = async (src: typeof timyA, channel: string, deviceTime: string) =>
  (await src.client.postImpulses({ impulses: [impulse({ channel, deviceTime })] })).results[0]!.seq!;

const columns = (src: string) => [
  { id: 'start', name: 'Start', role: 'start' as const, channels: [{ uploaderId: src, channel: 'C0' }] },
  { id: 'finish', name: 'Finish', role: 'finish' as const, channels: [{ uploaderId: src, channel: 'C5' }] },
];

async function newEvent(name: string, src: string) {
  const e = await c.create({ name, date: '2026-12-14' });
  const id = e.event.id;
  await c.act(id, { type: 'uploaders', uploaderIds: [src] });
  await c.act(id, { type: 'columns', columns: columns(src) });
  await c.act(id, { type: 'set.add', setId: 'heats', name: 'Heats', rows: ['11', '12'].map((b) => ({ id: 'r' + b, bib: b })) });
  return id;
}

async function sheet(id: string) {
  const d = await c.get(id);
  const imps = (await c.impulses(id)).map((i) => fromLedger(i));
  const state = foldLog(d.actions);
  return replay(state, 'heats', imps);
}

beforeAll(async () => {
  t = await startTestLedger();
  timyA = await timy('Timy A');
  timyB = await timy('Timy B');
  c = new ConsoleClient({ baseUrl: t.url, actor: 'Sam' });
});
afterAll(async () => t?.close());

describe('events', () => {
  it('creates, lists and copies setup but not start lists', async () => {
    const id = await newEvent('Club race', timyA.id);
    const copy = await c.create({ name: 'Club race 2', copyFrom: id });
    const state = foldLog(copy.actions);
    expect(state.columns?.map((x) => x.name)).toEqual(['Start', 'Finish']);
    expect(state.uploaders).toEqual([timyA.id]);
    expect(state.sets).toEqual([]);
    const list = await c.list();
    expect(list.find((e) => e.id === id)).toMatchObject({ name: 'Club race', state: 'upcoming', uploaderIds: [timyA.id] });
    expect(copy.actions.every((a) => a.actor === 'Sam')).toBe(true);
  });

  it('keeps competitors\' names on start-list rows, correctable after the row is locked', async () => {
    const { event } = await c.create({ name: 'Names' });
    const setId = randomUUID(), rowId = randomUUID();
    await c.act(event.id, { type: 'set.add', setId, name: 'Heats', rows: [{ id: rowId, bib: '7', name: 'Jane Smith', sched: '10:00:00' }] });
    await c.act(event.id, { type: 'rows.lock', setId, rowIds: [rowId], copied: true, pins: [] });
    await c.act(event.id, { type: 'row.update', setId, rowId, patch: { name: 'Jane Smith-Brown', sched: '11:00:00' } });
    expect(foldLog((await c.get(event.id)).actions).sets[0]!.rows[0]).toMatchObject({ bib: '7', name: 'Jane Smith-Brown', sched: '10:00:00', locked: true });
    await expect(c.act(event.id, { type: 'row.update', setId, rowId, patch: { name: 'x'.repeat(61) } })).rejects.toMatchObject({ status: 400 });
  });

  it('refuses changes without a name', async () => {
    const id = await newEvent('Nameless', timyA.id);
    const anon = new ConsoleClient({ baseUrl: t.url });
    const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);
    expect(await status(anon.create({ name: 'X' }))).toBe(400);
    expect(await status(anon.act(id, { type: 'settings', autoHide: true }))).toBe(400);
    expect(await status(anon.keyIn(id, { setId: 'none', pointId: 'finish', time: '10:00:00' }))).toBe(400);
    expect(await status(anon.get(id))).toBe(200);
  });

  it('rejects bad actions with 400 and unknown events with 404', async () => {
    const id = await newEvent('Bad input', timyB.id);
    await expect(c.act(id, { type: 'nope' } as never)).rejects.toMatchObject({ status: 400 });
    await expect(c.get(randomUUID())).rejects.toMatchObject({ status: 404 });
    await expect(c.act(id, { type: 'live', setId: 'missing' })).rejects.toMatchObject({ status: 400 });
  });

  it('refuses a row with no bib, or clearing a bib', async () => {
    const id = await newEvent('Bibs', timyB.id);
    await expect(c.act(id, { type: 'set.add', setId: 's', name: 'Heats', rows: [{ id: 'a', bib: ' ' }] })).rejects.toMatchObject({ status: 400 });
    await c.act(id, { type: 'set.add', setId: 's', name: 'Heats', rows: [{ id: 'a', bib: '1' }] });
    await expect(c.act(id, { type: 'many', actions: [{ type: 'rows.add', setId: 's', rows: [{ id: 'b', bib: '' }] }] })).rejects.toMatchObject({ status: 400 });
    await expect(c.act(id, { type: 'row.update', setId: 's', rowId: 'a', patch: { bib: '' } })).rejects.toMatchObject({ status: 400 });
  });
});

describe('a race', () => {
  it('places only impulses that arrive while the set is live, from the event\'s Timy', async () => {
    const id = await newEvent('Heats day', timyA.id);
    await fire(timyA, 'C0', '09:59:00.0000'); // before live: goes nowhere
    await c.act(id, { type: 'live', setId: 'heats' });
    await fire(timyA, 'C0', '10:00:00.0000');
    await fire(timyB, 'C0', '10:00:01.0000'); // another Timy
    await fire(timyA, 'C5', '10:01:35.1234');
    const r = await sheet(id);
    expect(r.cell('r11', 'start')?.time.text).toBe('10:00:00.0000');
    expect(r.cell('r11', 'finish')?.time.text).toBe('10:01:35.1234');
    expect(r.cell('r12', 'start')).toBeUndefined();
    expect((await c.list()).find((e) => e.id === id)?.state).toBe('in progress');
    await c.act(id, { type: 'live', setId: null });
  });

  it('stamps a pointer so it applies to the next impulse', async () => {
    const id = await newEvent('Scratch', timyA.id);
    await c.act(id, { type: 'live', setId: 'heats' });
    const [p] = await c.act(id, { type: 'pointer', setId: 'heats', pt: 'start', row: 'r12', afterSeq: '999999' });
    expect(BigInt(p!.action.type === 'pointer' ? p!.action.afterSeq : 0)).toBeLessThan(999999n);
    // Pausing a column is stamped the same way, and has to be sent on its own.
    const [h] = await c.act(id, { type: 'hold', setId: 'heats', pt: 'start', on: true, afterSeq: '999999' });
    expect(BigInt(h!.action.type === 'hold' ? h!.action.afterSeq : 0)).toBeLessThan(999999n);
    await c.act(id, { type: 'hold', setId: 'heats', pt: 'start', on: false });
    await fire(timyA, 'C0', '11:00:00.0000');
    const r = await sheet(id);
    expect(r.cell('r12', 'start')?.time.text).toBe('11:00:00.0000');
    expect(r.dns.has('r11')).toBe(true);
    await c.act(id, { type: 'live', setId: null });
  });

  it('keeps one live event per Timy', async () => {
    const a = await newEvent('Course A', timyA.id);
    const b = await newEvent('Course A again', timyA.id);
    const other = await newEvent('Course B', timyB.id);
    await c.act(a, { type: 'live', setId: 'heats' });
    const err = await c.act(b, { type: 'live', setId: 'heats' }).catch((e: LedgerError) => e);
    expect(err).toBeInstanceOf(LedgerError);
    expect((err as LedgerError).status).toBe(409);
    expect((err as LedgerError).body).toMatchObject({ conflict: { eventId: a, name: 'Course A' } });
    await c.act(other, { type: 'live', setId: 'heats' }); // different Timy: fine
    await c.act(a, { type: 'live', setId: null });
    await c.act(b, { type: 'live', setId: 'heats' });
    for (const id of [b, other]) await c.act(id, { type: 'live', setId: null });
  });

  it('undo works, but not on live or status', async () => {
    const id = await newEvent('Undo', timyA.id);
    const [live] = await c.act(id, { type: 'live', setId: 'heats' });
    await expect(c.act(id, { type: 'undo', target: live!.seq })).rejects.toMatchObject({ status: 400 });
    const [ren] = await c.act(id, { type: 'set.rename', setId: 'heats', name: 'Run 1' });
    await c.act(id, { type: 'undo', target: ren!.seq });
    expect(foldLog((await c.get(id)).actions).sets[0]!.name).toBe('Heats');
    await c.act(id, { type: 'live', setId: null });
  });

  it('records keyed-in times in the ledger under a manual uploader and pins them', async () => {
    const id = await newEvent('Hand times', timyA.id);
    await c.act(id, { type: 'live', setId: 'heats' });
    await fire(timyA, 'C0', '12:00:00.0000');
    const k = await c.keyIn(id, { setId: 'heats', pointId: 'finish', time: '12:01:40.12', rowId: 'r11', typed: '1:40.12' });
    expect(k.impulse).toMatchObject({ channel: 'hand', flags: ['keyed'], deviceTime: '12:01:40.12' });
    expect(k.impulse.meta).toMatchObject({ enteredBy: 'Sam', typed: '1:40.12', raceSheet: { eventId: id, setId: 'heats' } });
    const r = await sheet(id);
    expect(r.cell('r11', 'finish')).toMatchObject({ kind: 'hand' });
    // The console can say when a late-typed time happened, so it lands on the right day.
    const late = await c.keyIn(id, { setId: 'heats', pointId: 'start', time: '23:59:00', typed: '23:59:00', happenedAt: '2026-12-14T23:59:00.000+13:00' });
    expect(Date.parse(late.impulse.deviceReceivedAt!)).toBe(Date.parse('2026-12-14T23:59:00.000+13:00'));
    // Not visible to other events.
    const other = await newEvent('Elsewhere', timyA.id);
    expect((await c.impulses(other)).some((i) => i.flags.includes('keyed'))).toBe(false);
    const manual = (await t.admin().listUploaders()).find((s) => s.kind === 'manual');
    expect(manual?.name).toBe('Keyed in on the race sheet');
    await c.act(id, { type: 'live', setId: null });
  });

  it('keeps every time where it landed, whatever the change, and refuses one that would move a time anyway', async () => {
    const id = await newEvent('Times stay put', timyA.id);
    await c.act(id, { type: 'rows.add', setId: 'heats', at: null, rows: [{ id: 'r13', bib: '13' }] });
    await c.act(id, { type: 'live', setId: 'heats' });
    await fire(timyA, 'C0', '13:00:00.0'); await fire(timyA, 'C0', '13:01:00.0'); await fire(timyA, 'C5', '13:01:30.0');
    await fire(timyA, 'C5', '13:02:40.0');
    const times = async () => { const r = await sheet(id); return ['r11', 'r12', 'r13'].map((x) => `${r.cell(x, 'start')?.time.text ?? '--'}/${r.cell(x, 'finish')?.time.text ?? '--'}`); };
    const asRaced = ['13:00:00.0/13:01:30.0', '13:01:00.0/13:02:40.0', '--/--'];
    expect(await times()).toEqual(asRaced);
    // DNS on bib 11 would have slid every time down a boat; the ledger adds a keep instead.
    const [dns] = await c.act(id, { type: 'row.update', setId: 'heats', rowId: 'r11', patch: { status: 'DNS' } });
    expect(dns!.action).toMatchObject({ type: 'many', actions: [{ type: 'row.update' }, { type: 'keep' }] });
    expect(await times()).toEqual(asRaced);
    // So does undoing it.
    await c.act(id, { type: 'undo', target: dns!.seq });
    expect(await times()).toEqual(asRaced);
    // A row with times can't be removed, and a time can't be dropped on another one.
    await expect(c.act(id, { type: 'rows.remove', setId: 'heats', rowIds: ['r12'] })).rejects.toMatchObject({ status: 409 });
    const f11 = (await sheet(id)).cell('r11', 'finish')!.imps.map((m) => m.seq);
    await expect(c.act(id, { type: 'pin', seqs: f11, row: 'r12' })).rejects.toMatchObject({ status: 409 });
    // Keying a time into a cell that has one replaces it, in one step; nothing else moves.
    const k = await c.keyIn(id, { setId: 'heats', pointId: 'finish', time: '13:01:31.0', rowId: 'r11' });
    expect(k.entries[0]!.action).toMatchObject({ type: 'many', actions: [{ type: 'void', seqs: f11 }, { type: 'pin', row: 'r11' }] });
    expect(await times()).toEqual(['13:00:00.0/13:01:31.0', '13:01:00.0/13:02:40.0', '--/--']);
    await c.act(id, { type: 'live', setId: null });
  });

  it('finishing makes an event read-only, stops it, and reopening allows corrections', async () => {
    const id = await newEvent('Finished', timyA.id);
    await c.act(id, { type: 'live', setId: 'heats' });
    const added = await c.act(id, { type: 'status', finished: true });
    expect(added.map((a) => a.action.type)).toEqual(['live', 'status']);
    const ev = (await c.list()).find((e) => e.id === id)!;
    expect(ev).toMatchObject({ state: 'finished', liveSetId: null });
    await expect(c.act(id, { type: 'set.rename', setId: 'heats', name: 'x' })).rejects.toMatchObject({ status: 409 });
    await c.act(id, { type: 'status', finished: false });
    await c.act(id, { type: 'set.rename', setId: 'heats', name: 'x' });
  });

  it('keeps the action log append-only', async () => {
    const db = new pg.Client({ connectionString: t.databaseUrl });
    await db.connect();
    await expect(db.query('UPDATE console.event_actions SET actor = $1', ['x'])).rejects.toThrow(/append-only/);
    await expect(db.query('DELETE FROM console.event_actions')).rejects.toThrow(/append-only/);
    await db.end();
  });
});

describe('live stream', () => {
  it('sends backlog then live impulses and actions for the event only', async () => {
    const id = await newEvent('Streamed', timyA.id);
    await c.act(id, { type: 'live', setId: 'heats' });
    const before = await fire(timyA, 'C0', '13:00:00.0000');
    const got: { imps: Impulse[]; acts: ActionEntry[] } = { imps: [], acts: [] };
    const ctl = new AbortController();
    const done = c.stream(id, { impulse: (i) => got.imps.push(i), action: (a) => got.acts.push(a) }, { signal: ctl.signal });
    await new Promise((r) => setTimeout(r, 300));
    await fire(timyB, 'C0', '13:00:30.0000');
    await fire(timyA, 'C5', '13:01:30.0000');
    await c.act(id, { type: 'set.rename', setId: 'heats', name: 'Heat 1' });
    const until = Date.now() + 5000;
    while (Date.now() < until && (got.imps.length < 2 || !got.acts.some((a) => a.action.type === 'set.rename'))) {
      await new Promise((r) => setTimeout(r, 50));
    }
    ctl.abort();
    await done;
    expect(got.imps.map((i) => i.deviceTime)).toEqual(['13:00:00.0000', '13:01:30.0000']);
    expect(got.imps[0]!.seq).toBe(before);
    expect(got.acts.map((a) => a.action.type)).toEqual(['uploaders', 'columns', 'set.add', 'live', 'set.rename']);
    await c.act(id, { type: 'live', setId: null });
  });
});

describe('event time zone', () => {
  it("takes the site's time zone, else the one sent (the browser's), and shows when it was last busy", async () => {
    const own = await c.create({ name: 'Zoned', timeZone: 'Europe/London' });
    expect(own.event).toMatchObject({ timeZone: 'Europe/London', lastActivityAt: null });
    const site = await c.createSite({ name: 'Penrith', timeZone: 'Australia/Sydney' });
    const there = await c.create({ name: 'At Penrith', siteId: site.id, timeZone: 'Europe/London' });
    expect(there.event.timeZone).toBe('Australia/Sydney');
    await c.act(there.event.id, { type: 'settings', autoHide: true });
    const listed = (await c.list()).find((e) => e.id === there.event.id)!;
    expect(Date.now() - Date.parse(listed.lastActivityAt!)).toBeLessThan(60_000);
    expect(listed.timeZone).toBe('Australia/Sydney');
  });

  it('refuses time zones nobody knows', async () => {
    const r = await fetch(`${t.url}/v1/console/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Bad', timeZone: 'Mars/Olympus', actor: 'Ann' }) });
    expect(r.status).toBe(400);
    await expect(c.createSite({ name: 'Nowhere', timeZone: 'Mars/Olympus' })).rejects.toThrow();
    const e = await c.create({ name: 'Fixed later' });
    expect((await c.update(e.event.id, { timeZone: 'Pacific/Chatham', date: '2027-02-01' })).timeZone).toBe('Pacific/Chatham');
  });
});

describe('two people at once (optimistic lock)', () => {
  const newest = async (id: string) => (await c.get(id)).actions.at(-1)!.seq;
  const ann = () => new ConsoleClient({ baseUrl: t.url, actor: 'Ann' });
  const bob = () => new ConsoleClient({ baseUrl: t.url, actor: 'Bob' });

  async function race() {
    const src = await timy(`Timy ${randomUUID().slice(0, 8)}`);
    const id = await newEvent('Two officials', src.id);
    await c.act(id, { type: 'live', setId: 'heats' });
    const s1 = await fire(src, 'C0', '10:00:00.00');
    const s2 = await fire(src, 'C0', '10:01:00.00');
    const f1 = await fire(src, 'C5', '10:01:30.00');
    return { id, src, s1, s2, f1 };
  }

  it('refuses a change to a time someone else changed after your screen last updated', async () => {
    const { id, f1 } = await race();
    const seen = await newest(id);
    await bob().act(id, { type: 'pin', seqs: [f1], row: 'r12' });
    const err = await ann().actFull(id, { type: 'void', seqs: [f1] }, { seenSeq: seen }).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(LedgerError);
    expect((err as LedgerError).status).toBe(409);
    expect((err as LedgerError).body).toMatchObject({
      message: "Bob changed bib 12's Finish (10:01:30.00) a moment ago. Check it and try again.",
      stale: { by: ['Bob'] },
    });
    // Nothing was recorded, and Bob's change stands.
    expect((await sheet(id)).cell('r12', 'finish')?.time.text).toBe('10:01:30.00');
    // Once Ann's screen has Bob's change, she can go ahead.
    await ann().actFull(id, { type: 'void', seqs: [f1] }, { seenSeq: await newest(id) });
    expect((await sheet(id)).cell('r12', 'finish')).toBeUndefined();
  });

  it('lets through changes to other boats, your own earlier changes and old clients', async () => {
    const { id, s1, s2 } = await race();
    const seen = await newest(id);
    await bob().act(id, { type: 'row.update', setId: 'heats', rowId: 'r11', patch: { name: 'Jo' } });
    await ann().act(id, { type: 'pin', seqs: [s2], row: 'r12' });
    await ann().actFull(id, { type: 'void', seqs: [s2] }, { seenSeq: seen });
    // No seenSeq (an older console, or an assistant): no check, as before.
    await ann().act(id, { type: 'pin', seqs: [s1], row: 'r11' });
  });

  it('refuses a key-in to a cell someone else just keyed, before the time goes into the ledger', async () => {
    const { id } = await race();
    const seen = await newest(id);
    // Both radio'd the same missed finish for bib 12; Bob keys it in first.
    await bob().keyIn(id, { setId: 'heats', pointId: 'finish', time: '10:02:40.00', rowId: 'r12' });
    const before = (await c.impulses(id)).length;
    const err = await ann().keyIn(id, { setId: 'heats', pointId: 'finish', time: '10:02:41.00', rowId: 'r12', seenSeq: seen }).catch((x: unknown) => x);
    expect((err as LedgerError).status).toBe(409);
    expect(((err as LedgerError).body as { message: string }).message).toMatch(/^Bob changed bib 12's Finish/);
    expect((await c.impulses(id)).length).toBe(before);
  });
});

describe('archiving', () => {
  it('saves start, finish and elapsed for each boat and makes the event read-only for good', async () => {
    const id = await newEvent('Archived race', timyA.id);
    await c.act(id, { type: 'live', setId: 'heats' });
    await fire(timyA, 'C0', '10:00:00.000');
    await fire(timyA, 'C0', '10:01:00.000');
    await fire(timyA, 'C5', '10:01:35.123');
    const service = t.app.get(ConsoleService);
    expect(await service.archiveEvent(id)).toBe(2);
    expect(await service.archiveEvent(id)).toBeNull();

    const d = await c.get(id);
    expect(d.event).toMatchObject({ state: 'finished', liveSetId: null });
    expect(d.event.archivedAt).toBeTruthy();
    expect(d.archive?.sets).toEqual([{
      id: 'heats', name: 'Heats', rows: [
        expect.objectContaining({ bib: '11', start: { time: '10:00:00.000', day: 0, kind: 'primary' }, finish: { time: '10:01:35.123', day: 0, kind: 'primary' }, elapsed: '95.123', elapsedMicros: '95123000' }),
        expect.objectContaining({ bib: '12', start: { time: '10:01:00.000', day: 0, kind: 'primary' }, finish: null, elapsed: null }),
      ],
    }]);
    // It uses no impulses any more, and nothing about it can change.
    expect(await c.impulses(id)).toEqual([]);
    await expect(c.act(id, { type: 'settings', autoHide: true })).rejects.toMatchObject({ status: 409 });
    await expect(c.act(id, { type: 'status', finished: false })).rejects.toMatchObject({ status: 409 });
    await expect(c.keyIn(id, { setId: 'heats', pointId: 'finish', time: '10:02:40.00' })).rejects.toMatchObject({ status: 409 });
    await expect(c.update(id, { name: 'Renamed' })).rejects.toMatchObject({ status: 409 });
    expect((await c.list()).find((e) => e.id === id)).toMatchObject({ state: 'finished', liveSetId: null });

    // Its setup can still be copied.
    const copy = await c.create({ name: 'Next race', copyFrom: id });
    expect(foldLog(copy.actions).columns?.map((x) => x.name)).toEqual(['Start', 'Finish']);

    // The archive is written once, and an archived event stays archived.
    await expect(t.sql(`update console.archived_rows set bib = 'x' where event_id = $1`, [id])).rejects.toThrow(/write-once/);
    await expect(t.sql(`update console.events set archived_at = null where id = $1`, [id])).rejects.toThrow(/stays archived/);
  });
});
