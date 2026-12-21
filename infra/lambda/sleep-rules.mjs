// When a hosted ledger may go to sleep. Kept apart from the handler so it can be tested.

/** The defaults agreed in docs/hosting-plan.md. */
export const RULES = { idleMinutes: 30, liveSetIdleMinutes: 120, minUpMinutes: 30 };

const mins = (s) => `${Math.round(s / 60)} min`;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * Whether to stop the ledger, given the `activity` from its /v1/info. Anything
 * unexpected keeps it running: the worst case is paying for an hour too many,
 * never stopping a race.
 */
export function shouldSleep(activity, rules = RULES) {
  if (!activity || !isNum(activity.upSeconds) || !isNum(activity.liveSets)) {
    return { sleep: false, why: "couldn't read how busy the ledger is" };
  }
  const up = activity.upSeconds;
  if (up < rules.minUpMinutes * 60) return { sleep: false, why: `up for ${mins(up)}, under the ${rules.minUpMinutes} min minimum` };
  const since = (v) => (v === null || v === undefined ? up : isNum(v) ? v : 0);
  const idle = Math.min(since(activity.sinceImpulseSeconds), since(activity.sincePersonSeconds));
  const live = activity.liveSets > 0;
  const limit = (live ? rules.liveSetIdleMinutes : rules.idleMinutes) * 60;
  if (idle < limit) return { sleep: false, why: `idle for ${mins(idle)}, under ${mins(limit)}${live ? ' (a set is live)' : ''}` };
  return { sleep: true, why: `idle for ${mins(idle)}${live ? ' with a set live' : ''}` };
}

/** Rules from the function's environment, falling back to the defaults. */
export function rulesFrom(env) {
  const n = (k, d) => (isNum(Number(env[k])) && env[k] !== '' && env[k] !== undefined ? Number(env[k]) : d);
  return {
    idleMinutes: n('IDLE_MINUTES', RULES.idleMinutes),
    liveSetIdleMinutes: n('LIVE_SET_IDLE_MINUTES', RULES.liveSetIdleMinutes),
    minUpMinutes: n('MIN_UP_MINUTES', RULES.minUpMinutes),
  };
}
