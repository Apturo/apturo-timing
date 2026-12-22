import type { Duration } from '@apturo-timing/exact-time';
import type { Row } from './state.js';
import type { PastedRow } from './start-list.js';

/**
 * Bib numbers for start lists. Every row has a bib, but people don't always have them to hand:
 * a list pasted without bibs, or a new set copied from another, is numbered in start order from
 * a first bib, one apart, skipping the bibs that have gone missing.
 */

/**
 * Bibs typed as missing, such as "7, 12, 20-22" (commas or spaces, ranges with - or –), or
 * null if any part isn't a number or range. Blank is none.
 */
export function parseBibList(text: string): Set<number> | null {
  const out = new Set<number>();
  for (const part of text.split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d{1,6})(?:[-–](\d{1,6}))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]), b = Number(m[2] ?? m[1]);
    if (b < a || b - a > 2000) return null;
    for (let n = a; n <= b; n++) out.add(n);
  }
  return out;
}

/** A first bib typed as a whole number (1 or more), or null. */
export function parseFirstBib(text: string): number | null {
  const t = text.trim();
  return /^\d{1,6}$/.test(t) && Number(t) >= 1 ? Number(t) : null;
}

/** `count` bibs from `first` up, one apart, skipping `skip`. */
export function bibSequence(first: number, count: number, skip: ReadonlySet<number> = new Set()): string[] {
  const out: string[] = [];
  for (let n = first; out.length < count; n++) if (!skip.has(n)) out.push(String(n));
  return out;
}

/** The bib after the highest number in a list, or 1: where numbering carries on from. */
export function nextBib(rows: readonly { bib: string }[]): number {
  let max = 0;
  for (const r of rows) if (/^\d{1,6}$/.test(r.bib)) max = Math.max(max, Number(r.bib));
  return max + 1;
}

/**
 * Give pasted rows without a bib one, in start order from `first`, skipping missing bibs and
 * bibs already in the paste (or in `taken`, the rest of the list). Rows with a bib keep it.
 */
export function fillBibs(rows: readonly PastedRow[], first: number, missing: ReadonlySet<number> = new Set(), taken: readonly { bib: string }[] = []): PastedRow[] {
  const skip = new Set(missing);
  for (const r of [...rows, ...taken]) if (/^\d{1,6}$/.test(r.bib)) skip.add(Number(r.bib));
  const fresh = bibSequence(first, rows.filter((r) => !r.bib).length, skip);
  let k = 0;
  return rows.map((r) => (r.bib ? r : { ...r, bib: fresh[k++]! }));
}

export interface BibChange { rowId: string; from: string; to: string }

/**
 * New bibs for a set's rows from row `from` on, in start order, from `first`, skipping missing
 * bibs and the bibs of locked rows. Locked rows keep theirs (their times were copied). A
 * competitor listed more than once (two runs each) keeps one bib: rows that shared a bib share
 * the new one. Rows with no bib (older lists) each get their own.
 */
export function renumber(rows: readonly Row[], from: number, first: number, missing: ReadonlySet<number> = new Set()): BibChange[] {
  const todo = rows.slice(Math.max(0, from)).filter((r) => !r.locked);
  const skip = new Set(missing);
  for (const r of rows) if (r.locked && /^\d{1,6}$/.test(r.bib)) skip.add(Number(r.bib));
  const seen = new Map<string, string>();
  let n = first;
  const take = () => {
    while (skip.has(n)) n++;
    return String(n++);
  };
  const out: BibChange[] = [];
  for (const r of todo) {
    let to = r.bib ? seen.get(r.bib) : undefined;
    if (to === undefined) {
      to = take();
      if (r.bib) seen.set(r.bib, to);
    }
    if (to !== r.bib) out.push({ rowId: r.id, from: r.bib, to });
  }
  return out;
}

/** How a copied start list is ordered. fastestLast is the reverse of the results, as in many finals. */
export type CopyOrder = 'start' | 'fastestFirst' | 'fastestLast';

/**
 * The competitors in a set, for a new set: each bib once (a competitor with two runs counts
 * their best), with their name, in start order or by elapsed time. No start times or run labels
 * are copied. Competitors with no elapsed time (DNS, DNF, no finish) count as slowest: last when
 * the fastest go first, first when the fastest go last, in their start order.
 */
export function copyCompetitors(rows: readonly Row[], elapsedOf: (rowId: string) => Duration | null, order: CopyOrder): PastedRow[] {
  const byBib = new Map<string, { row: PastedRow; best: bigint | null; at: number }>();
  rows.forEach((r, i) => {
    const d = r.status ? null : elapsedOf(r.id);
    const t = d && d.micros >= 0n ? d.micros : null;
    const have = byBib.get(r.bib);
    if (!have) byBib.set(r.bib, { row: { bib: r.bib, name: r.name, sched: '', label: '' }, best: t, at: i });
    else {
      if (!have.row.name && r.name) have.row.name = r.name;
      if (t !== null && (have.best === null || t < have.best)) have.best = t;
    }
  });
  const all = [...byBib.values()];
  if (order === 'start') return all.map((x) => x.row);
  const timed = all.filter((x) => x.best !== null).sort((a, b) => (a.best! < b.best! ? -1 : a.best! > b.best! ? 1 : a.at - b.at));
  const untimed = all.filter((x) => x.best === null);
  return (order === 'fastestFirst' ? [...timed, ...untimed] : [...untimed, ...timed.reverse()]).map((x) => x.row);
}
