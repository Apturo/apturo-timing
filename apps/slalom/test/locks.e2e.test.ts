import { SlalomClient, SlalomError } from '@apturo-timing/slalom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';

let s: TestSlalom;
const as = (actor: string) => new SlalomClient({ baseUrl: s.url, actor });
beforeAll(async () => { s = await startTestSlalom({ LEDGER_URL: 'http://127.0.0.1:9' }); });
afterAll(async () => { await s?.close(); });

const refused = async (p: Promise<unknown>, about: RegExp) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(SlalomError);
  expect((e as SlalomError).status).toBe(409);
  expect((e as SlalomError).message).toMatch(about);
};

/** Two runs of 4 gates. In Run 1, 11 has a start and a finish, 12 a start, 13 nothing. Nothing is live. */
async function race() {
  const ann = as('Ann');
  const d0 = await ann.createEvent({ name: 'Club race', raceType: 'best', gates: 4 }), id = d0.event.id;
  await ann.addPoint(id, { name: 'Start', role: 'start', channels: [] });
  await ann.addPoint(id, { name: 'Finish', role: 'finish', channels: [] });
  const [one, two] = d0.sets as [typeof d0.sets[0] & object, typeof d0.sets[0] & object];
  for (const x of [one, two]) await ann.addRuns(x.id, { text: 'Bib\tName\tClass\n11\tAroha Ngata\tK1W\n12\tChloe Tait\tK1W\n13\tBen Carter\tK1M' });
  const d = await ann.event(id);
  const run = (set: { id: string }, bib: string) => d.runs.find((r) => r.setId === set.id && r.bib === bib)!;
  const at = (role: string) => d.points.find((p) => p.role === role)!.id;
  await ann.keyIn({ runId: run(one, '11').id, pointId: at('start'), time: '10:00:00.00', version: 0 });
  await ann.keyIn({ runId: run(one, '11').id, pointId: at('finish'), time: '10:01:35.31', version: 0 });
  await ann.keyIn({ runId: run(one, '12').id, pointId: at('start'), time: '10:01:00.00', version: 0 });
  await ann.mark({ runId: run(one, '11').id, gate: 1, value: 2, version: 0 });
  return { id, one, two, run, at, ann };
}

describe('locking', () => {
  it('refuses every change to a locked run, and leaves the other runs open', async () => {
    const { id, one, two, run, at, ann } = await race();
    expect(await ann.lockSet(one.id, { markMissing: true })).toEqual({ dnf: 1, dns: 1 });
    const d = await ann.event(id), a = d.runs.find((r) => r.id === run(one, '11').id)!;
    expect(d.sets[0]).toMatchObject({ lockedBy: 'Ann' });
    expect(d.sets[0]!.lockedAt).not.toBeNull();
    expect(d.sets[1]!.lockedAt).toBeNull();
    expect(d.runs.filter((r) => r.setId === one.id).map((r) => r.status)).toEqual(['', 'DNF', 'DNS']);

    const kim = as('Kim'), no = /^Run 1 is locked/, cell = { runId: a.id, pointId: at('finish'), version: 1 };
    await refused(kim.mark({ runId: a.id, gate: 2, value: 2, version: 0 }), no);
    await refused(ann.mark({ runId: a.id, gate: 1, value: 0, version: 1 }), no);
    await refused(kim.restClear(a.id), no);
    await refused(kim.keyIn({ ...cell, time: '10:01:36.00' }), no);
    await refused(kim.clearTime(cell), no);
    await refused(kim.falseTime(cell), no);
    await refused(kim.changeRun(a.id, { field: 'status', value: 'DSQ', version: a.versions.status }), no);
    await refused(kim.changeRun(a.id, { field: 'bib', value: '99', version: a.versions.bib }), no);
    await refused(kim.removeRun(run(one, '13').id, d.historySeq), no);
    await refused(kim.addRuns(one.id, { text: 'Bib\tName\n20\tNew Boat' }), no);
    await refused(kim.changeSet(one.id, { field: 'name', value: 'Heats', version: d.sets[0]!.version }), no);
    await refused(kim.setCourse(one.id, { gates: 6, sections: [] }, d.sets[0]!.courseVersion), no);
    await refused(kim.removeSet(one.id, d.sets[0]!.version), no);
    await refused(kim.setLive(id, one.id, d.event.liveVersion), no);
    await refused(ann.undo(id), no);
    await refused(kim.changeEvent(id, { field: 'crowdJudging', value: true, version: d.event.crowdVersion }), no);
    await refused(kim.changePoint(at('finish'), { field: 'role', value: 'split', version: 1 }), no);
    const after = await ann.event(id);
    expect(after.runs).toEqual(d.runs);
    expect(after.times).toEqual(d.times);
    expect(after.marks).toEqual(d.marks);

    // Run 2 carries on, and a misspelt name can be put right.
    await kim.mark({ runId: run(two, '11').id, gate: 2, value: 2, version: 0 });
    await kim.changeRun(a.id, { field: 'name', value: 'Aroha Ngatai', version: a.versions.name });
    await kim.setLive(id, two.id, d.event.liveVersion);

    await ann.unlockSet(one.id);
    await kim.mark({ runId: a.id, gate: 2, value: 2, version: 0 });
  });

  it('doesn\'t lock a live run, and says nothing about boats in a run nobody raced', async () => {
    const { id, one, two, ann } = await race();
    await ann.setLive(id, one.id, (await ann.event(id)).event.liveVersion);
    await refused(ann.lockSet(one.id, { markMissing: false }), /^Run 1 is live\. Stop it/);
    await refused(ann.lockEvent(id, { markMissing: false }), /^Run 1 is live\. Stop it/);
    expect(await ann.lockSet(two.id, { markMissing: true })).toEqual({ dnf: 0, dns: 0 });
  });

  it('locks a whole race; unlocking it leaves its runs locked', async () => {
    const { id, one, run, at, ann } = await race();
    expect(await ann.lockEvent(id, { markMissing: false })).toEqual({ dnf: 0, dns: 0 });
    const d = await ann.event(id), no = /^This race is locked/;
    expect(d.event).toMatchObject({ lockedBy: 'Ann' });
    expect(d.sets.every((x) => x.lockedAt)).toBe(true);
    await refused(ann.addSet(id, { name: 'Run 3', course: { gates: 0, sections: [] } }), no);
    await refused(ann.addPoint(id, { name: 'Split', role: 'split', channels: [] }), no);
    await refused(ann.changePoint(at('start'), { field: 'name', value: 'Top', version: 1 }), no);
    await refused(ann.changeRun(run(one, '11').id, { field: 'name', value: 'X', version: 1 }), no);
    await refused(ann.unlockSet(one.id), /Unlock the race first/);
    await refused(ann.removeEvent(id), /is locked\. Unlock it first/);
    await ann.unlockEvent(id);
    expect((await ann.event(id)).sets.every((x) => x.lockedAt)).toBe(true);
    // Deleting a whole race takes its locked runs with it.
    await ann.removeEvent(id);
  });

  it('tells a judge\'s phone the run is locked, and which penalties weren\'t counted', async () => {
    const { id, one, run, ann } = await race();
    const { link } = await ann.newJudgingLink(id);
    const j = await ann.joinJudging(link!.token, 'Lee'), lee = new SlalomClient({ baseUrl: s.url, judgePass: j.pass });
    expect((await lee.judgeRace())!.run).toMatchObject({ name: 'Run 1', locked: false });
    await ann.lockSet(one.id, { markMissing: false });
    expect((await lee.judgeRace())!.run).toMatchObject({ locked: true });
    // Tapped before the lock, with no signal, and sent after it.
    const r = await lee.judgeMarks({ marks: [{ runId: run(one, '11').id, gate: 3, value: 2, agoMs: 600_000 }] });
    expect(r.refused).toMatchObject([{ gate: 3, locked: true }]);
    expect((await ann.event(id)).marks).toHaveLength(1);
  });

  it('never lets a change slip in while a run is being locked', async () => {
    const { id, one, run, ann } = await race();
    const judges = Array.from({ length: 8 }, (_, i) => as(`Judge ${i}`));
    const tries = judges.flatMap((k, i) => [11, 12, 13].map((b) => k.mark({ runId: run(one, String(b)).id, gate: 1 + (i % 4), value: 2, version: 0 }).then(() => 1, () => 0)));
    await ann.lockSet(one.id, { markMissing: false });
    const atLock = JSON.stringify((await ann.event(id)).marks);
    await Promise.all(tries);
    expect(JSON.stringify((await ann.event(id)).marks)).toBe(atLock);
  });
});
