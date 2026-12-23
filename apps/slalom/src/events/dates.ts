/** The offset of a time zone from UTC at an instant, in milliseconds (positive east of Greenwich). */
export function offsetMs(at: Date, timeZone: string): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return local - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * The last moment of a day (23:59:59) where an event is held, as an instant. Without a time zone
 * (or an unknown one), UTC.
 */
export function endOfDayIn(date: string, timeZone: string | null): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d, 23, 59, 59);
  if (!timeZone) return new Date(wall);
  try {
    // Twice, so a day when the clocks change still lands on 23:59:59 local time.
    const first = wall - offsetMs(new Date(wall), timeZone);
    return new Date(wall - offsetMs(new Date(first), timeZone));
  } catch {
    return new Date(wall);
  }
}
