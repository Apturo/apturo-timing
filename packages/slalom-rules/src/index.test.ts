import { describe, expect, it } from 'vitest';
import { compareSeconds, gatePenalty, outstanding, pen, ranks, total } from './index.js';

describe('a gate\'s penalty: the majority decides', () => {
  it('counts what most judges gave', () => {
    expect(gatePenalty([50, 50, 2])).toMatchObject({ value: 50, split: true, tie: false, votes: { 0: 0, 2: 1, 50: 2 } });
    expect(gatePenalty([2])).toMatchObject({ value: 2, split: false });
  });
  it('gives the lower value on a tie, and flags it', () => {
    expect(gatePenalty([50, 2])).toMatchObject({ value: 2, tie: true, split: true });
    expect(gatePenalty([0, 2, 2, 0])).toMatchObject({ value: 0, tie: true });
  });
  it('is blank until someone marks it, and a ruling overrides the marks', () => {
    expect(gatePenalty([])).toMatchObject({ value: null, split: false });
    expect(gatePenalty([2, 2, 0], 0)).toMatchObject({ value: 0, ruled: true, split: true });
  });
});

describe('Pen, Total and ranks', () => {
  it('adds penalties to the elapsed time exactly', () => {
    expect(pen([gatePenalty([2]), gatePenalty([]), gatePenalty([50, 50])])).toBe(52);
    expect(total('95.31', 52)).toBe('147.31');
    expect(total('95.3100', 2)).toBe('97.3100');
    expect(total('8', 0)).toBe('8');
    expect(compareSeconds('97.3', '97.30')).toBe(0);
  });
  it('ranks within each class; ties share a rank; DNS, DNF and DSQ have none', () => {
    const r = ranks([
      { id: 'a', cls: 'K1W', total: '100.10', status: '' },
      { id: 'b', cls: 'K1W', total: '99.5', status: '' },
      { id: 'c', cls: 'K1W', total: '100.1', status: '' },
      { id: 'd', cls: 'K1W', total: '120', status: '' },
      { id: 'e', cls: 'K1M', total: '130', status: '' },
      { id: 'f', cls: 'K1M', total: '90', status: 'DSQ' },
      { id: 'g', cls: 'K1M', total: null, status: '' },
    ]);
    expect(Object.fromEntries(r)).toEqual({ b: 1, a: 2, c: 2, d: 4, e: 1 });
  });
});

describe('outstanding gates', () => {
  const sections = [{ number: 1, first: 1, last: 4 }, { number: 2, first: 5, last: 8 }, { number: 3, first: 9, last: 12 }];
  it('nothing is outstanding while the boat is still in the section', () => {
    expect(outstanding(12, sections, () => false, false)).toEqual({ gates: [], sections: [] });
  });
  it('a section is passed once a later section has marked the boat', () => {
    const marked = new Set([1, 2, 3, 4, 9]);
    expect(outstanding(12, sections, (g) => marked.has(g), false)).toEqual({ gates: [5, 6, 7, 8], sections: [2] });
  });
  it('every unmarked gate is outstanding once the boat has finished; no sections means one', () => {
    const marked = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(outstanding(12, sections, (g) => marked.has(g), true)).toEqual({ gates: [11, 12], sections: [3] });
    expect(outstanding(3, [], (g) => g !== 2, true)).toEqual({ gates: [2], sections: [1] });
  });
});
