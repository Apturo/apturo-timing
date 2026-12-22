import { describe, expect, it } from 'vitest';
import { nextRow, type PlacementView } from './replay.js';
import type { Row } from './state.js';

const row = (id: string, extra: Partial<Row> = {}): Row =>
  ({ id, bib: id, name: '', sched: '', label: '', status: '', locked: false, copied: false, ...extra });

/** A view over plain maps: cells as `row|col` → start time on the running clock (or 0n). */
function view(rows: Row[], cells: Record<string, bigint>, lastStart = -1, cleared: string[] = []): PlacementView {
  return {
    rows,
    lastStart,
    has: (r, c) => `${r}|${c}` in cells,
    cleared: (r, c) => cleared.includes(`${r}|${c}`),
    startAt: (r) => cells[`${r}|start`],
    finished: (r) => `${r}|finish` in cells,
  };
}

const start = { id: 'start', role: 'start' as const };
const split = { id: 'split', role: 'split' as const };
const finish = { id: 'finish', role: 'finish' as const };

describe('nextRow (the placement rule both apps share)', () => {
  const rows = [row('a'), row('b'), row('c'), row('d')];

  it('puts a start on the first boat after the last start with no start yet', () => {
    expect(nextRow(view(rows, {}), start, 10n)).toBe(0);
    expect(nextRow(view(rows, { 'a|start': 1n, 'b|start': 2n }, 1), start, 10n)).toBe(2);
    // An earlier boat left without a start (a DNS) doesn't take the next start.
    expect(nextRow(view(rows, { 'a|start': 1n, 'c|start': 3n }, 2), start, 10n)).toBe(3);
  });

  it('skips boats that are locked, marked DNS/DNF, or whose cell was cleared', () => {
    const rs = [row('a', { locked: true }), row('b', { status: 'DNS' }), row('c'), row('d')];
    expect(nextRow(view(rs, {}, -1, ['c|start']), start, 10n)).toBe(3);
  });

  it('puts a finish on the earliest boat that started before it and has no finish', () => {
    const v = view(rows, { 'a|start': 100n, 'b|start': 200n, 'a|finish': 300n }, 1);
    expect(nextRow(v, finish, 400n)).toBe(1);
    // Never on a boat that started after the finish happened.
    expect(nextRow(v, finish, 150n)).toBe(-1);
    // For the marker (asOf) a boat that started at that very moment counts.
    expect(nextRow(v, finish, 200n, { asOf: true })).toBe(1);
    expect(nextRow(v, finish, 200n)).toBe(-1);
  });

  it('never puts a split on a boat that has finished', () => {
    const v = view(rows, { 'a|start': 100n, 'a|finish': 300n, 'b|start': 200n }, 1);
    expect(nextRow(v, split, 400n)).toBe(1);
  });

  it('follows a marker a person moved, if that boat can still take the time', () => {
    const v = view(rows, { 'a|start': 1n }, 0);
    expect(nextRow(v, start, 10n, { marker: 'c' })).toBe(2);
    // The marked boat already has a start: the usual rule applies.
    expect(nextRow(v, start, 10n, { marker: 'a' })).toBe(1);
  });
});
