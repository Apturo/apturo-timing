import { parseTimeOfDay } from '@apturo-timing/exact-time';
import { describe, expect, it } from 'vitest';
import { keyedTime, parseRunTime } from './keyed.js';

const placed = (t: string) => ({ time: parseTimeOfDay(t), at: parseTimeOfDay(t).micros });
const clock = (m: bigint) => m;

describe('keyed-in times', () => {
  it('reads run times', () => {
    expect(parseRunTime('135.33')).toEqual({ micros: 135_330_000n, decimals: 2 });
    expect(parseRunTime('2:15.33')).toEqual({ micros: 135_330_000n, decimals: 2 });
    expect(parseRunTime('1:02:15.3')).toEqual({ micros: 3_735_300_000n, decimals: 1 });
    expect(parseRunTime('soon')).toBeNull();
  });

  it('turns a run time into a finish from the start, at full precision', () => {
    expect(keyedTime('95.31', { isStart: false, start: placed('10:00:00.1234') }, clock)).toEqual({ time: '10:01:35.4334', at: 36_095_433_400n });
  });

  it('turns a run time into a start back from the finish', () => {
    expect(keyedTime('1:35', { isStart: true, finish: placed('10:01:35.50') }, clock)).toMatchObject({ time: '10:00:00.50' });
  });

  it('reads an hour-long run time as a run time when told it is one', () => {
    expect(keyedTime('1:02:15.3', { isStart: false, start: placed('10:00:00.0') }, clock, 'run')).toMatchObject({ time: '11:02:15.3' });
    expect(keyedTime('95.3', { isStart: false }, clock, 'time')).toEqual({ error: 'A time of day looks like 10:14:05.31.' });
  });

  it('takes a time of day as typed, and says what is wrong otherwise', () => {
    expect(keyedTime('9:59:58.2', { isStart: true }, clock)).toMatchObject({ time: '09:59:58.2' });
    expect(keyedTime("95.3", { isStart: false }, clock)).toEqual({ error: 'A run time needs a start time on this row.' });
    expect(keyedTime('09:59:00', { isStart: false, start: placed('10:00:00') }, clock)).toEqual({ error: "09:59:00 is before this boat's start (10:00:00)." });
  });
});
