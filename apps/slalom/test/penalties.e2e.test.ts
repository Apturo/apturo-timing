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
const result = (d: EventDetail, runId: string) => d.results.find((x) => x.runId === runId)!;

describe('penalties', () => {
  it('takes the majority of everyone\'s marks, adds Pen to the elapsed time exactly and ranks in class', async () => {
    const { id, run } = await race();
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

  it('locks each person\'s mark on its own: another device of the same judge is told, others never wait', async () => {
    const { id, run } = await race();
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
});
