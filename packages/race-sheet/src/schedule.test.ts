import { describe, expect, it } from 'vitest';
import { delayFrom, formatSched, parseClock, parseMinutes, scheduleFrom } from './schedule.js';
import type { Row } from './state.js';

const row = (bib: string, sched = '', more: Partial<Row> = {}): Row => ({ id: 'r' + bib, bib, name: '', sched, label: '', status: '', locked: false, copied: false, ...more });
const none = () => false;
const M = 60_000_000n;

describe('reading what people type', () => {
  it('reads times of day', () => {
    expect(parseClock('10:00')).toBe(parseClock('10:00:00'));
    expect(formatSched(parseClock('9:05:30')!)).toBe('09:05:30');
    expect(parseClock('24:00')).toBeNull();
    expect(parseClock('ten')).toBeNull();
  });
  it('reads minutes, or minutes and seconds', () => {
    expect(parseMinutes('10')).toBe(10n * M);
    expect(parseMinutes('1:30')).toBe(90_000_000n);
    expect(parseMinutes('0:45')).toBe(45_000_000n);
    expect(parseMinutes('1.5')).toBe(90_000_000n);
    expect(parseMinutes('-5')).toBe(-5n * M);
    expect(parseMinutes('10 min')).toBe(10n * M);
    expect(parseMinutes('1:75')).toBeNull();
    expect(parseMinutes('soon')).toBeNull();
  });
});

describe('setting start times from a first start and an interval', () => {
  it('gives every boat a time in start order', () => {
    const c = scheduleFrom([row('11'), row('12'), row('13')], 0, parseClock('10:00')!, M, none);
    expect(c.map((x) => `${x.bib} ${x.to}`)).toEqual(['11 10:00:00', '12 10:01:00', '13 10:02:00']);
  });
  it('starts from a chosen row, and leaves out boats that have started or are locked', () => {
    const rows = [row('11', '10:00:00'), row('12', '', { locked: true }), row('13'), row('14'), row('15')];
    const c = scheduleFrom(rows, 1, parseClock('10:30')!, 90_000_000n, (r) => r.bib === '14');
    expect(c.map((x) => `${x.bib} ${x.to}`)).toEqual(['13 10:30:00', '15 10:31:30']);
  });
  it('runs past midnight', () => {
    expect(scheduleFrom([row('1'), row('2')], 0, parseClock('23:59')!, M, none).map((x) => x.to)).toEqual(['23:59:00', '00:00:00']);
  });
});

describe('a delay partway through', () => {
  const rows = [row('13', '10:12:00'), row('14', '10:13:00'), row('15', '10:14:00'), row('16', ''), row('17', '10:16:00')];
  it('pushes that boat and everyone after it back', () => {
    const c = delayFrom(rows, 2, 10n * M, none);
    expect(c.map((x) => `${x.bib} ${x.from}→${x.to}`)).toEqual(['15 10:14:00→10:24:00', '17 10:16:00→10:26:00']);
  });
  it('can bring them forward, and leaves boats already on the course alone', () => {
    const c = delayFrom(rows, 0, -2n * M, (r) => r.bib === '13');
    expect(c.map((x) => `${x.bib} ${x.to}`)).toEqual(['14 10:11:00', '15 10:12:00', '17 10:14:00']);
  });
});
