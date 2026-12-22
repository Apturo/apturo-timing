import { describe, expect, it } from 'vitest';
import { bibSequence, copyCompetitors, fillBibs, nextBib, parseBibList, parseFirstBib, renumber } from './bibs.js';
import { parseEntryList, parseStartList } from './start-list.js';
import type { Row } from './state.js';

const row = (id: string, bib: string, more: Partial<Row> = {}): Row => ({ id, bib, name: '', sched: '', label: '', status: '', locked: false, copied: false, ...more });
const sec = (s: number) => ({ micros: BigInt(Math.round(s * 1e6)), decimals: 2 });

describe('bibs typed in a dialog', () => {
  it('reads missing bibs as a list with ranges', () => {
    expect([...parseBibList('7, 12 20-22')!]).toEqual([7, 12, 20, 21, 22]);
    expect(parseBibList('')!.size).toBe(0);
    expect(parseBibList('7, x')).toBeNull();
    expect(parseBibList('9-3')).toBeNull();
  });

  it('reads a first bib', () => {
    expect(parseFirstBib(' 101 ')).toBe(101);
    expect(parseFirstBib('0')).toBeNull();
    expect(parseFirstBib('1a')).toBeNull();
  });

  it('counts up one at a time, skipping missing bibs', () => {
    expect(bibSequence(1, 5, new Set([3, 4]))).toEqual(['1', '2', '5', '6', '7']);
  });

  it('carries on after the highest number', () => {
    expect(nextBib([{ bib: '12' }, { bib: 'A7' }, { bib: '3' }])).toBe(13);
    expect(nextBib([])).toBe(1);
  });
});

describe('a start list pasted without bibs', () => {
  it('reads names alone, with or without a header', () => {
    expect(parseStartList('Jane Smith\nKim Lee 10:02')).toEqual([
      { bib: '', name: 'Jane Smith', sched: '', label: '' },
      { bib: '', name: 'Kim Lee', sched: '10:02:00', label: '' },
    ]);
    expect(parseStartList('Name\tClub\nJane Smith\tHutt\nKim Lee\tKawau').map((r) => r.name)).toEqual(['Jane Smith', 'Kim Lee']);
    expect(parseStartList('Name\nJane Smith').map((r) => r.name)).toEqual(['Jane Smith']);
    expect(parseStartList('\tJane Smith\t9:30').map((r) => [r.bib, r.name, r.sched])).toEqual([['', 'Jane Smith', '9:30:00']]);
  });

  it('numbers them from 1, skipping missing bibs and bibs already in the list', () => {
    const l = parseStartList('Jane\nKim\n5 Ana\nTom');
    expect(fillBibs(l, 1, new Set([2])).map((r) => r.bib)).toEqual(['1', '3', '5', '4']);
    expect(fillBibs(l, 1, new Set(), [{ bib: '1' }]).map((r) => r.bib)).toEqual(['2', '3', '5', '4']);
  });
});

describe('renumbering a set', () => {
  it('numbers from a row on, skipping missing bibs and locked rows, one bib per competitor', () => {
    const rows = [row('a', '1', { locked: true }), row('b', ''), row('c', '9'), row('d', ''), row('e', '9')];
    expect(renumber(rows, 0, 1, new Set([2]))).toEqual([
      { rowId: 'b', from: '', to: '3' },
      { rowId: 'c', from: '9', to: '4' },
      { rowId: 'd', from: '', to: '5' },
      { rowId: 'e', from: '9', to: '4' },
    ]);
    expect(renumber(rows, 3, 20)).toEqual([{ rowId: 'd', from: '', to: '20' }, { rowId: 'e', from: '9', to: '21' }]);
  });

  it('leaves out rows that already have the right bib', () => {
    expect(renumber([row('a', '1'), row('b', '2')], 0, 1)).toEqual([]);
  });
});

describe('copying competitors from another set', () => {
  const rows = [
    row('a', '1', { name: 'Ana', sched: '10:00:00' }),
    row('b', '2', { name: 'Ben' }),
    row('c', '3', { name: 'Cal', status: 'DNF' }),
    row('d', '1', { label: 'Rerun' }),
    row('e', '4', { name: 'Dee' }),
  ];
  const times: Record<string, number> = { a: 95, b: 90, c: 80, d: 88, e: 100 };
  const el = (id: string) => (id in times ? sec(times[id]!) : null);

  it('keeps start order, each bib once with its name, and no start times or labels', () => {
    expect(copyCompetitors(rows, el, 'start')).toEqual([
      { bib: '1', name: 'Ana', sched: '', label: '' },
      { bib: '2', name: 'Ben', sched: '', label: '' },
      { bib: '3', name: 'Cal', sched: '', label: '' },
      { bib: '4', name: 'Dee', sched: '', label: '' },
    ]);
  });

  it('orders by best elapsed time; no time counts as slowest', () => {
    expect(copyCompetitors(rows, el, 'fastestFirst').map((r) => r.bib)).toEqual(['1', '2', '4', '3']);
    expect(copyCompetitors(rows, el, 'fastestLast').map((r) => r.bib)).toEqual(['3', '4', '2', '1']);
  });

  it('ignores a finish before the start', () => {
    expect(copyCompetitors([row('a', '1'), row('b', '2')], (id) => (id === 'a' ? sec(-3) : sec(50)), 'fastestFirst').map((r) => r.bib)).toEqual(['2', '1']);
  });
});

describe('parseEntryList (the slalom app: class and club too)', () => {
  it('reads class and club from a header row, and the race sheet still ignores them', () => {
    const text = 'Bib\tName\tClub\tClass\tStart\n12\tBen Carter\tHutt\tK1M\t10:13\n21\tBen Carter\tHutt\tC1M\t10:22';
    expect(parseEntryList(text)).toEqual([
      { bib: '12', name: 'Ben Carter', sched: '10:13:00', label: '', cls: 'K1M', club: 'Hutt' },
      { bib: '21', name: 'Ben Carter', sched: '10:22:00', label: '', cls: 'C1M', club: 'Hutt' },
    ]);
    expect(parseStartList(text)[0]).toEqual({ bib: '12', name: 'Ben Carter', sched: '10:13:00', label: '' });
  });

  it('leaves class and club blank without a header', () => {
    expect(parseEntryList('7\tJane Smith\t9:30')).toEqual([{ bib: '7', name: 'Jane Smith', sched: '9:30:00', label: '', cls: '', club: '' }]);
  });
});
