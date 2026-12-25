/** How long a reading is used for: long enough to catch a quick round trip, short enough that drift doesn't matter. */
const KEEP_MS = 5 * 60_000;
/** The computer's clock was changed if it moved this much against its steady timer. */
const STEPPED_MS = 20;

/**
 * This computer's clock minus the ledger's, from its check-ins. The ledger's time was read
 * somewhere during the round trip, so a slow one (a phone hotspot at the river) can be a tenth of
 * a second out: the quickest of the last few minutes is used, as the phone apps do. Readings from
 * before the computer's clock was changed are forgotten.
 */
export class ComputerClock {
  private readings: { offsetMs: number; tripMs: number; steady: number; base: number }[] = [];

  /** wall: Date.now(); steady: performance.now(), which nobody can change. */
  add(sent: { wall: number; steady: number }, back: { wall: number; steady: number }, serverTime: number): void {
    const tripMs = back.steady - sent.steady;
    const base = back.wall - back.steady;
    // The clock was changed during the round trip: there's no telling which time the middle was.
    if (Math.abs(base - (sent.wall - sent.steady)) > STEPPED_MS) { this.readings = []; return; }
    this.readings = this.readings.filter((r) => back.steady - r.steady <= KEEP_MS && Math.abs(r.base - base) <= STEPPED_MS);
    this.readings.push({ offsetMs: back.wall - tripMs / 2 - serverTime, tripMs, steady: back.steady, base });
  }

  get offsetMs(): number | null {
    let best: { offsetMs: number; tripMs: number } | null = null;
    for (const r of this.readings) if (!best || r.tripMs <= best.tripMs) best = r;
    return best && Math.round(best.offsetMs);
  }
}
