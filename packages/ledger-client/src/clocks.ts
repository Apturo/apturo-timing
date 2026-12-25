/**
 * Whether the devices timing a race agree on the time. A run time is a finish minus a start, so
 * when different uploaders send the two, any difference between their devices' clocks goes
 * straight into it. The ledger console and the slalom app both check with this, so they always
 * give the same answer.
 */

/** Clocks further apart than this are worth a warning. It's measured over the network, so it can't be much finer. */
export const CLOCKS_AGREE_MS = 50;

export interface ClockReading {
  id: string;
  name: string;
  /** Its uploader checked in within the last 90 seconds. Older readings aren't compared. */
  online: boolean;
  /** The device's clock minus the ledger's, or null if it isn't known. */
  clockOffsetMs: number | null;
}

export interface ClockCheck<T extends ClockReading> {
  /** Whether every clock that could be compared agrees; null with fewer than two to compare. */
  agree: boolean | null;
  /** The two furthest apart, and by how much (null with fewer than two). */
  apart: { ahead: T; behind: T; ms: number } | null;
  /** Online with a clock reading: the ones compared. */
  compared: T[];
  /** Online, but not saying what its device's clock reads. */
  silent: T[];
  offline: T[];
}

export function checkClocks<T extends ClockReading>(uploaders: readonly T[]): ClockCheck<T> {
  const offline = uploaders.filter((u) => !u.online);
  const silent = uploaders.filter((u) => u.online && u.clockOffsetMs === null);
  const compared = uploaders.filter((u) => u.online && u.clockOffsetMs !== null);
  if (compared.length < 2) return { agree: null, apart: null, compared, silent, offline };
  // Compare the extremes, not each with the first: two can each be close to a third and still too far from each other.
  const sorted = [...compared].sort((a, b) => a.clockOffsetMs! - b.clockOffsetMs!);
  const behind = sorted[0]!, ahead = sorted.at(-1)!;
  const ms = ahead.clockOffsetMs! - behind.clockOffsetMs!;
  return { agree: ms <= CLOCKS_AGREE_MS, apart: { ahead, behind, ms }, compared, silent, offline };
}

/** A clock difference for people: "0.01 s", "2.3 s", "5 min". */
export function clockSecs(ms: number): string {
  const a = Math.abs(ms) / 1000;
  return a < 0.01 ? '0.01 s' : a < 10 ? `${a.toFixed(2)} s` : a < 120 ? `${a.toFixed(1)} s` : `${Math.round(a / 60)} min`;
}

/** How a device's clock compares with real time (the ledger's clock). */
export function clockWords(ms: number): string {
  return Math.abs(ms) < 10 ? 'within 0.01 s of real time' : `${clockSecs(ms)} ${ms < 0 ? 'behind' : 'ahead of'} real time`;
}
