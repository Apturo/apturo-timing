import { randomUUID } from 'node:crypto';
import { LedgerClient } from '@apturo-timing/ledger-client';
import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { type EventDetail, SlalomClient, SlalomError } from '@apturo-timing/slalom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';
import { Placer } from '../src/times/placer.js';

let ledger: TestLedger;
let s: TestSlalom;
let ann: SlalomClient;
let bob: SlalomClient;

beforeAll(async () => {
  ledger = await startTestLedger();
  s = await startTestSlalom({ LEDGER_URL: ledger.url });
  ann = new SlalomClient({ baseUrl: s.url, actor: 'Ann' });
  bob = new SlalomClient({ baseUrl: s.url, actor: 'Bob' });
});
afterAll(async () => { await s?.close(); await ledger?.close(); });

const refused = async (p: Promise<unknown>): Promise<SlalomError> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(SlalomError);
  return e as SlalomError;
};

/**
 * A race on its own Timy: Start = C0 › C1 › C2 (beam, backup, button), Finish = C5 › C6 › C7,
 * five boats starting a minute apart, Run 1 live.
 */
async function race(live = true) {
  const up = await ledger.admin().createUploader({ name: `Shed ${randomUUID().slice(0, 6)}` });
  const timy = new LedgerClient({ baseUrl: ledger.url, token: up.key.key });
  const u = up.uploader.id;
  const d0 = await ann.createEvent({ name: 'Mangahao club race', date: '2026-12-27' });
  const id = d0.event.id;
  const start = await ann.addPoint(id, { name: 'Start', role: 'start', channels: ['C0', 'C1', 'C2'].map((channel) => ({ uploaderId: u, channel })) });
  const finish = await ann.addPoint(id, { name: 'Finish', role: 'finish', channels: ['C5', 'C6', 'C7'].map((channel) => ({ uploaderId: u, channel })) });
  const { set } = await ann.addSet(id, { name: 'Run 1', course: { gates: 18 } });
  await ann.addRuns(set.id, { text: 'Bib\tName\tClass\tStart\n11\tAroha Ngata\tK1W\t10:00\n12\tBen Carter\tK1M\t10:01\n13\tChloe Tait\tK1W\t10:02\n14\tDaniel Ruru\tK1M\t10:03\n15\tEmma Hughes\tK1W\t10:04' });
  if (live) await ann.setLive(id, set.id, d0.event.liveVersion);

  /** Fire impulses on the Timy and wait until the slalom app has handled them. */
  const fire = async (...imps: [channel: string, time: string, flags?: string[]][]) => {
    const r = await timy.postImpulses({
      impulses: imps.map(([channel, deviceTime, flags]) => ({
        id: randomUUID(), channel, deviceTime, flags: flags ?? [], deviceReceivedAt: `2026-12-27T${deviceTime.slice(0, 8)}Z`,
      })),
    });
    const last = BigInt(r.results.at(-1)!.seq!);
    const placer = s.app.get(Placer);
    for (let i = 0; i < 200 && placer.lastSeq < last; i++) await new Promise((ok) => setTimeout(ok, 25));
    expect(placer.lastSeq).toBeGreaterThanOrEqual(last);
  };
  const get = () => ann.event(id);
  return { id, setId: set.id, start, finish, fire, get, uploaderId: u };
}

const runOf = (d: EventDetail, bib: string) => d.runs.find((r) => r.bib === bib)!;
const cell = (d: EventDetail, bib: string, pointId: string) => d.times.find((t) => t.runId === runOf(d, bib).id && t.pointId === pointId);
const timeAt = (d: EventDetail, bib: string, pointId: string) => cell(d, bib, pointId)?.time ?? null;
const elapsedOf = (d: EventDetail, bib: string) => d.elapsed.find((e) => e.runId === runOf(d, bib).id)?.seconds ?? null;
const ref = (d: EventDetail, bib: string, pointId: string) => ({ runId: runOf(d, bib).id, pointId, version: cell(d, bib, pointId)?.version ?? 0 });

describe('the placer', () => {
  it('puts starts and finishes on the boats in start order, and works out elapsed times exactly', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.1234'], ['C0', '10:01:00.5000']);
    await r.fire(['C5', '10:01:35.4334']);
    await r.fire(['C0', '10:02:00.0010'], ['C5', '10:02:41.9']);
    const d = await r.get();
    expect(['11', '12', '13'].map((b) => [timeAt(d, b, r.start.id), timeAt(d, b, r.finish.id)])).toEqual([
      ['10:00:00.1234', '10:01:35.4334'], ['10:01:00.5000', '10:02:41.9'], ['10:02:00.0010', null],
    ]);
    expect(elapsedOf(d, '11')).toBe('95.3100');
    expect(elapsedOf(d, '12')).toBe('101.4000');
    expect(cell(d, '11', r.start.id)).toMatchObject({ kind: 'primary', how: 'auto' });
    // The next start goes on 14, the next finish on 13.
    const m = (p: string) => d.markers.find((x) => x.pointId === p)!.runId;
    expect([m(r.start.id), m(r.finish.id)]).toEqual([runOf(d, '14').id, runOf(d, '13').id]);
  });

  it('groups the backup beam and the button with the beam (within 1 s), and upgrades a button time to the beam', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.100'], ['C1', '10:00:00.104'], ['C2', '10:00:00.31']);
    // Only the button fired at first; the beam's impulse arrives a moment later.
    await r.fire(['C2', '10:01:00.40']);
    let d = await r.get();
    expect(cell(d, '12', r.start.id)).toMatchObject({ time: '10:01:00.40', kind: 'button' });
    await r.fire(['C0', '10:01:00.212']);
    d = await r.get();
    expect(timeAt(d, '11', r.start.id)).toBe('10:00:00.100');
    expect(cell(d, '12', r.start.id)).toMatchObject({ time: '10:01:00.212', kind: 'primary' });
    expect(timeAt(d, '13', r.start.id)).toBeNull();
    const list = await ann.crossings(runOf(d, '11').id, r.start.id);
    expect(list.crossings[0]!.channels.map((c) => [c.channel, c.kind, c.used])).toEqual([['C0', 'primary', true], ['C1', 'backup', false], ['C2', 'button', false]]);
  });

  it('keeps times while stopped on no boat, and they can be recovered', async () => {
    const r = await race(false);
    await r.fire(['C0', '10:00:00.10']);
    const d = await r.get();
    expect(d.times).toEqual([]);
    const list = await ann.crossings(runOf(d, '11').id, r.start.id);
    expect(list.crossings).toMatchObject([{ time: '10:00:00.10', runId: null, unplaced: 'stopped' }]);
    await ann.recover({ ...ref(d, '11', r.start.id), crossingId: list.crossings[0]!.id });
    expect(timeAt(await r.get(), '11', r.start.id)).toBe('10:00:00.10');
  });

  it('follows a marker a person moved, once (bib 12 scratched: the next start is 13\'s)', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.10']);
    let d = await r.get();
    const mk = d.markers.find((m) => m.pointId === r.start.id)!;
    expect(mk.runId).toBe(runOf(d, '12').id);
    const moved = await ann.marker(r.setId, r.start.id, { runId: runOf(d, '13').id, version: mk.version });
    expect(moved).toMatchObject({ runId: runOf(d, '13').id, moved: true });
    await r.fire(['C0', '10:02:00.20'], ['C0', '10:03:00.30']);
    d = await r.get();
    expect(['11', '12', '13', '14'].map((b) => timeAt(d, b, r.start.id))).toEqual(['10:00:00.10', null, '10:02:00.20', '10:03:00.30']);
    // The marker was used: someone who saw the old one is told.
    expect((await refused(bob.marker(r.setId, r.start.id, { runId: runOf(d, '15').id, version: moved.version }))).status).toBe(409);
  });

  it('pauses a point: its times go on no boat until it resumes', async () => {
    const r = await race();
    let d = await r.get();
    const mk = d.markers.find((m) => m.pointId === r.start.id)!;
    const p = await ann.marker(r.setId, r.start.id, { paused: true, version: mk.version });
    expect(p).toMatchObject({ paused: true, runId: runOf(d, '11').id });
    await r.fire(['C0', '09:59:30.00']);
    await ann.marker(r.setId, r.start.id, { paused: false, version: p.version });
    await r.fire(['C0', '10:00:00.10']);
    d = await r.get();
    expect(timeAt(d, '11', r.start.id)).toBe('10:00:00.10');
    expect((await ann.crossings(runOf(d, '11').id, r.start.id)).crossings[0]).toMatchObject({ time: '09:59:30.00', unplaced: 'paused' });
  });

  it('says which times a camera estimated, and stops saying so when another takes their place', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.000', ['camera', 'estimated']], ['C0', '10:01:00.000', ['camera']], ['C5', '10:01:30.500', ['camera', 'estimated']]);
    let d = await r.get();
    expect([cell(d, '11', r.start.id), cell(d, '12', r.start.id), cell(d, '11', r.finish.id)].map((t) => t?.estimated ?? false)).toEqual([true, false, true]);
    expect(elapsedOf(d, '11')).toBe('90.500');
    const k = await ann.keyIn({ ...ref(d, '11', r.finish.id), time: '10:01:30.400' });
    expect(k.times.find((t) => t.pointId === r.finish.id)?.estimated).toBeUndefined();
    d = await r.get();
    expect(cell(d, '11', r.finish.id)).toMatchObject({ kind: 'hand', time: '10:01:30.400' });
    expect(cell(d, '11', r.finish.id)?.estimated).toBeUndefined();
  });

  it('ignores test impulses and impulses cleared on the Timy', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.10', ['test']], ['C0', '10:00:05.00', ['cleared']]);
    expect((await r.get()).times).toEqual([]);
  });
});

describe('fixing times', () => {
  it('False time voids a splash at the finish; the real finish lands in the same cell', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.10'], ['C5', '10:00:40.00']);
    let d = await r.get();
    const t = await ann.falseTime(ref(d, '11', r.finish.id));
    expect(t.times[0]).toMatchObject({ time: null, cleared: false });
    await r.fire(['C5', '10:01:35.50']);
    d = await r.get();
    expect(timeAt(d, '11', r.finish.id)).toBe('10:01:35.50');
    expect((await ann.crossings(runOf(d, '11').id, r.finish.id)).crossings.map((g) => [g.time, g.voided])).toEqual([['10:00:40.00', true], ['10:01:35.50', false]]);
  });

  it('× clears a cell: no automatic time lands in it, the next finish goes on the next boat', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.10'], ['C0', '10:01:00.10']);
    let d = await r.get();
    await ann.clearTime(ref(d, '11', r.finish.id));
    await r.fire(['C5', '10:02:30.00']);
    d = await r.get();
    expect(cell(d, '11', r.finish.id)).toMatchObject({ time: null, cleared: true });
    expect(timeAt(d, '12', r.finish.id)).toBe('10:02:30.00');
  });

  it('drags a finish to another boat, swapping when it has one (overtaking), with a lock per cell', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.10'], ['C0', '10:01:00.10'], ['C5', '10:02:00.00'], ['C5', '10:02:30.00']);
    const d = await r.get();
    const stale = ref(d, '12', r.finish.id);
    await ann.moveTime(ref(d, '11', r.finish.id), ref(d, '12', r.finish.id));
    let now = await r.get();
    expect([timeAt(now, '11', r.finish.id), timeAt(now, '12', r.finish.id)]).toEqual(['10:02:30.00', '10:02:00.00']);
    expect(cell(now, '11', r.finish.id)!.how).toBe('moved');
    // Bob still had the old finish on his screen.
    const e = await refused(bob.clearTime(stale));
    expect(e.status).toBe(409);
    expect(e.message).toMatch(/^Ann set bib 12's Finish to 10:02:00.00 a moment ago/);
    // Times stay with their boats when the start order changes.
    await ann.moveRun(runOf(now, '12').id, 0, runOf(now, '12').versions.order);
    now = await r.get();
    expect(now.runs.slice(0, 2).map((x) => [x.bib, timeAt(now, x.bib, r.finish.id)])).toEqual([['12', '10:02:00.00'], ['11', '10:02:30.00']]);
  });

  it('Recover time picks another channel of the crossing, or swaps a time from another boat', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.10'], ['C1', '10:00:00.12'], ['C0', '10:01:00.10']);
    let d = await r.get();
    const list = await ann.crossings(runOf(d, '11').id, r.start.id);
    const backup = list.crossings[0]!.channels.find((c) => c.channel === 'C1')!;
    await ann.recover({ ...ref(d, '11', r.start.id), crossingId: list.crossings[0]!.id, seq: backup.seq });
    d = await r.get();
    expect(cell(d, '11', r.start.id)).toMatchObject({ time: '10:00:00.12', kind: 'backup', how: 'recovered' });
    // 12's start, picked for 11: the two swap.
    const twelve = list.crossings.find((g) => g.bib === '12')!;
    expect(list.crossings.map((g) => g.between)).toEqual([true, false]);
    await ann.recover({ ...ref(d, '11', r.start.id), crossingId: twelve.id });
    d = await r.get();
    expect([timeAt(d, '11', r.start.id), timeAt(d, '12', r.start.id)]).toEqual(['10:01:00.10', '10:00:00.12']);
  });

  it('keys in a backup stopwatch time as a run time, replacing the time there, and elapsed says hand', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.10'], ['C5', '10:01:00.00']);
    let d = await r.get();
    const k = await ann.keyIn({ ...ref(d, '11', r.finish.id), runTime: '1:35.31' });
    expect(k.times[0]).toMatchObject({ time: '10:01:35.41', kind: 'hand', how: 'keyed' });
    d = await r.get();
    expect(d.elapsed.find((e) => e.runId === runOf(d, '11').id)).toMatchObject({ seconds: '95.31', hand: true });
    const list = await ann.crossings(runOf(d, '11').id, r.finish.id);
    expect(list.crossings.map((g) => [g.time, g.voided, g.typed, g.keyedBy])).toEqual([['10:01:00.00', true, null, null], ['10:01:35.41', false, '1:35.31', 'Ann']]);
    expect((await refused(ann.keyIn({ ...ref(d, '12', r.finish.id), runTime: '95' }))).message).toBe('A run time needs a start time on this row.');
    expect((await refused(ann.keyIn({ ...ref(d, '11', r.finish.id), time: '09:59:00' }))).message).toMatch(/before this boat's start/);
  });

  it('undoes your own last change, and refuses if someone changed that cell since', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.10'], ['C5', '10:01:35.00']);
    let d = await r.get();
    await ann.keyIn({ ...ref(d, '11', r.finish.id), time: '10:01:36.00' });
    // Bob's change elsewhere doesn't get in the way of Ann's undo.
    await bob.changeRun(runOf(d, '12').id, { field: 'note', value: 'Swim', version: runOf(d, '12').versions.note });
    expect((await ann.undo(r.id)).undone).toBe(2);
    d = await r.get();
    expect(cell(d, '11', r.finish.id)).toMatchObject({ time: '10:01:35.00', kind: 'primary' });
    expect((await ann.crossings(runOf(d, '11').id, r.finish.id)).crossings.map((g) => [g.time, g.voided, g.unplaced])).toEqual([
      ['10:01:35.00', false, null], ['10:01:36.00', false, 'undone'],
    ]);
    // Bob clears the finish; Ann's earlier False time can't be undone over it.
    await ann.falseTime(ref(d, '11', r.finish.id));
    d = await r.get();
    await bob.keyIn({ ...ref(d, '11', r.finish.id), time: '10:01:37.00' });
    expect((await refused(ann.undo(r.id))).message).toMatch(/^Bob has changed it since/);
    expect((await bob.undo(r.id)).undone).toBe(1);
  });

  it('won\'t remove a boat with times, and Start times… leaves boats that started alone', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.10']);
    const d = await r.get();
    expect((await refused(ann.removeRun(runOf(d, '11').id, d.historySeq))).message).toMatch(/has times/);
    await ann.startTimes(r.setId, { fromRunId: runOf(d, '11').id, first: '11:00', interval: '1:00', seen: d.historySeq });
    expect((await r.get()).runs.map((x) => x.sched)).toEqual(['10:00:00', '11:00:00', '11:01:00', '11:02:00', '11:03:00']);
  });

  it('tells open screens when something changes', async () => {
    const r = await race();
    const ctl = new AbortController();
    const res = await fetch(`${s.url}/v1/events/${r.id}/changes`, { signal: ctl.signal });
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let got = '';
    const seen = (async () => { while (!got.includes('event: changed')) { const { value, done } = await reader.read(); if (done) break; got += value; } })();
    await r.fire(['C0', '10:00:00.10']);
    await Promise.race([seen, new Promise((ok) => setTimeout(ok, 3000))]);
    ctl.abort();
    expect(got).toMatch(/event: changed\ndata: \{"historySeq":"\d+"\}/);
  });

  it('remembers how far it has read the ledger', async () => {
    const r = await race();
    await r.fire(['C0', '10:00:00.10']);
    const { rows } = await s.sql('select last_seq::text as seq from slalom.ledger_cursors');
    expect(BigInt(rows[0].seq)).toBe(s.app.get(Placer).lastSeq);
  });
});
