/**
 * Time of day at the precision the device reported, with exact arithmetic.
 *
 * Times are held as whole microseconds since midnight (a bigint), so every
 * value with up to 6 decimal places is represented exactly. Nothing here
 * rounds: a time keeps the number of decimals it was given, and a difference
 * is shown with as many decimals as the more precise of its two inputs.
 */

export const MAX_DECIMALS = 6;
const MICROS_PER_SECOND = 1_000_000n;
const MICROS_PER_DAY = 86_400n * MICROS_PER_SECOND;

export interface TimeOfDay {
  /** The time exactly as given, e.g. "17:05:07.6410". */
  readonly text: string;
  /** Microseconds since midnight. */
  readonly micros: bigint;
  /** How many decimal places the source reported (0 to 6). */
  readonly decimals: number;
}

export class TimeFormatError extends Error {
  constructor(input: string, reason: string) {
    super(`Not a valid time of day: ${JSON.stringify(input)} (${reason})`);
    this.name = 'TimeFormatError';
  }
}

const TIME_RE = /^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/;

/** Parse "H:MM:SS", "HH:MM:SS" or "HH:MM:SS.f" with up to 6 decimals. Throws TimeFormatError. */
export function parseTimeOfDay(input: string): TimeOfDay {
  const m = TIME_RE.exec(input);
  if (!m) throw new TimeFormatError(input, 'expected HH:MM:SS with up to 6 decimals');
  const [, hh, mm, ss, frac = ''] = m;
  const h = Number(hh), mi = Number(mm), s = Number(ss);
  if (h > 23) throw new TimeFormatError(input, 'hour above 23');
  if (mi > 59) throw new TimeFormatError(input, 'minute above 59');
  if (s > 59) throw new TimeFormatError(input, 'second above 59');
  const whole = BigInt(h * 3600 + mi * 60 + s) * MICROS_PER_SECOND;
  const fracMicros = frac ? BigInt(frac.padEnd(MAX_DECIMALS, '0')) : 0n;
  return { text: input, micros: whole + fracMicros, decimals: frac.length };
}

/** Like parseTimeOfDay but returns null instead of throwing. */
export function tryParseTimeOfDay(input: string): TimeOfDay | null {
  try {
    return parseTimeOfDay(input);
  } catch {
    return null;
  }
}

function checkDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) {
    throw new RangeError(`decimals must be an integer from 0 to ${MAX_DECIMALS}`);
  }
}

/**
 * Fractional digits for `micros`, shown with `decimals` places. Throws if that
 * would drop a non-zero digit, because that would be rounding.
 */
function fraction(micros: bigint, decimals: number): string {
  const all = (micros % MICROS_PER_SECOND).toString().padStart(MAX_DECIMALS, '0');
  if (/[1-9]/.test(all.slice(decimals))) {
    throw new RangeError(`showing ${decimals} decimals would round ${all}`);
  }
  return decimals ? '.' + all.slice(0, decimals) : '';
}

/** Format microseconds since midnight as HH:MM:SS with the given decimals. */
export function formatTimeOfDay(micros: bigint, decimals: number): string {
  checkDecimals(decimals);
  if (micros < 0n || micros >= MICROS_PER_DAY) throw new RangeError('time of day out of range');
  const total = micros / MICROS_PER_SECOND;
  const h = total / 3600n, m = (total % 3600n) / 60n, s = total % 60n;
  const p2 = (n: bigint) => n.toString().padStart(2, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)}${fraction(micros, decimals)}`;
}

export interface Duration {
  /** Microseconds; negative if the end is before the start. */
  readonly micros: bigint;
  /** Decimals to show: the larger of the two inputs' decimals. */
  readonly decimals: number;
}

/**
 * Exact difference `end - start`. Does not wrap past midnight: a finish
 * earlier than the start gives a negative duration, which callers should
 * treat as an error to show, not a time.
 */
export function difference(start: TimeOfDay, end: TimeOfDay): Duration {
  return { micros: end.micros - start.micros, decimals: Math.max(start.decimals, end.decimals) };
}

/** Format a duration in seconds, e.g. 95.432 (or -0.250). */
export function formatSeconds(d: Duration): string {
  checkDecimals(d.decimals);
  const neg = d.micros < 0n, abs = neg ? -d.micros : d.micros;
  return `${neg ? '-' : ''}${abs / MICROS_PER_SECOND}${fraction(abs, d.decimals)}`;
}

/** Compare two times of day for sorting. */
export function compareTimes(a: TimeOfDay, b: TimeOfDay): number {
  return a.micros < b.micros ? -1 : a.micros > b.micros ? 1 : 0;
}
