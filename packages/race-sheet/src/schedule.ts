import { formatTimeOfDay, tryParseTimeOfDay } from '@apturo-timing/exact-time';
import type { Row } from './state.js';

/**
 * Scheduled start times for a start list: give every boat from one row on a time from a first
 * start and an interval (a list pasted with just bibs and names), or push them all back after a
 * delay partway through a race (a swim, a hold-up). Scheduled times are a plan, not timing data,
 * so they're whole seconds of time of day, wrapping past midnight.
 */

const SEC = 1_000_000n;
const DAY = 86_400n * SEC;

/** A time of day typed as 10:00, 10:00:00 or 9:5:30, in microseconds; null if it isn't one. */
export function parseClock(text: string): bigint | null {
  const t = text.trim();
  const m = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const [h, mi, s] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  if (h > 23 || mi > 59 || s > 59) return null;
  return tryParseTimeOfDay(`${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}`)?.micros ?? null;
}

/**
 * A length of time typed as minutes (10, 1.5) or minutes:seconds (1:00, 0:45, 10:00), in
 * microseconds; a leading minus brings times forward. Null if it isn't one.
 */
export function parseMinutes(text: string): bigint | null {
  const t = text.trim().replace(/\s*min(ute)?s?$/i, '');
  const neg = t.startsWith('-');
  const u = neg ? t.slice(1).trim() : t;
  let secs: number;
  const ms = /^(\d{1,4}):(\d{1,2})$/.exec(u);
  if (ms) {
    if (Number(ms[2]) > 59) return null;
    secs = Number(ms[1]) * 60 + Number(ms[2]);
  } else if (/^\d{1,4}(\.\d+)?$/.test(u)) {
    secs = Math.round(Number(u) * 60);
  } else return null;
  const v = BigInt(secs) * SEC;
  return neg ? -v : v;
}

/** HH:MM:SS for a scheduled time, wrapping past midnight. */
export function formatSched(micros: bigint): string {
  const m = ((micros % DAY) + DAY) % DAY;
  return formatTimeOfDay((m / SEC) * SEC, 0);
}

export interface SchedChange { rowId: string; bib: string; from: string; to: string }

/**
 * Which boats a change applies to, from row `from` on: not locked (their times were copied) and
 * not started yet (`started`), since a boat already on the course keeps the time it had.
 */
const waiting = (rows: readonly Row[], from: number, started: (r: Row) => boolean) =>
  rows.slice(Math.max(0, from)).filter((r) => !r.locked && !started(r));

/** First start, then every `interval`, for each waiting boat from row `from`, in start order. */
export function scheduleFrom(rows: readonly Row[], from: number, first: bigint, interval: bigint, started: (r: Row) => boolean): SchedChange[] {
  return waiting(rows, from, started).map((r, k) => ({ rowId: r.id, bib: r.bib, from: r.sched, to: formatSched(first + interval * BigInt(k)) }));
}

/** Every waiting boat from row `from` that has a scheduled time, moved by `by` (negative: earlier). */
export function delayFrom(rows: readonly Row[], from: number, by: bigint, started: (r: Row) => boolean): SchedChange[] {
  const out: SchedChange[] = [];
  for (const r of waiting(rows, from, started)) {
    const at = parseClock(r.sched.replace(/\.\d+$/, ''));
    if (at !== null) out.push({ rowId: r.id, bib: r.bib, from: r.sched, to: formatSched(at + by) });
  }
  return out;
}
