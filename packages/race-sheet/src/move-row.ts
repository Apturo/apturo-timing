import type { Action, LogEntry } from './actions.js';
import { replay, type SheetImpulse } from './replay.js';
import { foldLog } from './state.js';

/**
 * Moving a boat in the start order (dragging its row, or Move row up/down), for when a
 * competitor is held up and goes out of order.
 *
 * Automatic times follow the row order, so on its own a move would re-flow every automatic
 * time below it: drag bib 30 above boats that have already finished and each of their start
 * times would shift a row. So the move keeps every time already on the sheet with the boat it's
 * on, by pinning the ones that would otherwise change rows; only times still to come follow the
 * new order. Sent as one batch, so one Undo reverses it all.
 *
 * `delta` is in places within the set's whole start list (hidden rows count).
 */
export function moveRowActions(log: readonly LogEntry[], imps: readonly SheetImpulse[], setId: string, rowId: string, delta: number): Action[] {
  const move: Action = { type: 'row.move', setId, rowId, delta };
  let top = log.reduce((m, e) => (BigInt(e.seq) > m ? BigInt(e.seq) : m), 0n);
  const entry = (action: Action): LogEntry => ({ seq: String(++top), actor: '', at: '', action });
  const rowOf = (R: ReturnType<typeof replay>, key: string) => {
    const p = R.placement.get(key);
    return p && 'row' in p ? p.row : null;
  };

  const before = replay(foldLog(log), setId, imps);
  const pins = new Map<string, Action>();
  // Pinning one time can move another (it now has that cell), so repeat until nothing else moves.
  for (let round = 0; round < 100; round++) {
    const after = replay(foldLog([...log, ...[...pins.values(), move].map(entry)]), setId, imps);
    let more = false;
    for (const [key, p] of before.placement) {
      if (!('row' in p) || pins.has(key) || rowOf(after, key) === p.row) continue;
      pins.set(key, { type: 'pin', seqs: before.byKey.get(key)!.imps.map((m) => m.seq), row: p.row });
      more = true;
    }
    if (!more) break;
  }
  return [...pins.values(), move];
}
