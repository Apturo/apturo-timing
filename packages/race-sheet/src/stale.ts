import type { Action, LogEntry } from './actions.js';
import { type Crossing, type Replay, replay, type SheetImpulse } from './replay.js';
import { foldLog } from './state.js';

/**
 * An optimistic lock for several people on one race sheet.
 *
 * A change says what someone meant ("put this time on bib 12"), made from what
 * their screen showed. If someone else changed the same times or boats a moment
 * before (after the last change that screen had seen), the change is refused
 * instead of silently overwriting theirs; the screen updates from the live
 * stream and they can look and try again.
 *
 * Only other people's changes count: your own earlier changes still on their
 * way don't. Impulses arriving meanwhile don't either (both sides of the
 * comparison use the same impulses), so new times landing never block a change;
 * a time someone else keyed in does, since keying in is a person's change.
 */

type Base = Exclude<Action, { type: 'many' }>;
const parts = (a: Action): Base[] => (a.type === 'many' ? a.actions : [a]);

/** A cell a change is about that isn't named by the change itself (e.g. where a time will be keyed in). */
export interface StaleCell {
  row: string;
  col: string;
}

export interface StaleCheck {
  /** The newest action the person's screen had when they made the change. */
  seenSeq: string;
  /** Whether a log entry is the same person's (their own changes never conflict). */
  mine: (e: LogEntry) => boolean;
  cells?: StaleCell[];
}

export interface StaleResult {
  /** What someone else changed that this change is about, in words, e.g. "bib 12's Finish". */
  changed: string[];
  /** Who changed them. */
  by: string[];
}

/** The times, rows and cells a change is about. */
function footprint(action: Action | null, log: readonly LogEntry[], depth = 0) {
  const seqs = new Set<string>(), rows = new Set<string>(), rowCells = new Set<string>(), cells: StaleCell[] = [];
  const pinRows = new Map<string, string>();
  for (const a of action ? parts(action) : []) {
    switch (a.type) {
      case 'pin': for (const q of a.seqs) { seqs.add(q); pinRows.set(q, a.row); } break;
      case 'void': case 'unpin': for (const q of a.seqs) seqs.add(q); break;
      case 'keep': for (const p of a.pins) for (const q of p.seqs) seqs.add(q); break;
      case 'choose': seqs.add(a.key); break;
      case 'rows.lock':
        for (const p of a.pins) for (const q of p.seqs) seqs.add(q);
        for (const r of a.rowIds) { rows.add(r); rowCells.add(r); }
        break;
      case 'rows.remove': for (const r of a.rowIds) { rows.add(r); rowCells.add(r); } break;
      case 'row.update': case 'row.move': case 'row.unlock': rows.add(a.rowId); break;
      case 'cell.clear': cells.push({ row: a.row, col: a.pt }); break;
      case 'undo': {
        const target = log.find((e) => e.seq === a.target);
        if (target && depth < 50) {
          const f = footprint(target.action, log, depth + 1);
          f.seqs.forEach((q) => seqs.add(q)); f.rows.forEach((r) => rows.add(r)); f.rowCells.forEach((r) => rowCells.add(r));
          cells.push(...f.cells); f.pinRows.forEach((r, q) => pinRows.set(q, r));
        }
        break;
      }
      default: break;
    }
  }
  return { seqs, rows, rowCells, cells, pinRows };
}

const bySeq = (R: Replay) => {
  const m = new Map<string, Crossing>();
  for (const g of R.crossings) for (const i of g.imps) m.set(i.seq, g);
  return m;
};
const where = (R: Replay, g: Crossing | undefined) => {
  if (!g) return 'none';
  const p = R.placement.get(g.key);
  return !p ? 'none' : 'row' in p ? `row:${p.row}` : `tray:${p.tray}`;
};
const rowFields = (R: Replay, id: string) => {
  const r = R.rows.find((x) => x.id === id);
  return r ? JSON.stringify([r.bib, r.name, r.sched, r.label, r.status, r.locked, R.rows.indexOf(r)]) : 'gone';
};
const occupants = (R: Replay, row: string) => R.columns.map((c) => R.cell(row, c.id)?.key ?? '').join('|');

/**
 * What someone else changed since `seenSeq` that `action` (and any extra
 * `cells`) is about. Empty when it's safe to go ahead.
 */
export function staleChange(log: readonly LogEntry[], imps: readonly SheetImpulse[], action: Action | null, check: StaleCheck): StaleResult {
  const seen = BigInt(check.seenSeq);
  const others = log.filter((e) => BigInt(e.seq) > seen && !check.mine(e));
  const none: StaleResult = { changed: [], by: [] };
  if (!others.length) return none;
  const f = footprint(action, log);
  const cells = [...f.cells, ...(check.cells ?? [])];
  if (!f.seqs.size && !f.rows.size && !cells.length) return none;

  const skip = new Set(others.map((e) => e.seq));
  const before = foldLog(log.filter((e) => !skip.has(e.seq)));
  // A time someone else keyed in is their change too, not an impulse arriving: leave it out of "before".
  const theirKeyed = new Set(others.flatMap((e) => parts(e.action)).flatMap((a) => (a.type === 'pin' ? a.seqs : [])));
  const impsBefore = imps.filter((i) => !(theirKeyed.has(i.seq) && i.flags.includes('keyed')));
  const now = foldLog(log);
  /** What changed, keyed by cell (row|column), row or time, so one change is listed once. */
  const changed = new Map<string, string>();
  const add = (k: string, text: string) => { if (!changed.has(k)) changed.set(k, text); };
  const ids = new Set([...before.sets.map((s) => s.id), ...now.sets.map((s) => s.id)]);
  for (const setId of ids) {
    const inNow = now.sets.some((s) => s.id === setId), inBefore = before.sets.some((s) => s.id === setId);
    const A = inBefore ? replay(before, setId, impsBefore) : null;
    const B = inNow ? replay(now, setId, imps) : null;
    const R = B ?? A!;
    const bib = (row: string) => (B?.rows.find((r) => r.id === row) ?? A?.rows.find((r) => r.id === row))?.bib ?? '?';
    const colName = (col: string) => R.columns.find((c) => c.id === col)?.name ?? 'time';
    const mA = A ? bySeq(A) : new Map<string, Crossing>(), mB = B ? bySeq(B) : new Map<string, Crossing>();

    for (const q of f.seqs) {
      const ga = mA.get(q), gb = mB.get(q);
      if (!ga && !gb) continue;
      if ((A ? where(A, ga) : 'none') !== (B ? where(B, gb) : 'none')) {
        const g = (gb ?? ga)!;
        const pa = A && ga ? A.placement.get(ga.key) : undefined, pb = B && gb ? B.placement.get(gb.key) : undefined;
        const row = pb && 'row' in pb ? pb.row : pa && 'row' in pa ? pa.row : null;
        if (row) add(`${row}|${g.column.id}`, `bib ${bib(row)}'s ${g.column.name} (${g.time.text})`);
        else add(`seq:${q}`, `the ${g.column.name} time ${g.time.text}`);
      }
      // Where it's going: has someone else just changed that cell?
      const target = f.pinRows.get(q), g = gb ?? ga;
      if (target && g) cells.push({ row: target, col: g.column.id });
    }
    for (const row of f.rows) {
      if (!R.rows.some((r) => r.id === row) && !(A?.rows.some((r) => r.id === row))) continue;
      if ((A ? rowFields(A, row) : 'gone') !== (B ? rowFields(B, row) : 'gone')) add(`row:${row}`, `bib ${bib(row)}`);
      else if (f.rowCells.has(row) && (A ? occupants(A, row) : '') !== (B ? occupants(B, row) : '')
        && ![...changed.keys()].some((k) => k.startsWith(`${row}|`))) add(`row:${row}`, `bib ${bib(row)}'s times`);
    }
    for (const c of cells) {
      if (!R.rows.some((r) => r.id === c.row)) continue;
      const a = A?.cell(c.row, c.col)?.key ?? '', b = B?.cell(c.row, c.col)?.key ?? '';
      if (a !== b) add(`${c.row}|${c.col}`, `bib ${bib(c.row)}'s ${colName(c.col)}`);
    }
  }
  if (!changed.size) return none;
  return { changed: [...changed.values()], by: [...new Set(others.map((e) => e.actor))] };
}

/** The message for someone whose change was refused. */
export function staleMessage(r: StaleResult, copying = false): string {
  const list = r.changed.slice(0, 3).join(', ') + (r.changed.length > 3 ? ` and ${r.changed.length - 3} more` : '');
  const who = r.by.length === 1 ? r.by[0]! : r.by.length === 2 ? `${r.by[0]} and ${r.by[1]}` : 'Someone else';
  return copying
    ? `${who} changed ${list} while you were copying, so what you copied may be out of date. Check it and copy again.`
    : `${who} changed ${list} a moment ago. Check it and try again.`;
}
