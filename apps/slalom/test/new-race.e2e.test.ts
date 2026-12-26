import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { type RaceAnswers, SlalomClient, SlalomError, RaceTypeId } from '@apturo-timing/slalom-client';
import { RACE_TYPES } from '@apturo-timing/slalom-rules';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';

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

const answers = (over: Partial<RaceAnswers> = {}): RaceAnswers => ({
  name: 'Autumn Slalom', date: '2027-04-11', venue: 'Mangahao', timing: { kind: 'later' }, raceType: null, classes: null, entries: 'online', closeDay: null, hideNames: false, ...over,
});
const status = async (p: Promise<unknown>) => { const e = await p.then(() => null, (x: unknown) => x); expect(e).toBeInstanceOf(SlalomError); return (e as SlalomError).status; };

describe('an unfinished New race', () => {
  it('is kept for whoever is making it, and nobody else', async () => {
    const d = await ann.addRaceDraft({ step: 2, answers: answers({ name: '' }) });
    await ann.saveRaceDraft(d.id, { step: 3, answers: answers({ classes: ['K1M'] }) });
    expect(await ann.raceDrafts()).toMatchObject([{ id: d.id, step: 3, answers: { name: 'Autumn Slalom', classes: ['K1M'] } }]);
    expect(await bob.raceDrafts()).toEqual([]);
    expect(await status(bob.saveRaceDraft(d.id, { step: 1, answers: answers() }))).toBe(404);
    await bob.removeRaceDraft(d.id);
    expect(await ann.raceDrafts()).toHaveLength(1);
    // It isn't a race: not in anyone's list, nor Bob's to create from.
    expect((await ann.events()).map((e) => e.name)).not.toContain('Autumn Slalom');
    expect(await status(bob.createEvent({ name: 'Mine now', draftId: d.id }))).toBe(409);
    await ann.removeRaceDraft(d.id);
    expect(await ann.raceDrafts()).toEqual([]);
  });

  it('becomes one race, however many times Create is pressed', async () => {
    const d = await ann.addRaceDraft({ step: 5, answers: answers() });
    const make = () => ann.createEvent({ name: 'Pressed twice', draftId: d.id });
    const r = await Promise.allSettled([make(), make()]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await ann.events()).filter((e) => e.name === 'Pressed twice')).toHaveLength(1);
    expect(await ann.raceDrafts()).toEqual([]);
  });

  it('is still there if creating the race fails', async () => {
    const d = await ann.addRaceDraft({ step: 5, answers: answers() });
    expect(await status(ann.createEvent({ name: 'No such setup', draftId: d.id, copyFrom: '00000000-0000-4000-8000-000000000000' }))).toBe(404);
    expect(await ann.raceDrafts()).toMatchObject([{ id: d.id }]);
    await ann.removeRaceDraft(d.id);
  });
});

describe('making a race in one go', () => {
  it('has its classes, runs, gates and entries, and isn\'t published', async () => {
    const d = await ann.createEvent({
      name: 'All at once', date: '2027-04-11', timeZone: 'Pacific/Auckland', venue: 'Mangahao', classes: ['K1W', 'K1M U14'], runs: 2, gates: 18, entriesCloseDay: '2027-03-28', hideNames: true,
    });
    expect(d.classes.map((c) => [c.name, c.rule?.category, c.rule?.maxAge])).toEqual([['K1W', 'women', null], ['K1M U14', 'men', 14]]);
    expect(d.sets.map((x) => [x.name, x.gates.length, x.sections.length])).toEqual([['Run 1', 18, 0], ['Run 2', 18, 0]]);
    // The end of that day in Auckland (daylight saving, UTC+13).
    expect(d.page).toMatchObject({ venue: 'Mangahao', entriesCloseAt: '2027-03-28T10:59:59.000Z', hideNames: true, publishedAt: null, slug: null });
  });

  it('copies a race, then changes only what was asked', async () => {
    const from = await ann.createEvent({ name: 'Copied', classes: ['K1W', 'K1M'] });
    await ann.addClass(from.event.id, { name: 'K1 Novice', rule: null });
    await ann.addPoint(from.event.id, { name: 'Start', role: 'start' });
    await ann.addSet(from.event.id, { name: 'Heats', course: { gates: 6, sections: [{ first: 1, last: 3 }, { first: 4, last: 6 }] } });
    await ann.addSet(from.event.id, { name: 'Final', course: { gates: 4, sections: [] } });
    const copy = (over: object) => ann.createEvent({ name: 'Copy', copyFrom: from.event.id, ...over });
    const shape = (d: Awaited<ReturnType<typeof copy>>) => d.sets.map((x) => [x.name, x.gates.length, x.sections.map((y) => `${y.first}-${y.last}`).join()]);

    const same = await copy({});
    expect([same.points.length, same.classes.map((c) => c.name), shape(same)]).toEqual([1, ['K1W', 'K1M', 'K1 Novice'], [['Heats', 6, '1-3,4-6'], ['Final', 4, '']]]);
    // A run and a class fewer, another class, and the courses left alone.
    const less = await copy({ runs: 1, classes: ['K1M', 'K1 Novice', 'C1M'] });
    expect([less.classes.map((c) => c.name), shape(less)]).toEqual([['K1M', 'K1 Novice', 'C1M'], [['Heats', 6, '1-3,4-6']]]);
    // More runs follow the last one's course; another number of gates keeps the sections that fit.
    expect(shape(await copy({ runs: 4 }))).toEqual([['Heats', 6, '1-3,4-6'], ['Final', 4, ''], ['Run 3', 4, ''], ['Run 4', 4, '']]);
    expect(shape(await copy({ gates: 5 }))).toEqual([['Heats', 5, '1-3,4-5'], ['Final', 5, '']]);
    // As New race makes it: the same runs, with the gates to come once the course is set.
    expect(shape(await copy({ runs: 2, gates: 0 }))).toEqual([['Heats', 0, ''], ['Final', 0, '']]);
    expect(shape(await ann.event(from.event.id))).toEqual([['Heats', 6, '1-3,4-6'], ['Final', 4, '']]);
  });
});

describe('race types', () => {
  it('are the same list in the rules and the API', () => {
    expect(RACE_TYPES.map((t) => t.id)).toEqual(RaceTypeId.options);
  });

  it('make a race\'s runs, over any copied', async () => {
    for (const t of RACE_TYPES) {
      const d = await ann.createEvent({ name: t.name, raceType: t.id as RaceTypeId });
      expect([d.event.raceType, d.sets.map((x) => x.name)]).toEqual([t.id, t.runs.map((r) => r.name)]);
    }
    const from = await ann.createEvent({ name: 'Champs', raceType: 'heats-semi-final', classes: ['K1W'] });
    const copy = await ann.createEvent({ name: 'Champs again', copyFrom: from.event.id });
    expect([copy.event.raceType, copy.sets.map((x) => x.name)]).toEqual(['heats-semi-final', ['Heats', 'Semi-final', 'Final']]);
    const other = await ann.createEvent({ name: 'Club day', copyFrom: from.event.id, raceType: 'combined' });
    expect([other.event.raceType, other.sets.map((x) => x.name), other.classes.length]).toEqual(['combined', ['Run 1', 'Run 2'], 1]);
    expect(await status(ann.createEvent({ name: 'Both', raceType: 'best', runs: 3 }))).toBe(400);
  });

  it('fill a waiting run with another\'s paddlers, once', async () => {
    const d = await ann.createEvent({ name: 'Two runs', raceType: 'best' }), [one, two] = d.sets;
    await ann.addRuns(one!.id, { text: 'Bib\tName\tClass\n5\tAnn\tK1W\n6\tBob\tK1M' });
    expect((await ann.copyRuns(two!.id, { setId: one!.id, order: 'reverse' })).map((r) => r.bib)).toEqual(['6', '5']);
    expect(await status(ann.copyRuns(two!.id, { setId: one!.id }))).toBe(409);
  });

  it('is on the event page, and can be changed there without touching the runs', async () => {
    const d = await ann.createEvent({ name: 'Page', raceType: 'best' }), p = d.page!;
    const page = { name: p.name, date: null, timeZone: null };
    expect((await ann.setEventPage(d.event.id, { ...page, venue: 'Hutt', version: p.version })).raceType).toBe('best');
    const v = (await ann.event(d.event.id)).page!.version;
    expect((await ann.setEventPage(d.event.id, { ...page, raceType: 'combined', version: v })).raceType).toBe('combined');
    expect((await ann.event(d.event.id)).sets.length).toBe(2);
    expect((await ann.preview(d.event.id)).raceType).toBe('combined');
  });
});
