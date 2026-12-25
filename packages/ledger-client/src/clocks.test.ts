import { describe, expect, it } from 'vitest';
import { checkClocks, clockSecs, clockWords } from './clocks.js';

const up = (name: string, clockOffsetMs: number | null, online = true) => ({ id: name, name, online, clockOffsetMs });

describe('checkClocks', () => {
  it('has nothing to compare with one uploader, however wrong its clock is', () => {
    expect(checkClocks([up('Shed', 3_600_000)])).toMatchObject({ agree: null, apart: null });
    expect(checkClocks([])).toMatchObject({ agree: null, apart: null });
  });

  it('agrees up to 0.05 s apart, even when both are wrong by the same amount', () => {
    expect(checkClocks([up('Start', 5000), up('Finish', 5050)]).agree).toBe(true);
    expect(checkClocks([up('Start', 0), up('Finish', 51)]).agree).toBe(false);
  });

  it('says which is ahead, whatever their order', () => {
    for (const list of [[up('Start', -20), up('Finish', 300)], [up('Finish', 300), up('Start', -20)]]) {
      const c = checkClocks(list);
      expect(c.agree).toBe(false);
      expect([c.apart!.ahead.name, c.apart!.behind.name, c.apart!.ms]).toEqual(['Finish', 'Start', 320]);
    }
  });

  it('compares the two furthest apart, though each is close to a third', () => {
    const c = checkClocks([up('Middle', 0), up('Fast', 40), up('Slow', -40)]);
    expect(c.agree).toBe(false);
    expect(c.apart!.ms).toBe(80);
  });

  it('never says a clock agrees when it is offline or not reporting', () => {
    const c = checkClocks([up('Start', 0), up('Finish', 0, false), up('Split', null)]);
    expect(c.agree).toBeNull();
    expect(c.offline.map((u) => u.name)).toEqual(['Finish']);
    expect(c.silent.map((u) => u.name)).toEqual(['Split']);
  });
});

it('puts differences in words', () => {
  expect([4, 320, 12_300, 300_000].map(clockSecs)).toEqual(['0.01 s', '0.32 s', '12.3 s', '5 min']);
  expect([3, -320, 2300].map(clockWords)).toEqual(['within 0.01 s of real time', '0.32 s behind real time', '2.30 s ahead of real time']);
});
