import { describe, expect, it } from 'vitest';
import { ComputerClock } from '../src/computer-clock.js';

/** A computer whose clock is `ahead` ms ahead of the ledger's; the ledger answers after `out` ms, and it takes `home` to get back. */
function trip(c: ComputerClock, at: number, ahead: number, out: number, home: number) {
  const m = (steady: number) => ({ wall: 1_000_000 + steady + ahead, steady });
  c.add(m(at), m(at + out + home), 1_000_000 + at + out);
}

describe('ComputerClock', () => {
  it('knows nothing before the first check-in', () => expect(new ComputerClock().offsetMs).toBeNull());

  it('uses the quickest round trip, not the latest', () => {
    const c = new ComputerClock();
    trip(c, 0, 200, 10, 10);
    trip(c, 30_000, 200, 20, 400); // slow coming back: 190 ms out by itself
    expect(c.offsetMs).toBe(200);
  });

  it('forgets readings after five minutes', () => {
    const c = new ComputerClock();
    trip(c, 0, 200, 5, 5);
    trip(c, 6 * 60_000, 230, 20, 20);
    expect(c.offsetMs).toBe(230);
  });

  it('starts again when the computer\'s clock is changed', () => {
    const c = new ComputerClock();
    trip(c, 0, 5000, 5, 5);
    trip(c, 30_000, 0, 50, 50);
    expect(c.offsetMs).toBe(0);
  });
});
