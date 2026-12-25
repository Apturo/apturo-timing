import { describe, expect, it } from 'vitest';
import { fitSections, moveGate, sectionOf, sectionRanges, splitCourse } from './course.js';

const ranges = (gates: number, starts: readonly number[]) => sectionRanges(gates, starts).map((s) => `${s.first}-${s.last}`).join(' ');

describe('sections of a course', () => {
  it('starts with every gate in section 1 and one in each of the others', () => {
    expect(ranges(18, splitCourse(18, 6))).toBe('1-13 14-14 15-15 16-16 17-17 18-18');
    expect(ranges(18, splitCourse(18, 1))).toBe('1-18');
    expect(splitCourse(18, 0)).toEqual([]);
    // Never more sections than gates.
    expect(ranges(3, splitCourse(3, 6))).toBe('1-1 2-2 3-3');
    expect(splitCourse(0, 4)).toEqual([]);
  });

  it('moves a gate to the next section with the gates between them, and back', () => {
    const six = splitCourse(18, 6);
    const a = moveGate(18, six, 4, 1)!;
    expect(ranges(18, a)).toBe('1-3 4-14 15-15 16-16 17-17 18-18');
    expect(ranges(18, moveGate(18, a, 7, 2)!)).toBe('1-3 4-6 7-15 16-16 17-17 18-18');
    expect(ranges(18, moveGate(18, a, 5, 0)!)).toBe('1-5 6-14 15-15 16-16 17-17 18-18');
    expect(moveGate(18, a, 5, 1)).toEqual(a);
  });

  it('keeps a gate in every section it passes over', () => {
    expect(ranges(18, moveGate(18, splitCourse(18, 4), 10, 2)!)).toBe('1-8 9-9 10-17 18-18');
    expect(ranges(12, moveGate(12, [1, 3, 5, 7], 8, 0)!)).toBe('1-8 9-9 10-10 11-12');
  });

  it('refuses a move that would empty a section', () => {
    expect(moveGate(18, splitCourse(18, 3), 1, 1)).toBeNull();
    expect(moveGate(18, splitCourse(18, 3), 2, 2)).toBeNull();
    expect(moveGate(18, splitCourse(18, 3), 18, 1)).toBeNull();
    expect(moveGate(18, [], 3, 0)).toBeNull();
    expect(moveGate(18, splitCourse(18, 3), 5, 3)).toBeNull();
  });

  it('always leaves sections in order, none empty, covering every gate', () => {
    for (let gates = 1; gates <= 9; gates++) for (let count = 1; count <= gates; count++) {
      // Every split reachable in two moves from the first one.
      let seen = [splitCourse(gates, count)];
      for (let step = 0; step < 2; step++) {
        const next: number[][] = [];
        for (const s of seen) for (let g = 1; g <= gates; g++) for (let to = 0; to < count; to++) {
          const m = moveGate(gates, s, g, to);
          if (!m) continue;
          expect(sectionOf(m, g)).toBe(to);
          next.push(m);
        }
        seen = [...new Map(next.map((x) => [x.join(), x])).values()];
        for (const s of seen) {
          expect(s).toHaveLength(count);
          expect(s[0]).toBe(1);
          for (const r of sectionRanges(gates, s)) expect(r.last).toBeGreaterThanOrEqual(r.first);
        }
      }
    }
  });

  it('keeps the split when gates are added or taken off the end', () => {
    expect(ranges(20, fitSections(20, [1, 7, 12]))).toBe('1-6 7-11 12-20');
    expect(ranges(12, fitSections(12, [1, 7, 12]))).toBe('1-6 7-11 12-12');
    expect(ranges(10, fitSections(10, [1, 7, 12]))).toBe('1-6 7-9 10-10');
    expect(ranges(2, fitSections(2, [1, 7, 12]))).toBe('1-1 2-2');
    expect(fitSections(0, [1, 7])).toEqual([]);
  });
});
