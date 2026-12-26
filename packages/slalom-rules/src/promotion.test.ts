import { describe, expect, it } from 'vitest';
import { goThrough, promotionFrom, promotionList } from './promotion.js';
import type { EventForResults } from './results.js';

/** An event from "90", "90+2", "DNF", "wait" or '' for each paddler in each run; run ids are `run:paddler`. */
const event = (raceType: string, names: string[], people: Record<string, [cls: string, ...runs: string[]]>): EventForResults => {
  const runs = Object.entries(people).flatMap(([p, [classId, ...xs]]) => xs.flatMap((x, i) => (x ? [{ x, p, classId, setId: names[i]!, id: `${names[i]}:${p}` }] : [])));
  return {
    event: { raceType }, points: [{ id: 's', role: 'start' }], sets: names.map((n) => ({ id: n, name: n })), classes: [{ id: 'K1W' }, { id: 'K1M' }],
    runs: runs.map((r) => ({ id: r.id, setId: r.setId, paddlerId: r.p, classId: r.classId, status: (/^D/.test(r.x) ? r.x : '') as '' })),
    times: [], elapsed: [],
    results: runs.map((r) => ({ runId: r.id, pen: 0, total: /^\d/.test(r.x) ? r.x : null, outstanding: [] })),
  };
};
const who = (l: readonly { runId: string }[]) => l.map((r) => r.runId.split(':')[1]);
const heats = event('heats-final', ['Heats', 'Final'], {
  Ann: ['K1W', '96.1'], Bea: ['K1W', '101.2'], Cat: ['K1W', '101.2'], Dot: ['K1W', '110'], Eve: ['K1W', 'DNF'],
  Al: ['K1M', '88'], Bo: ['K1M', '89'], Cy: ['K1M', 'wait'],
});

describe('who goes through', () => {
  const [w, m] = promotionFrom(heats, 'Final')!.classes;
  it('ranks the round before, leaving out anyone with no result', () => {
    expect([w!.ranked, m!.ranked].map(who)).toEqual([['Ann', 'Bea', 'Cat', 'Dot'], ['Al', 'Bo']]);
    expect([w!.toCome, m!.toCome]).toEqual([0, 1]);
  });
  it('takes the first so many, and everyone level on the last place', () => {
    expect(who(goThrough(w!.ranked, 1))).toEqual(['Ann']);
    expect(who(goThrough(w!.ranked, 2))).toEqual(['Ann', 'Bea', 'Cat']);
    expect(who(goThrough(w!.ranked, 3))).toEqual(['Ann', 'Bea', 'Cat']);
    expect(who(goThrough(w!.ranked, 0))).toEqual([]);
    expect(who(goThrough(w!.ranked, 40))).toEqual(['Ann', 'Bea', 'Cat', 'Dot']);
  });
  it('moves the next one up when someone is taken out', () => {
    expect(who(goThrough(w!.ranked, 3, new Set(['Heats:Ann'])))).toEqual(['Bea', 'Cat', 'Dot']);
  });
  it('uses the best of two heat runs, with the other run splitting level ones', () => {
    const d = event('two-heats-final', ['Heats run 1', 'Heats run 2', 'Final'], { Al: ['K1M', '90', '99'], Bo: ['K1M', '95', '90'], Cy: ['K1M', '91', 'DNF'] });
    const { classes } = promotionFrom(d, 'Final')!;
    expect(who(goThrough(classes[0]!.ranked, 1))).toEqual(['Bo']);
  });
  it('takes a final from the semi-final only, not from those who missed it', () => {
    const d = event('heats-semi-final', ['Heats', 'Semi-final', 'Final'], { Al: ['K1M', '88', '95'], Bo: ['K1M', '89', 'DNF'], Cy: ['K1M', '90', '92'], Di: ['K1M', '91', ''] });
    expect(who(promotionFrom(d, 'Final')!.classes[0]!.ranked)).toEqual(['Cy', 'Al']);
    expect(promotionFrom(d, 'Final')!.from).toBe('Semi-final');
    expect(who(promotionFrom(d, 'Semi-final')!.classes[0]!.ranked)).toEqual(['Al', 'Bo', 'Cy', 'Di']);
  });
  it('isn\'t for heats, or a race without rounds', () => {
    expect(promotionFrom(heats, 'Heats')).toBeNull();
    expect(promotionFrom(event('best', ['Run 1', 'Run 2'], {}), 'Run 2')).toBeNull();
  });
});

describe('the start list', () => {
  const { classes } = promotionFrom(heats, 'Final')!;
  const pick = [{ classId: 'K1W', count: 2, out: [] }, { classId: 'K1M', count: 2, out: [] }];
  const list = (o: object) => promotionList(classes, { classes: pick, first: '14:00', every: 2, gap: 5, order: 'slowest', ...o }).map((x) => `${x.sched} ${who([x])}`);
  it('goes slowest first, class by class, with a gap between classes', () => {
    expect(list({})).toEqual(['14:00:00 Cat', '14:02:00 Bea', '14:04:00 Ann', '14:09:00 Bo', '14:11:00 Al']);
  });
  it('can go fastest first, in half minutes, past midnight, or without times', () => {
    expect(list({ order: 'fastest', first: '23:59', every: 0.5, gap: 0 })).toEqual(['23:59:00 Ann', '23:59:30 Bea', '00:00:00 Cat', '00:00:30 Al', '00:01:00 Bo']);
    expect(list({ first: '' })[0]).toBe(' Cat');
  });
});
