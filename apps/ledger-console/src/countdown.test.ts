import { describe, expect, it } from 'vitest';
import { dueState, schedMs, todMs, untilMs } from './countdown.js';

describe('start countdown', () => {
  it('reads scheduled starts', () => {
    expect(schedMs('10:04:00')).toBe(36_240_000);
    expect(schedMs('10:04')).toBe(36_240_000);
    expect(schedMs('')).toBeNull();
  });
  it('counts across midnight', () => {
    expect(untilMs(schedMs('00:00:05')!, schedMs('23:59:58')!)).toBe(7000);
    expect(untilMs(schedMs('23:59:58')!, schedMs('00:00:05')!)).toBe(-7000);
  });
  it('shows the dot from 30 s before until a minute late, and counts the last 5 s', () => {
    expect(dueState(31_000)).toMatchObject({ dot: false, counting: false });
    expect(dueState(30_000)).toMatchObject({ dot: true, counting: false });
    expect(dueState(4_200)).toMatchObject({ dot: true, counting: true, left: 5 });
    expect(dueState(0)).toMatchObject({ dot: true, counting: true, left: 0 });
    expect(dueState(-59_000)).toMatchObject({ dot: true, counting: false });
    expect(dueState(-60_000).dot).toBe(false);
  });
  it("uses the race's time zone", () => {
    const d = new Date('2026-12-22T21:30:00.250Z');
    expect(todMs('Pacific/Auckland', d)).toBe(((10 * 60 + 30) * 60) * 1000 + 250); // NZDT, +13
    expect(todMs('UTC', d)).toBe(((21 * 60 + 30) * 60) * 1000 + 250);
  });
});
