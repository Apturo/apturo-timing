import { describe, expect, it } from 'vitest';
import { addSeconds } from './index.js';
import { raceResults, type ResultRun, type ResultView } from './results.js';

/** "95.31", "95.31+2", "DNF", "wait", "course", or '' for not in that run. */
const run = (setId: string, paddlerId: string, x: string, classId: string | null = 'K1M'): ResultRun[] => {
  if (!x) return [];
  const base = { id: `${setId}:${paddlerId}`, setId, paddlerId, classId, status: '' as const, elapsed: null, pen: 0, total: null, open: [], started: false };
  if (x === 'wait') return [base];
  if (x === 'course') return [{ ...base, started: true }];
  if (/^D/.test(x)) return [{ ...base, status: x as 'DNF' }];
  const [t, p] = x.split('+');
  return [{ ...base, started: true, elapsed: t!, pen: Number(p ?? 0), total: addSeconds(t!, p ?? '0') }];
};
const race = (raceType: string | null, names: string[], rows: Record<string, string[]>): ResultView[] => raceResults({
  raceType, sets: names.map((n) => ({ id: n, name: n })), classes: [{ id: 'K1M' }],
  runs: Object.entries(rows).flatMap(([p, xs]) => xs.flatMap((x, i) => run(names[i]!, p, x))),
});
/** Every row of a view as "rank paddler result". */
const rows = (v: ResultView) => v.classes.flatMap((c) => c.groups.flatMap((g) => [...(g.notIn ? [`-- not in ${g.notIn}`] : []), ...g.rows.map((r) => `${r.rank ?? '–'} ${r.runId.split(':')[1]} ${r.result ?? r.state}${r.tie ? ` ${r.tie}` : ''}`)]));

describe('adding seconds', () => {
  it('is exact, with the longer one\'s decimals', () => {
    expect(addSeconds('88.1', '0.2045')).toBe('88.3045');
    expect(addSeconds('500', '95.432')).toBe('595.432');
    expect(addSeconds('90.1', '88.25', -1)).toBe('1.85');
  });
});

describe('best of two', () => {
  const v = race('best', ['Run 1', 'Run 2'], {
    Ann: ['92.004', '99.561+6'], Bob: ['93.718+4', '92.004'], Cat: ['DNF', '95.233+4'], Dan: ['88.214', 'wait'], Eve: ['DNS', 'DNF'], Fay: ['wait', 'wait'], Gus: ['DNS', 'DNS'],
  });
  it('counts the best run, and splits level ones by the other', () => {
    expect(rows(v[0]!)).toEqual(['1 Dan 88.214', '2 Bob 92.004 split', '3 Ann 92.004 split', '4 Cat 99.233', '– Fay wait', '– Eve DNF', '– Gus DNS']);
    const [, bob] = v[0]!.classes[0]!.groups[0]!.rows;
    expect([bob!.cells.map((c) => c.counts), bob!.behind]).toEqual([[false, true], '3.790']);
    expect(v[0]!.classes[0]!.toCome).toBe(3);
  });
  it('shows each run by itself too', () => {
    expect(v.map((x) => x.name)).toEqual(['Result', 'Run 1', 'Run 2']);
    expect(rows(v[2]!)).toEqual(['1 Bob 92.004', '2 Cat 99.233', '3 Ann 105.561', '– Dan wait', '– Fay wait', '– Eve DNF', '– Gus DNS']);
  });
  it('shares a place when both runs are level', () => {
    expect(rows(race('best', ['Run 1', 'Run 2'], { Ann: ['90', '91'], Bob: ['91.0', '90.00'], Cat: ['95', '96'] })[0]!)).toEqual(['1 Ann 90 shared', '1 Bob 90.00 shared', '3 Cat 95']);
  });
});

describe('combined runs', () => {
  const v = race('combined', ['Run 1', 'Run 2'], { Ann: ['90.5', '91.25+2'], Bob: ['DNF', '95.432'], Cat: ['80', 'wait'], Dan: ['DNS', 'DNS'], Eve: ['DSQ', 'wait'], Fay: ['99.1', ''], Gus: ['85', 'course'] });
  it('counts a missed run as 500, once every run is run', () => {
    expect(rows(v[0]!)).toEqual(['1 Ann 183.75', '2 Bob 595.432', '3 Fay 599.1', '– Gus course', '– Cat wait', '– Eve wait', '– Dan DNS']);
    expect(v[0]!.classes[0]!.groups[0]!.rows[1]!.cells.map((c) => [c.state, c.missed, c.counts])).toEqual([['DNF', true, true], ['time', false, true]]);
  });
  it('waits for a run nobody of the class is in yet', () => {
    expect(rows(race('combined', ['Run 1', 'Run 2'], { Ann: ['90', ''], Bob: ['DNF', ''] })[0]!)).toEqual(['– Ann wait', '– Bob wait']);
  });
});

describe('heats and finals', () => {
  const names = ['Heats', 'Semi-final', 'Final'];
  const entries = { Ann: ['90', '89', '88+2'], Bob: ['91', '88', 'DNF'], Cat: ['89', '90', 'DNS'], Dan: ['92', '95', ''], Eve: ['93', 'DSQ', ''], Fay: ['99', '', ''], Gus: ['DNF', '', ''] };
  const expected = ['1 Ann 90', '2 Bob DNF', '3 Cat DNS', '-- not in Final', '4 Dan 95', '5 Eve DSQ', '-- not in Semi-final', '6 Fay 99', '– Gus DNF'];
  it('puts finalists first, even without a valid final', () => {
    expect(rows(race('heats-semi-final', names, entries)[0]!)).toEqual(expected);
  });
  it('still does when the runs are renamed', () => {
    const v = race('heats-semi-final', ['Saturday', 'Sunday morning', 'A final'], entries);
    expect(rows(v[0]!).filter((x) => !x.startsWith('--'))).toEqual(expected.filter((x) => !x.startsWith('--')));
  });
  it('ranks by the heats while nobody is in a final', () => {
    expect(rows(race('two-heats-final', ['Heats run 1', 'Heats run 2', 'Final'], { Ann: ['90', '99', ''], Bob: ['95', '89', ''] })[0]!)).toEqual(['1 Bob 89', '2 Ann 90']);
  });
  it('keeps a finalist still to go unplaced, and ahead of the rest', () => {
    expect(rows(race('heats-final', ['Heats', 'Final'], { Ann: ['90', 'wait'], Bob: ['91', '92'], Cat: ['94', 'DNF'], Dan: ['93', ''] })[0]!)).toEqual(['1 Bob 92', '– Ann wait', '3 Cat DNF', '-- not in Final', '4 Dan 93']);
  });
  it('splits a level final by the round before', () => {
    expect(rows(race('heats-final', ['Heats', 'Final'], { Ann: ['91', '90'], Bob: ['89', '90'] })[0]!)).toEqual(['1 Bob 90 split', '2 Ann 90 split']);
  });
});

describe('any race', () => {
  it('has only its runs when it has one, or its type isn\'t said', () => {
    expect(race('best', ['Run 1'], { Ann: ['90'] }).map((v) => v.name)).toEqual(['Run 1']);
    expect(race(null, ['Run 1', 'Run 2'], { Ann: ['90', '91'] }).map((v) => v.name)).toEqual(['Run 1', 'Run 2']);
    expect(race('best', ['Run 1', 'Run 2'], {})[0]!.classes).toEqual([]);
  });
  it('ranks a paddler in each of their classes, and counts a rerun once it has a result', () => {
    const runs = [...run('A', 'Ann', '90'), ...run('A', 'Ann', '100', 'C1M'), { ...run('A', 'Ann', 'wait')[0]!, id: 'rerun:Ann' }];
    const at = (extra: Partial<ResultRun>) => raceResults({ raceType: 'single', sets: [{ id: 'A', name: 'A' }], classes: [{ id: 'K1M' }, { id: 'C1M' }], runs: [...runs.slice(0, 2), { ...runs[2]!, ...extra }] })[0]!;
    expect(at({}).classes.map((c) => [c.classId, c.groups[0]!.rows.map((r) => r.result)])).toEqual([['K1M', ['90']], ['C1M', ['100']]]);
    expect(at({ total: '95', elapsed: '95' }).classes[0]!.groups[0]!.rows.map((r) => r.result)).toEqual(['95']);
  });
});
