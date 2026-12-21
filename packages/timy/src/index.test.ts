import { describe, expect, it } from 'vitest';
import { commands, encodeCommand, formatImpulseLine, formatTick, impulseFlags, LineSplitter, parseLine } from './index.js';

describe('parseLine', () => {
  it('decodes an impulse', () => {
    const line = ' 0041 C0  17:05:07.6410 00';
    expect(parseLine(line)).toEqual({
      kind: 'impulse', status: 'ok', statusChar: ' ', number: 41, channel: 0, manual: false,
      time: '17:05:07.6410', rest: ' 00', raw: line,
    });
  });
  it('matches the documented character positions', () => {
    const line = ' 0041 C0  17:05:07.6410 00';
    expect([line[5], line[6], line[12], line[15], line[18]]).toEqual([' ', 'C', ':', ':', '.']);
    expect(line.length).toBeGreaterThan(24);
  });
  it('reads manual, cleared and invalid impulses', () => {
    const m = parseLine(' 0007 C1M 09:00:00.12 00');
    expect(m).toMatchObject({ kind: 'impulse', manual: true, channel: 1, time: '09:00:00.12' });
    const c = parseLine('c0008 C5  09:01:00.000 00');
    expect(c).toMatchObject({ status: 'cleared' });
    const q = parseLine('?0009 C5  09:01:00.000 00');
    expect(q).toMatchObject({ status: 'invalid' });
    if (m.kind === 'impulse') expect(impulseFlags(m)).toEqual(['manual']);
    if (c.kind === 'impulse') expect(impulseFlags(c)).toEqual(['cleared']);
    const o = parseLine('m0010 C5  09:01:00.000 00');
    if (o.kind === 'impulse') expect(impulseFlags(o)).toEqual(['status-m']);
  });
  it('decodes clock ticks and marks whole seconds as official', () => {
    expect(parseLine('17:05:07.0')).toEqual({ kind: 'tick', time: '17:05:07.0', official: true, raw: '17:05:07.0' });
    expect(parseLine('17:05:07.5')).toMatchObject({ kind: 'tick', official: false });
  });
  it('decodes a bib entered on the keypad', () => {
    expect(parseLine('n0123')).toEqual({ kind: 'bib', bib: 123, raw: 'n0123' });
  });
  it('keeps anything else as unknown', () => {
    expect(parseLine('HELLO')).toEqual({ kind: 'unknown', raw: 'HELLO' });
    expect(parseLine(' 0041 C0  25:05:07')).toMatchObject({ kind: 'impulse' }); // range checks are the ledger's job
  });
});

describe('formatting', () => {
  it('round-trips an impulse line', () => {
    const line = formatImpulseLine({ number: 12345, channel: 7, time: '10:00:00.0001', manual: true, statusChar: 'c' });
    expect(line).toBe('c2345 C7M 10:00:00.0001 00');
    expect(parseLine(line)).toMatchObject({ number: 2345, channel: 7, manual: true, status: 'cleared', time: '10:00:00.0001' });
  });
  it('formats ticks', () => {
    expect(formatTick('08:00:00')).toBe('08:00:00.0');
  });
  it('builds commands', () => {
    const d = new Date(2026, 11, 14, 9, 5, 3);
    expect(commands.syncDate(d)).toBe('SYND26-12-14');
    expect(commands.syncTime(d)).toBe('SYNM09:05:03.0000');
    expect(commands.delay(3, 0.2)).toBe('DTC300.20');
    expect(commands.print('Bib 12\r\n95.432')).toBe('DTPBib 12  95.432');
    expect(encodeCommand(commands.clear())).toBe('CLR\r');
  });
});

describe('LineSplitter', () => {
  it('splits on CR, LF and CRLF across chunks', () => {
    const s = new LineSplitter();
    expect(s.push('10:00:00.0\r 0001 C0  10:0')).toEqual(['10:00:00.0']);
    expect(s.push('0:00.12 00\r\nn0012\n\r')).toEqual([' 0001 C0  10:00:00.12 00', 'n0012']);
    expect(s.push('tail')).toEqual([]);
    expect(s.flush()).toBe('tail');
  });
});
