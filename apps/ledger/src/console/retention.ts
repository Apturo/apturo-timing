const DAY_MS = 86_400_000;

/**
 * When an event is archived automatically: IMPULSE_KEEP_DAYS after its last
 * activity, which is the latest of its newest change, its creation, and the
 * end of its race date (so an event set up months ahead isn't archived before
 * it runs).
 */
export function archiveDueAt(e: { createdAt: Date; date: string | null }, lastActionAt: Date | null, keepDays: number): Date {
  let last = e.createdAt.getTime();
  if (lastActionAt) last = Math.max(last, lastActionAt.getTime());
  if (e.date && /^\d{4}-\d{2}-\d{2}$/.test(e.date)) {
    const end = Date.parse(`${e.date}T23:59:59Z`);
    if (!Number.isNaN(end)) last = Math.max(last, end);
  }
  return new Date(last + keepDays * DAY_MS);
}
