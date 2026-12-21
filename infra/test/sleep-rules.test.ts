import { describe, expect, it } from 'vitest';
import { RULES, rulesFrom, shouldSleep } from '../lambda/sleep-rules.mjs';

const min = 60;
const act = (o: Partial<{ upSeconds: number; sinceImpulseSeconds: number | null; sincePersonSeconds: number | null; liveSets: number }> = {}) =>
  ({ upSeconds: 120 * min, sinceImpulseSeconds: null, sincePersonSeconds: null, liveSets: 0, ...o });

describe('when the ledger may sleep', () => {
  it('sleeps after 30 minutes with nothing happening', () => {
    expect(shouldSleep(act({ sinceImpulseSeconds: 31 * min, sincePersonSeconds: 45 * min })).sleep).toBe(true);
    expect(shouldSleep(act({ sinceImpulseSeconds: 29 * min, sincePersonSeconds: 45 * min })).sleep).toBe(false);
    expect(shouldSleep(act({ sinceImpulseSeconds: 45 * min, sincePersonSeconds: 5 * min })).sleep).toBe(false);
  });

  it('waits 2 hours while a set is live (a long lunch with the sheet open)', () => {
    expect(shouldSleep(act({ upSeconds: 300 * min, sinceImpulseSeconds: 90 * min, sincePersonSeconds: 90 * min, liveSets: 1 })).sleep).toBe(false);
    expect(shouldSleep(act({ upSeconds: 300 * min, sinceImpulseSeconds: 121 * min, sincePersonSeconds: 125 * min, liveSets: 1 })).sleep).toBe(true);
  });

  it('stays up at least 30 minutes after waking, even if nothing happens', () => {
    expect(shouldSleep(act({ upSeconds: 20 * min })).sleep).toBe(false);
    // Nothing since it started counts from when it started.
    expect(shouldSleep(act({ upSeconds: 31 * min })).sleep).toBe(true);
  });

  it("keeps it running when it can't tell", () => {
    expect(shouldSleep(null)).toMatchObject({ sleep: false });
    expect(shouldSleep({ upSeconds: Number.NaN, liveSets: 0 })).toMatchObject({ sleep: false });
    expect(shouldSleep({ sinceImpulseSeconds: 999 * min } as never)).toMatchObject({ sleep: false });
  });

  it('takes its limits from the environment, or the agreed defaults', () => {
    expect(rulesFrom({})).toEqual(RULES);
    expect(rulesFrom({ IDLE_MINUTES: '10', LIVE_SET_IDLE_MINUTES: '', MIN_UP_MINUTES: 'x' })).toEqual({ ...RULES, idleMinutes: 10 });
  });
});
