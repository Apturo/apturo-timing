import { randomUUID } from 'node:crypto';
import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { type EventDetail, SlalomClient, SlalomError } from '@apturo-timing/slalom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';

let ledger: TestLedger;
let s: TestSlalom;
let ann: SlalomClient;
let bob: SlalomClient;
const up = randomUUID();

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

/** An event with a Run 1 of five competitors (Ben Carter in two classes). */
async function race(): Promise<{ d: EventDetail; setId: string }> {
  const d = await ann.createEvent({ name: 'Mangahao club race', date: '2026-12-27' });
  await ann.addPoint(d.event.id, { name: 'Start', role: 'start', channels: [{ uploaderId: up, channel: 'C0' }, { uploaderId: up, channel: 'C1' }] });
  await ann.addPoint(d.event.id, { name: 'Finish', role: 'finish', channels: [{ uploaderId: up, channel: 'C5' }] });
  const { set } = await ann.addSet(d.event.id, { name: 'Run 1', course: { gates: 18, sections: [{ first: 1, last: 4 }, { first: 5, last: 8 }, { first: 9, last: 12 }, { first: 13, last: 15 }, { first: 16, last: 18 }] } });
  const r = await ann.addRuns(set.id, {
    text: 'Bib\tName\tClub\tClass\tStart\n11\tAroha Ngata\tHutt\tK1W\t10:12\n12\tBen Carter\tHutt\tK1M\t10:13\n13\tChloe Tait\tKawau\tK1W\t10:14\n21\tBen Carter\tHutt\tC1M\t10:22\n14\tDaniel Ruru\tKawau\tK1M\t10:15',
  });
  expect(r.runs).toHaveLength(5);
  return { d: await ann.event(d.event.id), setId: set.id };
}

describe('events, classes, timing points and sets', () => {
  it('sets up a race: points, a course in sections, and a start list pasted from Excel with classes', async () => {
    const { d } = await race();
    expect(d.event).toMatchObject({ name: 'Mangahao club race', date: '2026-12-27', createdBy: 'Ann', liveSetId: null });
    expect(d.points.map((p) => [p.name, p.role, p.channels.length])).toEqual([['Start', 'start', 2], ['Finish', 'finish', 1]]);
    expect(d.classes.map((c) => c.name)).toEqual(['K1W', 'K1M', 'C1M']);
    expect(d.sets[0]!.gates).toHaveLength(18);
    expect(d.sets[0]!.sections.map((x) => `${x.first}-${x.last}`)).toEqual(['1-4', '5-8', '9-12', '13-15', '16-18']);
    expect(d.runs.map((r) => [r.bib, r.name, d.classes.find((c) => c.id === r.classId)?.name, r.sched])).toEqual([
      ['11', 'Aroha Ngata', 'K1W', '10:12:00'], ['12', 'Ben Carter', 'K1M', '10:13:00'], ['13', 'Chloe Tait', 'K1W', '10:14:00'],
      ['21', 'Ben Carter', 'C1M', '10:22:00'], ['14', 'Daniel Ruru', 'K1M', '10:15:00'],
    ]);
    // Ben Carter racing two classes is one person.
    const ben = d.runs.filter((r) => r.name === 'Ben Carter');
    expect(ben[0]!.paddlerId).toBe(ben[1]!.paddlerId);
  });

  it('skips lines already in the set, and numbers runs pasted without bibs', async () => {
    const { setId } = await race();
    const again = await ann.addRuns(setId, { text: 'Bib\tName\tClass\tStart\n11\tAroha Ngata\tK1W\t10:12' });
    expect(again).toMatchObject({ runs: [], skipped: 1 });
    const more = await ann.addRuns(setId, { rows: [{ name: 'Emma Hughes', cls: 'K1W' }, { name: 'Finn O\'Brien', cls: 'C1M' }], missing: '23' });
    expect(more.runs.map((r) => r.bib)).toEqual(['22', '24']);
  });

  it('refuses a course whose sections don\'t split it in order', async () => {
    const { d, setId } = await race();
    const set = d.sets.find((x) => x.id === setId)!;
    expect((await refused(ann.setCourse(setId, { gates: 10, sections: [{ first: 1, last: 4 }, { first: 6, last: 10 }] }, set.courseVersion))).status).toBe(400);
    expect((await refused(ann.setCourse(setId, { gates: 10, sections: [{ first: 1, last: 4 }] }, set.courseVersion))).status).toBe(400);
    const changed = await ann.setCourse(setId, { gates: 10, sections: [{ first: 1, last: 5 }, { first: 6, last: 10 }] }, set.courseVersion);
    expect(changed).toMatchObject({ courseVersion: set.courseVersion + 1 });
    // Someone with the old course on their screen is told.
    const e = await refused(bob.setCourse(setId, { gates: 12, sections: [] }, set.courseVersion));
    expect(e.status).toBe(409);
    expect(e.message).toMatch(/course was changed a moment ago \(it has 10 gates in 2 sections\)/);
  });

  it('copies a set\'s competitors into a new set, reversed and numbered afresh', async () => {
    const { d, setId } = await race();
    const { set, runs } = await ann.addSet(d.event.id, { name: 'Run 2', course: { gates: 18 }, copyFrom: { setId, order: 'reverse', bibs: 'fresh', firstBib: 101 } });
    expect(set.name).toBe('Run 2');
    expect(runs.map((r) => [r.bib, r.name])).toEqual([['101', 'Daniel Ruru'], ['102', 'Ben Carter'], ['103', 'Chloe Tait'], ['104', 'Ben Carter'], ['105', 'Aroha Ngata']]);
    expect(runs.every((r) => r.sched === '')).toBe(true);
  });

  it('copies an event\'s setup but not its runs', async () => {
    const { d } = await race();
    const copy = await ann.createEvent({ name: 'Next club race', copyFrom: d.event.id });
    expect(copy.points.map((p) => p.name)).toEqual(['Start', 'Finish']);
    expect(copy.classes.map((c) => c.name)).toEqual(['K1W', 'K1M', 'C1M']);
    expect(copy.sets.map((x) => [x.name, x.gates.length, x.sections.length])).toEqual([['Run 1', 18, 5]]);
    expect(copy.runs).toEqual([]);
  });

  it('makes a set live and stops', async () => {
    const { d, setId } = await race();
    const live = await ann.setLive(d.event.id, setId, d.event.liveVersion);
    expect(live.liveSetId).toBe(setId);
    expect((await refused(ann.removeSet(setId, d.sets[0]!.version))).message).toMatch(/is live/);
    const stopped = await ann.setLive(d.event.id, null, live.liveVersion);
    expect(stopped.liveSetId).toBeNull();
  });

  it('needs a name for every change, but not for reading', async () => {
    const anon = new SlalomClient({ baseUrl: s.url });
    expect((await refused(anon.createEvent({ name: 'Nobody' }))).message).toMatch(/Type your name/);
    expect(Array.isArray(await anon.events())).toBe(true);
  });
});

describe('several people at once: a lock per cell', () => {
  it('lets two people change different cells of the same run without waiting or conflicting', async () => {
    const { d } = await race();
    const ben = d.runs.find((r) => r.bib === '12')!;
    const [a, b] = await Promise.all([
      ann.changeRun(ben.id, { field: 'sched', value: '10:13:30', version: ben.versions.sched }),
      bob.changeRun(ben.id, { field: 'status', value: 'DNS', version: ben.versions.status }),
    ]);
    expect(a.sched).toBe('10:13:30');
    expect(b.status).toBe('DNS');
    const now = (await ann.event(d.event.id)).runs.find((r) => r.id === ben.id)!;
    expect(now).toMatchObject({ sched: '10:13:30', status: 'DNS' });
  });

  it('lets seven people change seven different cells of one run at the same moment', async () => {
    const { d } = await race();
    const r = d.runs.find((x) => x.bib === '13')!;
    const cls = d.classes.find((c) => c.name === 'K1M')!.id;
    const people = ['Ann', 'Bob', 'Cat', 'Dev', 'Eli', 'Fay', 'Gus'].map((actor) => new SlalomClient({ baseUrl: s.url, actor }));
    const changes = [
      { field: 'bib', value: '33', version: r.versions.bib },
      { field: 'class', value: cls, version: r.versions.class },
      { field: 'sched', value: '10:30:00', version: r.versions.sched },
      { field: 'label', value: 'Rerun', version: r.versions.label },
      { field: 'status', value: 'DNF', version: r.versions.status },
      { field: 'note', value: 'Swim at gate 9', version: r.versions.note },
      { field: 'club', value: 'Kawau Canoe Club', version: r.versions.club },
    ];
    await Promise.all(changes.map((c, i) => people[i]!.changeRun(r.id, c)));
    const now = (await ann.event(d.event.id)).runs.find((x) => x.id === r.id)!;
    expect(now).toMatchObject({ bib: '33', classId: cls, sched: '10:30:00', label: 'Rerun', status: 'DNF', note: 'Swim at gate 9', club: 'Kawau Canoe Club' });
  });

  it('refuses a change to a cell someone changed since you saw it, and shows what it is now', async () => {
    const { d } = await race();
    const aroha = d.runs.find((r) => r.bib === '11')!;
    await bob.changeRun(aroha.id, { field: 'bib', value: '15', version: aroha.versions.bib });
    const e = await refused(ann.changeRun(aroha.id, { field: 'bib', value: '16', version: aroha.versions.bib }));
    expect(e.status).toBe(409);
    expect(e.body).toMatchObject({
      message: expect.stringMatching(/^Bob set Aroha Ngata's bib to 15 a moment ago/),
      current: { value: '15', version: aroha.versions.bib + 1, by: 'Bob' },
    });
    // Making the same change someone already made is fine.
    const same = await ann.changeRun(aroha.id, { field: 'bib', value: '15', version: aroha.versions.bib });
    expect(same.bib).toBe('15');
  });

  it('changes a name on every run of that person', async () => {
    const { d } = await race();
    const ben = d.runs.find((r) => r.bib === '12')!;
    await ann.changeRun(ben.id, { field: 'name', value: 'Benjamin Carter', version: ben.versions.name });
    expect((await ann.event(d.event.id)).runs.filter((r) => r.name === 'Benjamin Carter').map((r) => r.bib)).toEqual(['12', '21']);
  });

  it('checks values', async () => {
    const { d } = await race();
    const r = d.runs[0]!;
    expect((await refused(ann.changeRun(r.id, { field: 'sched', value: 'soon', version: r.versions.sched }))).status).toBe(400);
    expect((await refused(ann.changeRun(r.id, { field: 'status', value: 'GONE', version: r.versions.status }))).status).toBe(400);
    expect((await refused(ann.changeRun(r.id, { field: 'class', value: randomUUID(), version: r.versions.class }))).status).toBe(400);
  });

  it('moves a run in the start order', async () => {
    const { d, setId } = await race();
    const dan = d.runs.find((r) => r.bib === '14')!;
    await ann.moveRun(dan.id, 2, dan.versions.order);
    const order = (await ann.event(d.event.id)).runs.filter((r) => r.setId === setId).map((r) => r.bib);
    expect(order).toEqual(['11', '12', '14', '13', '21']);
  });

  it('renumbers bibs from a run on, refusing if someone changed one of them since', async () => {
    const { d, setId } = await race();
    const from = d.runs.find((r) => r.bib === '13')!;
    const seen = d.historySeq;
    const dan = d.runs.find((r) => r.bib === '14')!;
    await bob.changeRun(dan.id, { field: 'bib', value: '40', version: dan.versions.bib });
    const e = await refused(ann.renumber(setId, { fromRunId: from.id, first: 30, seen }));
    expect(e.status).toBe(409);
    expect(e.body).toMatchObject({ by: ['Bob'] });
    const now = await ann.event(d.event.id);
    const ok = await ann.renumber(setId, { fromRunId: from.id, first: 30, seen: now.historySeq });
    expect(ok.changed).toBe(3);
    expect((await ann.event(d.event.id)).runs.filter((r) => r.setId === setId).map((r) => r.bib)).toEqual(['11', '12', '30', '31', '32']);
  });

  it('gives start times from a first start and an interval, and delays from a run on', async () => {
    const { d, setId } = await race();
    const first = d.runs[0]!;
    await ann.startTimes(setId, { fromRunId: first.id, first: '11:00', interval: '1:00', seen: d.historySeq });
    let now = await ann.event(d.event.id);
    expect(now.runs.map((r) => r.sched)).toEqual(['11:00:00', '11:01:00', '11:02:00', '11:03:00', '11:04:00']);
    await ann.delay(setId, { fromRunId: now.runs[2]!.id, by: '2:30', seen: now.historySeq });
    now = await ann.event(d.event.id);
    expect(now.runs.map((r) => r.sched)).toEqual(['11:00:00', '11:01:00', '11:04:30', '11:05:30', '11:06:30']);
  });

  it('removes a run unless someone changed it since', async () => {
    const { d } = await race();
    const r = d.runs[0]!;
    await bob.changeRun(r.id, { field: 'label', value: 'Rerun', version: r.versions.label });
    expect((await refused(ann.removeRun(r.id, d.historySeq))).status).toBe(409);
    await ann.removeRun(r.id, (await ann.event(d.event.id)).historySeq);
    expect((await ann.event(d.event.id)).runs.some((x) => x.id === r.id)).toBe(false);
  });

  it('keeps every change in an append-only history', async () => {
    const { d } = await race();
    const r = d.runs[0]!;
    await ann.changeRun(r.id, { field: 'note', value: 'Borrowed boat', version: r.versions.note });
    const { rows } = await s.sql(`select cell, old, new, version, actor from slalom.cell_history where cell = $1`, [`run:${r.id}:note`]);
    expect(rows).toEqual([{ cell: `run:${r.id}:note`, old: '', new: 'Borrowed boat', version: 2, actor: 'Ann' }]);
    await expect(s.sql(`update slalom.cell_history set actor = 'x' where cell = $1`, [`run:${r.id}:note`])).rejects.toThrow(/append-only/);
  });
});

describe('classes', () => {
  it('won\'t remove a class with runs in it, or add one twice', async () => {
    const { d } = await race();
    const k1w = d.classes.find((c) => c.name === 'K1W')!;
    expect((await refused(ann.removeClass(k1w.id, k1w.version))).message).toMatch(/2 runs are in K1W/);
    expect((await refused(ann.addClass(d.event.id, { name: 'k1w' }))).status).toBe(409);
    const c = await ann.addClass(d.event.id, { name: 'J16 K1M' });
    await ann.removeClass(c.id, c.version);
  });
});
