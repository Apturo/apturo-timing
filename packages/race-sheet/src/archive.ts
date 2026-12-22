import { formatSeconds } from '@apturo-timing/exact-time';
import { z } from 'zod';
import { RowStatus } from './actions.js';
import { type Crossing, type Replay, replay, type SheetImpulse, span } from './replay.js';
import type { SheetState } from './state.js';
import { runLabels } from './start-list.js';

/**
 * An archived event keeps only what its race sheets showed for each boat:
 * start, finish and elapsed time. Raw impulses (and with them splits, voided
 * times and other channels' times) are removed from the ledger later.
 */

const Kind = z.enum(['primary', 'backup', 'button', 'hand']);

/** One end of a run (start or finish) as the sheet showed it. */
export const ArchivedTime = z.object({
  /** Exactly as the device reported it. */
  time: z.string(),
  /** Which day of the set it fell on: 0 for the first, 1 for the next... */
  day: z.number().int(),
  /** Where it came from, which decides the cell's colour. */
  kind: Kind,
});
export type ArchivedTime = z.infer<typeof ArchivedTime>;

export const ArchivedRun = z.object({
  rowId: z.string(),
  bib: z.string(),
  name: z.string(),
  /** The run label as shown: the row's own label, or "run 1", "run 2" for repeated bibs, or ''. */
  run: z.string(),
  sched: z.string(),
  /** DNS or DNF, as set by an official or worked out from boats skipped at the start. */
  status: RowStatus,
  start: ArchivedTime.nullable(),
  finish: ArchivedTime.nullable(),
  /** Seconds, exactly as Copy gives them (e.g. 95.432). Null without both times, or when the finish is before the start. */
  elapsed: z.string().nullable(),
  /** The exact elapsed time in microseconds (as a string), for sorting. */
  elapsedMicros: z.string().nullable(),
  /** 'CHECK' (finish before start) or 'no start' (a finish with no start). */
  note: z.string().nullable(),
});
export type ArchivedRun = z.infer<typeof ArchivedRun>;

export const ArchivedSet = z.object({ id: z.string(), name: z.string(), rows: z.array(ArchivedRun) });
export type ArchivedSet = z.infer<typeof ArchivedSet>;

export const EventArchive = z.object({ archivedAt: z.string(), sets: z.array(ArchivedSet) });
export type EventArchive = z.infer<typeof EventArchive>;

const end = (R: Replay, g: Crossing | undefined): ArchivedTime | null => (g ? { time: g.time.text, day: R.day(g), kind: g.kind } : null);

/** What each set's race sheet shows now, by the same replay the console uses. */
export function archiveSheets(state: SheetState, impulses: readonly SheetImpulse[]): ArchivedSet[] {
  return state.sets.map((set) => {
    const R = replay(state, set.id, impulses);
    const runs = runLabels(set.rows);
    return {
      id: set.id,
      name: set.name,
      rows: set.rows.map((r): ArchivedRun => {
        const s = R.start ? R.cell(r.id, R.start.id) : undefined;
        const f = R.finish ? R.cell(r.id, R.finish.id) : undefined;
        const status = r.status || (R.dns.has(r.id) ? 'DNS' : '');
        const d = s && f ? span(s, f) : null;
        const ok = !!d && d.micros >= 0n;
        return {
          rowId: r.id, bib: r.bib, name: r.name, run: runs.get(r.id) ?? '', sched: r.sched, status,
          start: end(R, s), finish: end(R, f),
          elapsed: ok ? formatSeconds(d!) : null,
          elapsedMicros: ok ? d!.micros.toString() : null,
          note: d && !ok ? 'CHECK' : f && !s && status !== 'DNS' ? 'no start' : null,
        };
      }),
    };
  });
}

/**
 * Copy all for an archived set, tab-separated for Excel: the same columns as
 * the live sheet's Copy all, with Start and Finish only (splits aren't kept).
 */
export function archivedCopyAll(set: ArchivedSet): string {
  const named = set.rows.some((r) => r.name), dup = set.rows.some((r) => r.run);
  const head = ['Bib', ...(named ? ['Name'] : []), ...(dup ? ['Run'] : []), 'Start', 'Finish', 'Elapsed'];
  const lines = set.rows.map((r) => [
    r.bib, ...(named ? [r.name.replace(/\s+/g, ' ')] : []), ...(dup ? [r.run.replace(/^run /, '')] : []),
    r.start?.time ?? '', r.finish?.time ?? '', r.elapsed ?? (r.note === 'CHECK' ? 'CHECK' : r.status),
  ].join('\t'));
  return [head.join('\t'), ...lines].join('\n');
}
