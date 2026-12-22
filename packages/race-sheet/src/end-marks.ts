import type { Replay } from './replay.js';
import type { Row } from './state.js';

/** What stopping a set (or finishing the event) would mark, and what needs a look first. */
export interface EndMarks {
  /** A time, but no finish: did not finish. */
  dnf: Row[];
  /** No times at all: did not start. */
  dns: Row[];
  /** A finish but no start: not marked, but the start needs keying in or recovering. */
  noStart: Row[];
}

/**
 * The boats a set leaves unfinished when it stops: rows with a time but no finish become DNF,
 * rows with no times become DNS. Rows that already have a status, or are locked (their times
 * were copied), are left alone. Without a finish column nothing is marked.
 */
export function endMarks(r: Replay, rows: readonly Row[]): EndMarks {
  const out: EndMarks = { dnf: [], dns: [], noStart: [] };
  if (!r.finish) return out;
  const timed = r.columns.filter((c) => c.role !== 'ignored');
  for (const row of rows) {
    if (row.locked || row.status) continue;
    const fin = !!r.cell(row.id, r.finish.id);
    const any = timed.some((c) => r.cell(row.id, c.id));
    if (!any) out.dns.push(row);
    else if (!fin) out.dnf.push(row);
    else if (r.start && !r.cell(row.id, r.start.id)) out.noStart.push(row);
  }
  return out;
}
