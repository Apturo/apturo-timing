import { expect, it } from 'vitest';
import { coverage, gateList } from './judging.js';

it('says who is judging each section, and which gates nobody is', () => {
  const s = [{ number: 1, first: 1, last: 3 }, { number: 2, first: 4, last: 6 }];
  const kim = { name: 'Kim', gates: [1, 2, 3], here: true }, lee = { name: 'Lee', gates: [4, 5, 6], here: false }, sam = { name: 'Sam', gates: [3, 4], here: true };
  expect(coverage(6, s, [kim, lee, sam]).map((c) => [c.number, c.judges.map((j) => j.name), c.open])).toEqual([[1, ['Kim', 'Sam'], []], [2, ['Lee', 'Sam'], [5, 6]]]);
  expect(coverage(6, [], [sam]).map((c) => [c.number, c.open])).toEqual([[null, [1, 2, 5, 6]]]);
  expect(coverage(0, [], [])).toEqual([]);
  expect([[4], [5, 4], [1, 2, 3, 7, 9, 10, 11, 12]].map(gateList)).toEqual(['4', '4 and 5', '1 to 3, 7 and 9 to 12']);
});
