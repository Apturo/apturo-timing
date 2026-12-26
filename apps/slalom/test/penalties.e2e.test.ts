import { randomUUID } from 'node:crypto';
import { LedgerClient } from '@apturo-timing/ledger-client';
import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { type EventDetail, SlalomClient, SlalomError } from '@apturo-timing/slalom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';
import { Placer } from '../src/times/placer.js';

let ledger: TestLedger;
let s: TestSlalom;
const as = (actor: string) => new SlalomClient({ baseUrl: s.url, actor });

beforeAll(async () => {
  ledger = await startTestLedger();
  s = await startTestSlalom({ LEDGER_URL: ledger.url });
});
afterAll(async () => { await s?.close(); await ledger?.close(); });

const refused = async (p: Promise<unknown>): Promise<SlalomError> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(SlalomError);
  return e as SlalomError;
};

/** Three boats on 6 gates in 2 sections; 11 and 12 finished (95.31 and 101.4), 13 on the course. */
async function race() {
  const ann = as('Ann');
  const up = await ledger.admin().createUploader({ name: `Shed ${randomUUID().slice(0, 6)}` });
  const timy = new LedgerClient({ baseUrl: ledger.url, token: up.key.key });
  const d0 = await ann.createEvent({ name: 'Club race' });
  const id = d0.event.id;
  await ann.addPoint(id, { name: 'Start', role: 'start', channels: [{ uploaderId: up.uploader.id, channel: 'C0' }] });
  await ann.addPoint(id, { name: 'Finish', role: 'finish', channels: [{ uploaderId: up.uploader.id, channel: 'C5' }] });
  const { set } = await ann.addSet(id, { name: 'Run 1', course: { gates: 6, sections: [{ first: 1, last: 3 }, { first: 4, last: 6 }] } });
  await ann.addRuns(set.id, { text: 'Bib\tName\tClass\n11\tAroha Ngata\tK1W\n12\tChloe Tait\tK1W\n13\tBen Carter\tK1M' });
  await ann.setLive(id, set.id, d0.event.liveVersion);
  const r = await timy.postImpulses({ impulses: [['C0', '10:00:00.00'], ['C0', '10:01:00.0'], ['C5', '10:01:35.31'], ['C0', '10:02:00.00'], ['C5', '10:02:41.4']].map(([channel, deviceTime]) => ({ id: randomUUID(), channel: channel!, deviceTime: deviceTime!, deviceReceivedAt: `2026-12-27T${deviceTime!.slice(0, 8)}Z` })) });
  const last = BigInt(r.results.at(-1)!.seq!);
  for (let i = 0; i < 200 && s.app.get(Placer).lastSeq < last; i++) await new Promise((ok) => setTimeout(ok, 25));
  const d = await ann.event(id);
  return { id, d, run: (bib: string) => d.runs.find((x) => x.bib === bib)!.id };
}
/** Turn on crowd judging for a race. */
const crowd = async (id: string, on = true) => {
  const e = (await as('Ann').event(id)).event;
  return as('Ann').changeEvent(id, { field: 'crowdJudging', value: on, version: e.crowdVersion });
};
const gate = (d: EventDetail, runId: string, n: number) => d.gates.find((g) => g.runId === runId && g.gate === n);
const result = (d: EventDetail, runId: string) => d.results.find((x) => x.runId === runId)!;

describe('penalties', () => {
  it('marks the rest of a run clear, leaving every entry alone, as one undo', async () => {
    const { id, run } = await race();
    const ann = as('Ann'), kim = as('Kim'), r = run('11');
    await ann.mark({ runId: r, gate: 4, value: 2, version: 0 });
    await kim.mark({ runId: r, gate: 6, value: 50, version: 0 });
    // Entered then emptied: nothing there, so it's cleared too.
    await kim.mark({ runId: r, gate: 1, value: 2, version: 0 });
    await kim.mark({ runId: r, gate: 1, value: null, version: 1 });
    expect(await ann.restClear(r)).toEqual([1, 2, 3, 5]);
    let d = await ann.event(id);
    expect([1, 2, 3, 4, 5, 6].map((n) => gate(d, r, n)?.value)).toEqual([0, 0, 0, 2, 0, 50]);
    expect(result(d, r)).toMatchObject({ pen: 52, total: '147.31', provisional: false, outstanding: [] });
    expect(d.gates.filter((g) => g.runId !== r)).toEqual([]);
    expect(await ann.restClear(r)).toEqual([]);
    await ann.undo(id);
    d = await ann.event(id);
    expect([1, 2, 3, 4, 5, 6].map((n) => gate(d, r, n)?.value)).toEqual([undefined, undefined, undefined, 2, undefined, 50]);
  });

  it('with crowd judging, the rest clear leaves gates anyone has marked', async () => {
    const { id, run } = await race();
    await crowd(id);
    await as('Kim').mark({ runId: run('12'), gate: 3, value: 2, version: 0 });
    // Two officials at once: each gate is cleared once.
    const [a, b] = await Promise.all([as('Ann').restClear(run('12')), as('Lee').restClear(run('12'))]);
    expect([...a, ...b].sort()).toEqual([1, 2, 4, 5, 6]);
    const d = await as('Ann').event(id);
    expect(gate(d, run('12'), 3)).toMatchObject({ value: 2, votes: { 0: 0, 2: 1, 50: 0 } });
    expect(gate(d, run('12'), 5)).toMatchObject({ value: 0, votes: { 0: 1, 2: 0, 50: 0 } });
  });

  it('counts the last entry for a gate, whoever made it', async () => {
    const { id, d: d0, run } = await race();
    expect(d0.event.crowdJudging).toBe(false);
    const ann = as('Ann');
    // Kim and Lee say 50; Sam, last, says 2. None of them is refused, whatever their screens showed.
    for (const [who, value] of [['Kim', 50], ['Lee', 50], ['Sam', 2]] as const) await as(who).mark({ runId: run('11'), gate: 2, value, version: 0 });
    let d = await ann.event(id);
    expect(gate(d, run('11'), 2)).toMatchObject({ value: 2, split: false, tie: false, votes: { 0: 0, 2: 1, 50: 0 } });
    expect(result(d, run('11'))).toMatchObject({ pen: 2, total: '97.31' });
    // Kim again, from a screen that still showed Kim's own first entry.
    await as('Kim').mark({ runId: run('11'), gate: 2, value: 50, version: 0 });
    expect(gate(await ann.event(id), run('11'), 2)!.value).toBe(50);
    // Emptying the gate empties it: nobody's earlier entry comes back.
    await as('Lee').mark({ runId: run('11'), gate: 2, value: null, version: 0 });
    d = await ann.event(id);
    expect(gate(d, run('11'), 2)).toBeUndefined();
    expect(result(d, run('11'))).toMatchObject({ pen: 0 });
  });

  it('settles on one of several entries made at once', async () => {
    const { id, run } = await race();
    await Promise.all(['A', 'B', 'C', 'D', 'E', 'F'].map((who, i) => as(who).mark({ runId: run('12'), gate: 1, value: i % 2 ? 2 : 50, version: 0 })));
    const d = await as('Ann').event(id);
    const at = d.marks.filter((m) => m.runId === run('12')).map((m) => m.at);
    expect(new Set(at).size).toBe(at.length);
    const last = d.marks.filter((m) => m.runId === run('12')).sort((a, b) => a.at.localeCompare(b.at)).at(-1)!;
    expect(gate(d, run('12'), 1)!.value).toBe(last.value);
  });

  it('undoes an entry back to the one before it, unless someone has entered the gate since', async () => {
    const { id, run } = await race();
    await as('Kim').mark({ runId: run('11'), gate: 3, value: 2, version: 0 });
    await as('Sam').mark({ runId: run('11'), gate: 3, value: 50, version: 0 });
    // Sam's was a slip: Kim's counts again.
    await as('Sam').undo(id);
    expect(gate(await as('Ann').event(id), run('11'), 3)!.value).toBe(2);
    // Sam enters and takes it back once more: still Kim's.
    await as('Sam').mark({ runId: run('11'), gate: 3, value: 0, version: 0 });
    await as('Sam').undo(id);
    expect(gate(await as('Ann').event(id), run('11'), 3)!.value).toBe(2);
    await as('Sam').mark({ runId: run('11'), gate: 3, value: 50, version: 0 });
    await as('Kim').mark({ runId: run('11'), gate: 3, value: 0, version: 0 });
    expect((await refused(as('Sam').undo(id))).message).toMatch(/^Kim has changed it since/);
    // Emptying a gate can be undone too.
    await as('Kim').mark({ runId: run('11'), gate: 3, value: null, version: 0 });
    await as('Kim').undo(id);
    expect(gate(await as('Ann').event(id), run('11'), 3)!.value).toBe(0);
  });

  it('keeps everyone\'s entries when crowd judging is turned on or off', async () => {
    const { id, run } = await race();
    for (const [who, value] of [['Kim', 50], ['Lee', 50], ['Sam', 2]] as const) await as(who).mark({ runId: run('11'), gate: 2, value, version: 0 });
    expect((await crowd(id)).crowdJudging).toBe(true);
    let d = await as('Ann').event(id);
    expect(gate(d, run('11'), 2)).toMatchObject({ value: 50, split: true });
    // Taking your own mark back in the crowd says nothing about the gate, now or once it's off again.
    await as('Sam').mark({ runId: run('11'), gate: 2, value: null, version: d.marks.find((m) => m.judge === 'Sam')!.version });
    await crowd(id, false);
    d = await as('Ann').event(id);
    expect(gate(d, run('11'), 2)).toMatchObject({ value: 50, split: false });
    // Someone with an old page is told, and a race copied from this one is judged the same way.
    expect((await refused(as('Bob').changeEvent(id, { field: 'crowdJudging', value: true, version: 1 }))).message).toMatch(/set crowd judging to off/);
    await crowd(id);
    expect((await as('Ann').createEvent({ name: 'Next week', copyFrom: id })).event.crowdJudging).toBe(true);
  });

  it('with crowd judging, takes the majority of everyone\'s marks, adds Pen to the elapsed time exactly and ranks in class', async () => {
    const { id, run } = await race();
    await crowd(id);
    await Promise.all([
      as('Sam').mark({ runId: run('11'), gate: 2, value: 50, version: 0 }),
      as('Kim').mark({ runId: run('11'), gate: 2, value: 50, version: 0, device: 'phone' }),
      as('Lee').mark({ runId: run('11'), gate: 2, value: 2, version: 0, device: 'phone' }),
      as('Sam').mark({ runId: run('12'), gate: 5, value: 2, version: 0 }),
      as('Kim').mark({ runId: run('12'), gate: 5, value: 50, version: 0 }),
    ]);
    const d = await as('Ann').event(id);
    expect(d.gates.find((g) => g.runId === run('11') && g.gate === 2)).toMatchObject({ value: 50, split: true, tie: false, votes: { 0: 0, 2: 1, 50: 2 } });
    // A tie: the lower value counts, and it's flagged.
    expect(d.gates.find((g) => g.runId === run('12') && g.gate === 5)).toMatchObject({ value: 2, tie: true });
    expect(result(d, run('11'))).toMatchObject({ pen: 50, total: '145.31', rank: 2, provisional: true });
    expect(result(d, run('12'))).toMatchObject({ pen: 2, total: '103.4', rank: 1 });
    expect(result(d, run('13'))).toMatchObject({ pen: 0, total: null, rank: null });
    expect(d.marks).toHaveLength(5);
  });

  it('shows which section hasn\'t marked which boat once it has gone past', async () => {
    const { id, run } = await race();
    // Section 2 marked bib 13 (on the course), so section 1 is behind it.
    await as('S2').mark({ runId: run('13'), gate: 4, value: 0, version: 0 });
    for (const g of [1, 2, 3]) await as('S1').mark({ runId: run('11'), gate: g, value: 0, version: 0 });
    const d = await as('Ann').event(id);
    expect(result(d, run('11'))).toMatchObject({ outstanding: [4, 5, 6], waitingOn: [2] });
    expect(result(d, run('12'))).toMatchObject({ outstanding: [1, 2, 3, 4, 5, 6], waitingOn: [1, 2] });
    expect(result(d, run('13'))).toMatchObject({ outstanding: [1, 2, 3], waitingOn: [1] });
  });

  it('with crowd judging, locks each person\'s mark on its own: another device of the same judge is told, others never wait', async () => {
    const { id, run } = await race();
    await crowd(id);
    const m = await as('Sam').mark({ runId: run('11'), gate: 1, value: 2, version: 0 });
    const e = await refused(as('Sam').mark({ runId: run('11'), gate: 1, value: 50, version: 0, device: 'phone' }));
    expect(e.status).toBe(409);
    expect(e.message).toMatch(/^Sam set your mark at gate 1 for bib 11 to 2/);
    // The same mark again is fine; taking it back is null.
    await as('Sam').mark({ runId: run('11'), gate: 1, value: 2, version: 0 });
    await as('Sam').mark({ runId: run('11'), gate: 1, value: null, version: m.version });
    const d = await as('Ann').event(id);
    expect(d.gates.some((g) => g.runId === run('11'))).toBe(false);
    expect((await refused(as('Sam').mark({ runId: run('11'), gate: 9, value: 2, version: 0 }))).status).toBe(400);
  });

  it('undoes your own last mark', async () => {
    const { id, run } = await race();
    const sam = as('Sam');
    const m = await sam.mark({ runId: run('11'), gate: 3, value: 2, version: 0 });
    await sam.mark({ runId: run('11'), gate: 3, value: 50, version: m.version });
    expect((await sam.undo(id)).undone).toBe(1);
    const d = await sam.event(id);
    expect(d.gates.find((g) => g.runId === run('11'))).toMatchObject({ gate: 3, value: 2 });
  });

  it('deletes a run with its times and penalties; Undo passes over what was done in it', async () => {
    const { id, d: d0, run } = await race();
    const ann = as('Ann');
    const set = d0.sets[0]!;
    const { set: two } = await ann.addSet(id, { name: 'Run 2', course: { gates: 6, sections: [] }, copyFrom: { setId: set.id, order: 'start', bibs: 'keep', firstBib: 1 } });
    const other = (await ann.event(id)).runs.find((r) => r.setId === two.id && r.bib === '11')!;
    await ann.mark({ runId: other.id, gate: 1, value: 2, version: 0 });
    await ann.mark({ runId: run('11'), gate: 1, value: 50, version: 0 });
    // Not while it's live.
    expect((await refused(ann.removeSet(set.id, set.version))).message).toMatch(/is live/);
    await ann.setLive(id, null, (await ann.event(id)).event.liveVersion);
    await ann.removeSet(set.id, set.version);
    let d = await ann.event(id);
    expect(d.sets.map((x) => x.name)).toEqual(['Run 2']);
    expect(d.runs).toHaveLength(3);
    expect(d.times.filter((t) => t.time)).toHaveLength(0);
    expect(d.marks).toHaveLength(1);
    // Ann's last change was in the deleted run: Undo takes back the one before it.
    expect((await ann.undo(id)).undone).toBe(1);
    d = await ann.event(id);
    expect(gate(d, other.id, 1)).toBeUndefined();
  });
});
