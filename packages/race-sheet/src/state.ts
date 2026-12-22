import type { Action, Column, LogEntry, RowStatus } from './actions.js';

export interface Row {
  id: string;
  bib: string;
  /** Competitor's name ('' if none). Can be changed even on a locked row. */
  name: string;
  sched: string;
  label: string;
  status: RowStatus;
  locked: boolean;
  /** Locked because its time was copied (auto-hide uses this). */
  copied: boolean;
}

export interface Pointer {
  pt: string;
  row: string;
  afterSeq: bigint;
}

/** From afterSeq on, a column is paused (on) or receiving again. */
export interface Hold {
  pt: string;
  on: boolean;
  afterSeq: bigint;
}

export interface RunSet {
  id: string;
  name: string;
  rows: Row[];
  pointers: Pointer[];
  holds: Hold[];
  /** Cleared cells (`${rowId}|${columnId}`): no automatic time lands in them. */
  cleared: Set<string>;
}

export interface Swap {
  from: string;
  to: string;
  upTo: bigint;
}

/** From afterSeq on, impulses go to setId (null = stopped). */
export interface LivePeriod {
  afterSeq: bigint;
  setId: string | null;
}

export interface SheetState {
  sets: RunSet[];
  /** Explicit column layout, or null until the operator first changes it. */
  columns: Column[] | null;
  live: LivePeriod[];
  /** Impulse seq -> row id it is pinned to. */
  pins: Map<string, string>;
  /** Seqs whose pin is only a keep (held in place by the ledger, not placed by a person). */
  kept: Set<string>;
  voids: Set<string>;
  /** Crossing key -> channel key (uploaderId/channel) chosen by the operator. */
  choice: Map<string, string>;
  /** Ledger uploaders feeding this event; empty = all. */
  uploaders: string[];
  /** Uploaders swapped out: their impulses up to upTo count as the spare's (to). In order. */
  swaps: Swap[];
  finished: boolean;
  autoHide: boolean;
  keep: number;
}

export const emptyState = (): SheetState => ({
  sets: [], columns: null, live: [], pins: new Map(), kept: new Set(), voids: new Set(), choice: new Map(), uploaders: [], swaps: [], finished: false, autoHide: false, keep: 3,
});

/** The set that is live now, if any. */
export function liveSetId(s: SheetState): string | null {
  return s.live.at(-1)?.setId ?? null;
}

/**
 * Making a set live, stopping, finishing and reopening are never undone:
 * they decide where impulses went, so reversing them later would move times
 * between sets. The operator makes another set live (or reopens) instead.
 */
export function isUndoable(a: Action): boolean {
  return a.type !== 'live' && a.type !== 'status';
}

/**
 * Which log entries are in effect. Walks backwards so that an undo that has
 * itself been undone no longer cancels its target.
 */
export function activeEntries(log: readonly LogEntry[]): Set<string> {
  const undone = new Set<string>();
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i]!;
    if (undone.has(e.seq)) continue;
    if (e.action.type === 'undo') undone.add(e.action.target);
  }
  for (const e of log) if (!isUndoable(e.action)) undone.delete(e.seq);
  return new Set(log.filter((e) => !undone.has(e.seq)).map((e) => e.seq));
}

/**
 * The latest action by `actor` that undo would reverse (skips undos and
 * already-undone actions). `actor` is a name, or a test for whose actions
 * count as yours (e.g. by account, so changes your AI assistant made count).
 */
export function lastUndoable(log: readonly LogEntry[], actor?: string | ((e: LogEntry) => boolean)): LogEntry | null {
  const active = activeEntries(log);
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i]!;
    if (!active.has(e.seq) || e.action.type === 'undo' || !isUndoable(e.action)) continue;
    if (typeof actor === 'string' ? e.actor !== actor : actor && !actor(e)) continue;
    return e;
  }
  return null;
}

/**
 * An impulse as the sheet sees it after any swaps: one from a swapped-out
 * uploader, from before the swap, counts as the spare's.
 */
export function swapped<T extends { seq: string; uploaderId: string; keyed?: unknown }>(s: SheetState, imp: T): T {
  if (imp.keyed || !s.swaps.length) return imp;
  let u = imp.uploaderId;
  const seq = BigInt(imp.seq);
  for (const w of s.swaps) if (w.from === u && seq <= w.upTo) u = w.to;
  return u === imp.uploaderId ? imp : { ...imp, uploaderId: u };
}

/** Whether an impulse belongs to this event's uploaders (keyed-in times always do). */
export function fromEventUploader(s: SheetState, imp: { uploaderId: string; keyed?: unknown }): boolean {
  return !!imp.keyed || !s.uploaders.length || s.uploaders.includes(imp.uploaderId);
}

/** Fold the log into the current state. Actions that refer to missing sets or rows do nothing. */
export function foldLog(log: readonly LogEntry[]): SheetState {
  const active = activeEntries(log);
  const s = emptyState();
  for (const e of [...log].sort((a, b) => cmpSeq(a.seq, b.seq))) {
    if (active.has(e.seq)) apply(s, e.action);
  }
  return s;
}

export function cmpSeq(a: string, b: string): number {
  const x = BigInt(a), y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

const newRow = (r: { id: string; bib: string; name?: string; sched?: string; label?: string }): Row => ({
  id: r.id, bib: r.bib, name: r.name ?? '', sched: r.sched ?? '', label: r.label ?? '', status: '', locked: false, copied: false,
});

function apply(s: SheetState, a: Action): void {
  const set = 'setId' in a && a.setId ? s.sets.find((x) => x.id === a.setId) : undefined;
  switch (a.type) {
    case 'set.add':
      if (!s.sets.some((x) => x.id === a.setId)) s.sets.push({ id: a.setId, name: a.name, rows: a.rows.map(newRow), pointers: [], holds: [], cleared: new Set() });
      return;
    case 'set.rename':
      if (set) set.name = a.name;
      return;
    case 'set.delete':
      s.sets = s.sets.filter((x) => x.id !== a.setId);
      return;
    case 'rows.add': {
      if (!set) return;
      const have = new Set(set.rows.map((r) => r.id));
      const rows = a.rows.filter((r) => !have.has(r.id)).map(newRow);
      const at = a.at === null ? set.rows.length : Math.min(a.at, set.rows.length);
      set.rows.splice(at, 0, ...rows);
      return;
    }
    case 'rows.remove': {
      if (!set) return;
      const gone = new Set(a.rowIds);
      set.rows = set.rows.filter((r) => !gone.has(r.id) || r.locked);
      return;
    }
    case 'row.update': {
      const r = set?.rows.find((x) => x.id === a.rowId);
      // A name never affects timing, so it can be corrected on a locked row too.
      if (r && !r.locked) Object.assign(r, a.patch);
      else if (r && a.patch.name !== undefined) r.name = a.patch.name;
      return;
    }
    case 'row.move': {
      if (!set) return;
      const i = set.rows.findIndex((x) => x.id === a.rowId);
      if (i < 0) return;
      const j = Math.max(0, Math.min(set.rows.length - 1, i + a.delta));
      const [r] = set.rows.splice(i, 1);
      set.rows.splice(j, 0, r!);
      return;
    }
    case 'rows.lock': {
      if (!set) return;
      for (const p of a.pins) for (const q of p.seqs) { s.pins.set(q, p.row); s.kept.delete(q); s.voids.delete(q); }
      const ids = new Set(a.rowIds);
      for (const r of set.rows) if (ids.has(r.id)) { r.locked = true; if (a.copied) r.copied = true; }
      return;
    }
    case 'row.unlock': {
      const r = set?.rows.find((x) => x.id === a.rowId);
      if (r) { r.locked = false; r.copied = false; }
      return;
    }
    case 'live':
      s.live.push({ afterSeq: BigInt(a.afterSeq), setId: a.setId && s.sets.some((x) => x.id === a.setId) ? a.setId : null });
      return;
    case 'pointer':
      set?.pointers.push({ pt: a.pt, row: a.row, afterSeq: BigInt(a.afterSeq) });
      return;
    case 'cell.clear':
      if (a.on) set?.cleared.add(`${a.row}|${a.pt}`); else set?.cleared.delete(`${a.row}|${a.pt}`);
      return;
    case 'hold':
      set?.holds.push({ pt: a.pt, on: a.on, afterSeq: BigInt(a.afterSeq) });
      return;
    case 'pin':
      for (const q of a.seqs) { s.pins.set(q, a.row); s.kept.delete(q); s.voids.delete(q); }
      return;
    case 'unpin':
      for (const q of a.seqs) { s.pins.delete(q); s.kept.delete(q); }
      return;
    case 'keep':
      keep(s, a.pins);
      return;
    case 'void':
      for (const q of a.seqs) s.voids.add(q);
      return;
    case 'choose':
      s.choice.set(a.key, a.channel);
      return;
    case 'columns':
      s.columns = a.columns.map((c) => ({ ...c, channels: [...c.channels] }));
      return;
    case 'uploaders':
      s.uploaders = [...a.uploaderIds];
      return;
    case 'swap': {
      if (a.from === a.to) return;
      s.uploaders = [...new Set(s.uploaders.map((u) => (u === a.from ? a.to : u)))];
      if (!s.uploaders.includes(a.to)) s.uploaders.push(a.to);
      if (s.columns) {
        const taken = new Set<string>();
        for (const c of s.columns) {
          c.channels = c.channels.map((h) => (h.uploaderId === a.from ? { ...h, uploaderId: a.to } : h))
            .filter((h) => { const k = `${h.uploaderId}/${h.channel}`; if (taken.has(k)) return false; taken.add(k); return true; });
        }
      }
      for (const [k, v] of s.choice) if (v.startsWith(a.from + '/')) s.choice.set(k, a.to + v.slice(a.from.length));
      s.swaps.push({ from: a.from, to: a.to, upTo: BigInt(a.afterSeq) });
      return;
    }
    case 'status':
      s.finished = a.finished;
      return;
    case 'settings':
      if (a.autoHide !== undefined) s.autoHide = a.autoHide;
      if (a.keep !== undefined) s.keep = a.keep;
      return;
    case 'many':
      for (const x of a.actions) apply(s, x);
      return;
    case 'undo':
      // The reversal itself is in activeEntries; this holds the times it would have moved.
      keep(s, a.keep ?? []);
      return;
  }
}

function keep(s: SheetState, pins: readonly { seqs: string[]; row: string }[]): void {
  for (const p of pins) for (const q of p.seqs) { s.pins.set(q, p.row); s.kept.add(q); }
}
