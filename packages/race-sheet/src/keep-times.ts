import type { Action, LogEntry } from './actions.js';
import { chanKey, type Crossing, replay, type SheetColumn, type SheetImpulse } from './replay.js';
import { foldLog } from './state.js';

/**
 * Every time stays where it landed.
 *
 * The sheet isn't stored: it's worked out again from every impulse and every action, and a time
 * nobody placed by hand goes on "the next waiting boat". So on its own, a change earlier in the
 * list (a boat marked DNS, a start cleared, a row inserted, an undo) would slide later times onto
 * other boats. The only things that should put a time in a cell are an impulse arriving and a
 * person (moving, keying in, recovering or clearing a time), so the ledger runs every change
 * through keepTimes: any time already on a boat that the change would move to another boat, or
 * off the sheet, is held where it is with a `keep`, sent with the change so one Undo reverses both.
 *
 * Times the change is about are free to move: the ones it pins or voids (or, for an undo, the
 * ones the undone action pinned or voided), and a column's times when its role, channels or
 * visibility change. Times not on any boat yet can still land, by the usual rules.
 */

type Base = Exclude<Action, { type: 'many' }>;
const parts = (a: Action): Base[] => (a.type === 'many' ? a.actions : [a]);

/** Can't move a time already on a boat: stamped to apply from the next impulse on, or nothing to do with times. */
const STAMPED = new Set(['live', 'pointer', 'hold', 'status', 'swap']);
const harmless = (a: Base) => a.type === 'set.add' || a.type === 'set.rename' || a.type === 'settings' || a.type === 'set.delete'
  || a.type === 'keep' || (a.type === 'row.update' && a.patch.status === undefined);

/** Whether a change could move a time already on the sheet (so keepTimes needs the impulses). */
export function canMoveTimes(action: Action): boolean {
  if (action.type === 'undo') return true;
  return !STAMPED.has(action.type) && !parts(action).every(harmless);
}

/** Impulses a change puts somewhere on purpose (for an undo: those of the action it reverses). */
function explicitSeqs(action: Action, log: readonly LogEntry[], depth = 0): Set<string> {
  if (action.type === 'undo') {
    const target = log.find((e) => e.seq === action.target);
    return target && depth < 100 ? explicitSeqs(target.action, log, depth + 1) : new Set();
  }
  const out = new Set<string>();
  for (const p of parts(action)) if (p.type === 'pin' || p.type === 'void') for (const q of p.seqs) out.add(q);
  return out;
}

const sameColumn = (a: SheetColumn, b: SheetColumn) =>
  a.role === b.role && a.hidden === b.hidden && a.channels.map(chanKey).join(',') === b.channels.map(chanKey).join(',');

/** A time the change would still move, even with keeps: it can't be held (its boat is removed, or another time takes its cell). */
export interface MovedTime {
  setId: string;
  rowId: string;
  bib: string;
  column: string;
  time: string;
}

export interface KeptChange {
  /** The change, with a keep for every time it would have moved. */
  action: Action;
  /** Times that would move anyway. Refuse the change if there are any. */
  moved: MovedTime[];
}

export function keepTimes(log: readonly LogEntry[], imps: readonly SheetImpulse[], action: Action): KeptChange {
  if (!canMoveTimes(action)) return { action, moved: [] };
  let top = log.reduce((m, e) => (BigInt(e.seq) > m ? BigInt(e.seq) : m), 0n);
  const explicit = explicitSeqs(action, log);
  const now = foldLog(log);
  const before = now.sets.map((s) => replay(now, s.id, imps)).map((R, i) => ({ setId: now.sets[i]!.id, R }));
  const keep = new Map<string, { seqs: string[]; row: string }>();
  const withKeeps = (): Action => {
    const pins = [...keep.values()];
    if (action.type === 'undo') return pins.length ? { ...action, keep: [...(action.keep ?? []), ...pins] } : action;
    return pins.length ? { type: 'many', actions: [...parts(action), { type: 'keep', pins }] } : action;
  };

  let moved: MovedTime[] = [];
  // Holding one time can move another (it now has that cell), so repeat until nothing else moves.
  for (let round = 0; round < 100; round++) {
    const st = foldLog([...log, { seq: String(++top), actor: '', at: '', action: withKeeps() }]);
    let more = false;
    moved = [];
    for (const { setId, R: was } of before) {
      if (!st.sets.some((s) => s.id === setId)) continue; // the set was deleted
      const R = replay(st, setId, imps);
      const bySeq = new Map<string, Crossing>();
      for (const g of R.crossings) for (const m of g.imps) bySeq.set(m.seq, g);
      const colNow = new Map(R.columns.map((c) => [c.id, c]));
      for (const g of was.crossings) {
        const p = was.placement.get(g.key);
        if (!p || !('row' in p) || g.imps.some((m) => explicit.has(m.seq))) continue;
        const a = bySeq.get(g.used.seq);
        // Gone from the set (its uploader taken off the event), or voided along with another.
        if (!a || a.void) continue;
        // Its column was changed: that column's times are placed again by the usual rules.
        const c = colNow.get(g.column.id);
        if (!c || a.column.id !== g.column.id || !sameColumn(c, g.column)) continue;
        const q = R.placement.get(a.key);
        if (q && 'row' in q && q.row === p.row) continue;
        if (keep.has(a.key) || !R.rows.some((r) => r.id === p.row)) {
          moved.push({ setId, rowId: p.row, bib: was.rows.find((r) => r.id === p.row)?.bib ?? '?', column: g.column.name, time: g.time.text });
          continue;
        }
        keep.set(a.key, { seqs: a.imps.map((m) => m.seq), row: p.row });
        more = true;
      }
    }
    if (!more) break;
  }
  return { action: withKeeps(), moved };
}

/** What to tell someone whose change would move times that can't be held. */
export function movedMessage(action: Action, moved: readonly MovedTime[]): string {
  const removed = new Set(parts(action).flatMap((a) => (a.type === 'rows.remove' ? a.rowIds : [])));
  const list = (m: readonly MovedTime[]) => m.slice(0, 4).map((x) => `bib ${x.bib}'s ${x.column} (${x.time})`).join(', ') + (m.length > 4 ? ` and ${m.length - 4} more` : '');
  if (moved.length && moved.every((m) => removed.has(m.rowId))) {
    const bibs = [...new Set(moved.map((m) => m.bib))];
    return `${bibs.length === 1 ? `Bib ${bibs[0]} has` : `Bibs ${bibs.join(', ')} have`} times on the sheet: ${list(moved)}. Move or clear them first, then remove the row.`;
  }
  return `That would move times already on the sheet: ${list(moved)}. Swap, move or clear them yourself instead.`;
}
