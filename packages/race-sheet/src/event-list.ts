/**
 * Grouping the event list by each event's own "today", so a race in another
 * time zone is in the right group wherever you are looking from.
 */
import { isTimeZone } from './api.js';

/** The date (YYYY-MM-DD) it is now in a time zone; this computer's zone if none or unknown. */
export function todayIn(timeZone: string | null | undefined, now: Date = new Date()): string {
  const tz = timeZone && isTimeZone(timeZone) ? timeZone : undefined;
  // en-CA formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** An event that went quiet this long ago is no longer "running now" unless it's on today's date. */
const QUIET_MS = 12 * 3600_000;

export interface ListedEvent {
  date: string | null;
  state: 'upcoming' | 'in progress' | 'finished';
  liveSetId: string | null;
  timeZone: string | null;
  lastActivityAt: string | null;
}

export type EventGroup = 'running' | 'upcoming' | 'unfinished' | 'finished';

/**
 * running: a set is live, or it's been raced and is on today's date (in its
 * time zone) or busy in the last 12 hours (overnight events).
 * upcoming: not raced yet, today or later (or no date).
 * unfinished: an earlier date, raced or not, never finished.
 * finished.
 */
export function eventGroup(e: ListedEvent, now: Date = new Date()): EventGroup {
  if (e.liveSetId) return 'running';
  if (e.state === 'finished') return 'finished';
  const today = todayIn(e.timeZone, now);
  const recent = !!e.lastActivityAt && now.getTime() - Date.parse(e.lastActivityAt) < QUIET_MS;
  if (e.state === 'in progress' && (!e.date || e.date === today || recent)) return 'running';
  if (!e.date || e.date >= today) return e.state === 'upcoming' ? 'upcoming' : 'running';
  return 'unfinished';
}
