import { describe, expect, it } from 'vitest';
import {
  compareTimes, difference, formatSeconds, formatTimeOfDay, parseTimeOfDay, TimeFormatError, tryParseTimeOfDay,
} from './index.js';

describe('parseTimeOfDay', () => {
  it('keeps the text and decimals exactly as given', () => {
    const t = parseTimeOfDay('17:05:07.6410');
    expect(t).toEqual({ text: '17:05:07.6410', micros: 61_507_641_000n, decimals: 4 });
  });
  it('accepts no decimals and single-digit hours', () => {
    expect(parseTimeOfDay('9:00:00').micros).toBe(32_400_000_000n);
    expect(parseTimeOfDay('09:00:00').decimals).toBe(0);
  });
  it('is exact at 6 decimals', () => {
    expect(parseTimeOfDay('23:59:59.999999').micros).toBe(86_399_999_999n);
  });
  it.each(['24:00:00', '12:60:00', '12:00:60', '12:00', '12:00:00.1234567', ' 12:00:00', '12:00:00,5', ''])(
    'rejects %j', (bad) => {
      expect(() => parseTimeOfDay(bad)).toThrow(TimeFormatError);
      expect(tryParseTimeOfDay(bad)).toBeNull();
    },
  );
});

describe('formatTimeOfDay', () => {
  it('round-trips', () => {
    for (const s of ['00:00:00', '17:05:07.6410', '23:59:59.999999', '08:30:00.5']) {
      const t = parseTimeOfDay(s);
      expect(formatTimeOfDay(t.micros, t.decimals)).toBe(s);
    }
  });
  it('can add trailing zeros but never drops digits', () => {
    expect(formatTimeOfDay(parseTimeOfDay('10:00:00.5').micros, 3)).toBe('10:00:00.500');
    expect(() => formatTimeOfDay(parseTimeOfDay('10:00:00.55').micros, 1)).toThrow(RangeError);
  });
});

describe('difference and formatSeconds', () => {
  it('gives exact elapsed seconds with the larger precision', () => {
    const d = difference(parseTimeOfDay('17:05:07.641'), parseTimeOfDay('17:06:43.0731'));
    expect(d).toEqual({ micros: 95_432_100n, decimals: 4 });
    expect(formatSeconds(d)).toBe('95.4321');
  });
  it('does not wrap past midnight', () => {
    const d = difference(parseTimeOfDay('17:00:01.000'), parseTimeOfDay('17:00:00.750'));
    expect(formatSeconds(d)).toBe('-0.250');
  });
  it('handles whole seconds', () => {
    expect(formatSeconds(difference(parseTimeOfDay('10:00:00'), parseTimeOfDay('10:01:35')))).toBe('95');
  });
});

it('compareTimes orders by time', () => {
  const ts = ['10:00:01', '09:59:59.9999', '10:00:00.5'].map(parseTimeOfDay).sort(compareTimes);
  expect(ts.map((t) => t.text)).toEqual(['09:59:59.9999', '10:00:00.5', '10:00:01']);
});
