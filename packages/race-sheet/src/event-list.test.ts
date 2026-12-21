import { describe, expect, it } from 'vitest';
import { eventGroup, type ListedEvent, todayIn } from './event-list.js';

// 11:30 on 21 December in New Zealand is still 20 December in London and Los Angeles.
const NOW = new Date('2026-12-20T22:30:00Z');
const ev = (o: Partial<ListedEvent>): ListedEvent => ({ date: null, state: 'upcoming', liveSetId: null, timeZone: null, lastActivityAt: null, ...o });

describe('todayIn', () => {
  it("gives the date in the event's time zone", () => {
    expect(todayIn('Pacific/Auckland', NOW)).toBe('2026-12-21');
    expect(todayIn('Europe/London', NOW)).toBe('2026-12-20');
  });
  it("falls back to this computer's zone for none or an unknown one", () => {
    expect(todayIn('Not/AZone', NOW)).toBe(todayIn(null, NOW));
  });
});

describe('eventGroup', () => {
  it('uses the event\'s own today, not the viewer\'s', () => {
    // An NZ race dated the 21st is today in NZ: upcoming, and running once raced.
    expect(eventGroup(ev({ date: '2026-12-21', timeZone: 'Pacific/Auckland' }), NOW)).toBe('upcoming');
    expect(eventGroup(ev({ date: '2026-12-21', timeZone: 'Pacific/Auckland', state: 'in progress' }), NOW)).toBe('running');
    // A London race dated the 20th hasn't ended its day yet.
    expect(eventGroup(ev({ date: '2026-12-20', timeZone: 'Europe/London' }), NOW)).toBe('upcoming');
    // An NZ race dated the 20th is yesterday there.
    expect(eventGroup(ev({ date: '2026-12-20', timeZone: 'Pacific/Auckland' }), NOW)).toBe('unfinished');
  });

  it('keeps live and recently busy events running, overnight too', () => {
    expect(eventGroup(ev({ date: '2026-12-01', liveSetId: 's', state: 'in progress' }), NOW)).toBe('running');
    expect(eventGroup(ev({ date: '2026-12-20', timeZone: 'Pacific/Auckland', state: 'in progress', lastActivityAt: '2026-12-20T20:00:00Z' }), NOW)).toBe('running');
    expect(eventGroup(ev({ date: '2026-12-10', timeZone: 'Pacific/Auckland', state: 'in progress', lastActivityAt: '2026-12-10T05:00:00Z' }), NOW)).toBe('unfinished');
  });

  it('puts finished events last, and undated ones by their state', () => {
    expect(eventGroup(ev({ date: '2027-01-01', state: 'finished' }), NOW)).toBe('finished');
    expect(eventGroup(ev({}), NOW)).toBe('upcoming');
    expect(eventGroup(ev({ state: 'in progress' }), NOW)).toBe('running');
  });
});
