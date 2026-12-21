import { formatTimeOfDay, tryParseTimeOfDay } from '@apturo-timing/exact-time';
import type { Crossing, Replay } from './replay.js';

/**
 * A probable time for an empty (or doubtful) cell, for Recover time: where this boat's time on
 * that column most likely is, so the operator can find the right crossing among many.
 *
 * It takes the boat's own time on the nearest column that has one (Start, say) and adds the gap
 * other boats in the set usually had between the two (their median, so one odd run doesn't
 * skew it). A boat with no times at all uses its scheduled start and the usual gap between
 * scheduled start and that column. Times are compared as times of day, so it works past midnight.
 */

const DAY = 86_400_000_000n;
/** Signed difference a − b between two times of day, −12 h to +12 h. */
const diff = (a: bigint, b: bigint) => {
  let d = (((a - b) % DAY) + DAY) % DAY;
  if (d > DAY / 2n) d -= DAY;
  return d;
};
const median = (xs: bigint[]) => {
  const s = [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2n;
};

export interface Probable {
  /** Time of day, microseconds since midnight. */
  micros: bigint;
  /** HH:MM:SS.s */
  text: string;
  /** What it's worked out from: a column's name, or "scheduled start". */
  from: string;
  /** The usual gap added to it, microseconds (negative: before it). */
  gap: bigint;
  /** How many other boats the usual gap comes from. */
  boats: number;
}

export function probableTime(R: Replay, rowId: string, columnId: string): Probable | null {
  const cols = R.columns.filter((c) => !c.hidden && c.role !== 'ignored');
  const ti = cols.findIndex((c) => c.id === columnId);
  const row = R.rows.find((r) => r.id === rowId);
  if (ti < 0 || !row) return null;
  const others = R.rows.filter((r) => r.id !== rowId);
  const tod = (g: Crossing) => g.time.micros;
  const result = (base: bigint, gaps: bigint[], from: string): Probable => {
    const gap = median(gaps);
    const micros = (((base + gap) % DAY) + DAY) % DAY;
    return { micros, text: formatTimeOfDay((micros / 100_000n) * 100_000n, 1), from, gap, boats: gaps.length };
  };

  // The boat's own times, nearest column first (earlier first on a tie).
  const byDistance = cols.map((c, i) => ({ c, d: Math.abs(i - ti), i })).filter((x) => x.i !== ti).sort((a, b) => a.d - b.d || a.i - b.i);
  for (const { c } of byDistance) {
    const own = R.cell(rowId, c.id);
    if (!own) continue;
    const gaps: bigint[] = [];
    for (const r of others) {
      const a = R.cell(r.id, columnId), b = R.cell(r.id, c.id);
      if (a && b) gaps.push(diff(tod(a), tod(b)));
    }
    if (gaps.length) return result(tod(own), gaps, c.name);
  }

  // No times of its own: its scheduled start.
  const sched = tryParseTimeOfDay(row.sched.length === 5 ? row.sched + ':00' : row.sched)?.micros;
  if (sched === undefined) return null;
  const gaps: bigint[] = [];
  for (const r of others) {
    const a = R.cell(r.id, columnId), s = tryParseTimeOfDay(r.sched.length === 5 ? r.sched + ':00' : r.sched)?.micros;
    if (a && s !== undefined) gaps.push(diff(tod(a), s));
  }
  return gaps.length ? result(sched, gaps, 'scheduled start') : null;
}

/** The crossing nearest a probable time, by time of day. */
export function nearestTo(p: Probable, gs: readonly Crossing[]): Crossing | null {
  let best: Crossing | null = null, bd = 0n;
  for (const g of gs) {
    const d = diff(g.time.micros, p.micros), a = d < 0n ? -d : d;
    if (!best || a < bd) { best = g; bd = a; }
  }
  return best;
}
