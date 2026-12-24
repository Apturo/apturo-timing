import { describe, expect, it } from 'vitest';
import { lateStart, planStartList, schedSeconds, schedText, type StartEntry } from './startlist.js';

const e = (id: string, classId: string, who: string[], enteredAt: string): StartEntry => ({ id, classId, who, name: who.join(' & '), enteredAt });
const entries = [
  e('a', 'K1W', ['Aroha'], '2027-01-03'), e('b', 'K1W', ['Bea'], '2027-01-01'), e('c', 'K1M', ['Cam'], '2027-01-02'),
  e('d', 'C2X', ['Bea', 'Cam'], '2027-01-04'), e('x', 'Other', ['Xena'], '2027-01-01'),
];
const base = { classOrder: ['K1W', 'K1M', 'C2X'], order: 'entered' as const, seed: 1, firstBib: 1, firstStart: '10:00', interval: 60, classGap: 120, warnWithinMinutes: 0 };

describe('start list from entries', () => {
  it('goes class by class in order entered, numbering bibs and starting at an interval with a gap between classes', () => {
    const { starts } = planStartList(entries, base);
    expect(starts.map((s) => [s.entryId, s.bib, s.sched])).toEqual([
      ['b', '1', '10:00:00'], ['a', '2', '10:01:00'], ['c', '3', '10:04:00'], ['d', '4', '10:07:00'],
    ]);
  });

  it('draws each class the same way for the same seed, and differently for another', () => {
    const many = Array.from({ length: 12 }, (_, i) => e(`p${i}`, 'K1W', [`P${i}`], `2027-01-${String(i + 1).padStart(2, '0')}`));
    const one = planStartList(many, { ...base, order: 'draw', seed: 42 }).starts.map((s) => s.entryId);
    expect(planStartList(many, { ...base, order: 'draw', seed: 42 }).starts.map((s) => s.entryId)).toEqual(one);
    expect(planStartList(many, { ...base, order: 'draw', seed: 7 }).starts.map((s) => s.entryId)).not.toEqual(one);
    expect([...one].sort()).toEqual(many.map((m) => m.id).sort());
  });

  it('skips bibs, leaves start times out when there is no first start, and warns about starts too close together', () => {
    const { starts } = planStartList(entries, { ...base, firstBib: 10, skipBibs: new Set([11]), firstStart: '' });
    expect(starts.map((s) => [s.bib, s.sched])).toEqual([['10', ''], ['12', ''], ['13', ''], ['14', '']]);
    const { warnings } = planStartList(entries, { ...base, warnWithinMinutes: 10 });
    expect(warnings).toEqual([
      { who: 'Bea', text: 'Bea starts at 10:00 and again at 10:07: 7 min apart' },
      { who: 'Cam', text: 'Cam starts at 10:04 and again at 10:07: 3 min apart' },
    ]);
  });

  it('reads and writes start times', () => {
    expect(schedSeconds('9:05')).toBe(32_700);
    expect(schedSeconds('10:00:30')).toBe(36_030);
    expect(schedSeconds('10:61')).toBeNull();
    expect(schedText(86_400 + 60)).toBe('00:01:00');
  });

  it('puts a late entry after the last start of its class with the next bib, moving nobody', () => {
    const runs = [
      { classId: 'K1W', bib: '1', sched: '10:00:00', position: 1 }, { classId: 'K1W', bib: '2', sched: '10:01:00', position: 2 },
      { classId: 'K1M', bib: '3', sched: '10:04:00', position: 3 },
    ];
    expect(lateStart(runs, 'K1W', 60)).toEqual({ afterPosition: 2, bib: '4', sched: '10:02:00', clash: false });
    expect(lateStart(runs, 'K1W', 180)).toMatchObject({ sched: '10:04:00', clash: true });
    expect(lateStart(runs, 'C2X', 60)).toEqual({ afterPosition: 3, bib: '4', sched: '10:05:00', clash: false });
  });
});
