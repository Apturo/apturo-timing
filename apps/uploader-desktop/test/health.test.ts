import { describe, expect, it } from 'vitest';
import { assess, type Timing, worst } from '../src/main/health.js';
import { type EngineStats, testDelayReason, type UploaderSettings } from '../src/shared/types.js';

const settings: UploaderSettings = {
  id: 'u1', name: 'Shed Timy', timy: 'tcp://127.0.0.1:4100', ledgerUrl: 'http://shed:3100', ledgerKind: 'network',
  paused: false, timyInit: '', syncClock: false, simButtons: [],
};
const now = Date.parse('2026-12-21T10:00:00Z');
const stats = (over: Partial<EngineStats> = {}): EngineStats => ({
  pairingCode: null, uploaderName: 'Shed Timy', lastCheckIn: new Date(now - 5000).toISOString(), timyConnected: true,
  queued: 0, delivered: 10, conflicts: 0, rejected: 0, lastTick: '10:00:00.0', clockOffsetMs: 20, computerOffsetMs: 5,
  lastError: null, lastImpulse: { channel: 'C0', time: '09:59:50.1234', at: '' }, lastLedgerContact: new Date(now - 5000).toISOString(),
  keyRefused: false, missed: [], ...over,
});
const timing = (over: Partial<Timing> = {}): Timing => ({
  now, startedAt: now - 600_000, timyLostSince: null, queuedSince: null, ledgerStaleMs: 90_000, freeBytes: 10e9, ...over,
});

describe('assess', () => {
  it('is green when the Timy is connected and nothing is waiting', () => {
    const r = assess(settings, 'running', stats(), timing());
    expect(r.health).toBe('green');
    expect(r.summary).toBe('Timy connected · 0 waiting · last impulse 09:59:50');
    expect(r.problems).toEqual([]);
  });

  it('is grey when not set up, paused or starting', () => {
    expect(assess({ ...settings, ledgerUrl: null }, 'stopped', null, timing()).health).toBe('grey');
    expect(assess({ ...settings, paused: true }, 'stopped', null, timing()).summary).toBe('Paused');
    expect(assess(settings, 'starting', null, timing()).health).toBe('grey');
  });

  it('gives the Timy 10 seconds before it\'s red', () => {
    const s = stats({ timyConnected: false });
    expect(assess(settings, 'running', s, timing({ timyLostSince: now - 3000 })).health).toBe('green');
    const r = assess(settings, 'running', s, timing({ timyLostSince: now - 10_000 }));
    expect(r.health).toBe('red');
    expect(r.codes).toEqual(['timy']);
  });

  it('is amber when the ledger hasn\'t answered for a while, with the reason', () => {
    const s = stats({ queued: 4, lastLedgerContact: new Date(now - 120_000).toISOString(), lastError: 'ECONNREFUSED' });
    const r = assess(settings, 'running', s, timing({ queuedSince: now - 100_000 }));
    expect(r.health).toBe('amber');
    expect(r.codes).toEqual(['ledger']);
    expect(r.summary).toContain('ledger unreachable, 4 waiting');
    expect(r.problems[0]).toContain('ECONNREFUSED');
  });

  it('only mentions waiting impulses after a few seconds', () => {
    expect(assess(settings, 'running', stats({ queued: 2 }), timing({ queuedSince: now - 2000 })).health).toBe('green');
    expect(assess(settings, 'running', stats({ queued: 2 }), timing({ queuedSince: now - 15_000 })).codes).toEqual(['queued']);
  });

  it('puts red problems first', () => {
    const r = assess(settings, 'running', stats({ missed: [{ from: 3, to: 5, noticedAt: '' }], rejected: 1 }), timing());
    expect(r.codes).toEqual(['rejected', 'missed']);
    expect(r.problems[1]).toContain('#3–#5');
  });

  it('shows the pairing code while waiting for it', () => {
    const r = assess(settings, 'running', stats({ pairingCode: 'K7P-4QX', lastLedgerContact: null }), timing());
    expect(r).toMatchObject({ health: 'amber', codes: ['pairing'] });
    expect(r.summary).toBe('Pairing code K7P-4QX · last impulse 09:59:50');
  });

  it('is red when the key is refused, impulses are rejected, the disk is full or it\'s restarting', () => {
    expect(assess(settings, 'running', stats({ keyRefused: true }), timing()).codes).toEqual(['key']);
    expect(assess(settings, 'running', stats(), timing({ freeBytes: 1000 })).codes).toEqual(['disk']);
    expect(assess(settings, 'restarting', null, timing()).health).toBe('red');
  });

  it('worst picks the most serious', () => {
    expect(worst(['green', 'amber', 'grey'])).toBe('amber');
    expect(worst(['green', 'red'])).toBe('red');
    expect(worst([])).toBe('grey');
  });
});

describe('why a test impulse is late', () => {
  const timyGone = { timyLostSince: now - 60_000 };
  it("never blames the Timy: a test is made on this computer", () => {
    const a = assess(settings, 'running', stats({ timyConnected: false }), timing(timyGone));
    expect(a.codes).toEqual(['timy']);
    expect(testDelayReason(a)).toMatch(/ledger hasn't answered yet.*asleep/);
  });
  it('gives the ledger problem when there is one, even behind a Timy problem', () => {
    const a = assess(settings, 'running', stats({ timyConnected: false, lastLedgerContact: new Date(now - 300_000).toISOString(), lastError: 'HTTP 503', queued: 1 }), timing(timyGone));
    expect(a.codes[0]).toBe('timy');
    expect(testDelayReason(a)).toMatch(/^Can't reach the ledger \(HTTP 503\)/);
  });
  it('asks for the pairing code first', () => {
    expect(testDelayReason(assess(settings, 'running', stats({ pairingCode: 'K7P4QX' }), timing()))).toMatch(/pairing code K7P4QX/);
  });
});
