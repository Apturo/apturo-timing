import { type Duration, parseTimeOfDay, type TimeOfDay } from '@apturo-timing/exact-time';
import type { Impulse } from '@apturo-timing/ledger-client';
import type { ChannelRef, Column } from './actions.js';
import { fromEventUploader, type Row, type SheetState, swapped } from './state.js';

/** One second: impulses on one column's channels this close together are one crossing. */
export const CROSSING_WINDOW_MICROS = 1_000_000n;

export const chanKey = (c: ChannelRef): string => `${c.uploaderId}/${c.channel}`;

/**
 * A column id for one channel, the same every time and within the ids rule (1 to 64 letters,
 * digits, - or _), so a column the sheet made by itself can be saved when someone edits it.
 * prefix: "auto" for those, "ch" for One column per channel.
 */
export function channelColumnId(prefix: string, c: ChannelRef): string {
  const id = `${prefix}-${c.uploaderId}-${c.channel}`;
  if (id.length <= 64) return id;
  // Too long for the rule (long ids from some other client): a short hash keeps it unique.
  let h = 0x811c9dc5;
  for (const ch of chanKey(c)) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return `${prefix}-${h.toString(16).padStart(8, '0')}-${c.channel}`.slice(0, 64);
}

export const DAY_MICROS = 86_400_000_000n;

/**
 * Turns times of day into points on one running clock that carries on past
 * midnight, so events that run overnight or over several days still order and
 * subtract correctly.
 *
 * Devices report only a time of day. The day is worked out from when the impulse
 * was received: of all the days the time could fall on, it takes the one that
 * keeps it closest to the receive time, measured against the first impulse seen.
 * This needs no time zone, and a constant gap between the device clock and the
 * computer clock doesn't matter. It goes wrong only if an impulse is received
 * more than 12 hours after it happened.
 */
export class Timeline {
  private ref: { tod: bigint; recvMs: number } | null = null;

  /** Where a time of day received at `recvMs` (ms since 1970) sits on the running clock. */
  at(tod: bigint, recvMs: number | null | undefined): bigint {
    if (recvMs === null || recvMs === undefined || !Number.isFinite(recvMs)) return tod;
    if (!this.ref) { this.ref = { tod, recvMs }; return tod; }
    const drift = (recvMs - this.ref.recvMs) * 1000 - Number(tod - this.ref.tod);
    return tod + BigInt(Math.round(drift / Number(DAY_MICROS))) * DAY_MICROS;
  }

  /** The computer-clock moment (ms since 1970) that a point on the running clock matches; now if nothing has been seen yet. */
  wallMs(at: bigint): number {
    return this.ref ? this.ref.recvMs + Number(at - this.ref.tod) / 1000 : Date.now();
  }
}

/** An impulse as the race sheet sees it. */
export interface SheetImpulse {
  seq: string;
  uploaderId: string;
  channel: string;
  time: TimeOfDay;
  /** Position on the running clock (see Timeline); the time of day if not given. */
  at?: bigint;
  flags: string[];
  /** Keyed in by hand on this sheet, for this set and column. */
  keyed?: { setId: string; pointId: string };
  /** Who keyed it in, and what they typed, if keyed. */
  note?: string;
}

/** Metadata the console stores on keyed-in impulses in the ledger. */
export interface KeyedMeta {
  raceSheet: { eventId: string; setId: string; pointId: string; rowId?: string };
  enteredBy?: string;
  typed?: string;
}

/**
 * Keep impulses in seq order. They nearly always arrive in order, so that's a
 * push; keyed-in times can come back from the API before the stream catches up,
 * and those are placed by binary search. (A linear search here made opening an
 * event with tens of thousands of impulses freeze the browser.)
 */
export function insertBySeq<T extends { seq: string }>(list: T[], item: T): void {
  const seq = BigInt(item.seq);
  const last = list.at(-1);
  if (!last || BigInt(last.seq) < seq) { list.push(item); return; }
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (BigInt(list[mid]!.seq) < seq) lo = mid + 1; else hi = mid;
  }
  list.splice(lo, 0, item);
}

/** Position of an impulse on the running clock. */
export const atOf = (m: SheetImpulse): bigint => m.at ?? m.time.micros;

/** Convert a ledger impulse; pass the event's Timeline so times past midnight carry on. */
export function fromLedger(imp: Impulse, timeline?: Timeline): SheetImpulse {
  const meta = imp.meta as Partial<KeyedMeta> | null;
  const rs = meta?.raceSheet;
  const time = parseTimeOfDay(imp.deviceTime);
  return {
    seq: imp.seq,
    uploaderId: imp.uploaderId,
    channel: imp.channel,
    time,
    ...(timeline ? { at: timeline.at(time.micros, Date.parse(imp.deviceReceivedAt ?? imp.receivedAt)) } : {}),
    flags: imp.flags,
    ...(rs && imp.flags.includes('keyed') ? { keyed: { setId: rs.setId, pointId: rs.pointId } } : {}),
    ...(meta?.typed ? { note: `${meta.enteredBy ? meta.enteredBy + ': ' : ''}${meta.typed}` } : {}),
  };
}

export type Kind = 'primary' | 'backup' | 'button' | 'hand';
const KINDS: Kind[] = ['primary', 'backup', 'button'];

/** A column as used in a replay; `auto` marks one added for a channel nobody has set up yet. */
export interface SheetColumn extends Column {
  auto: boolean;
}

export interface Crossing {
  /** The crossing's lowest seq: a stable id for it. */
  key: string;
  column: SheetColumn;
  imps: SheetImpulse[];
  /** The impulse whose time is used. */
  used: SheetImpulse;
  time: TimeOfDay;
  /** Position on the running clock. */
  at: bigint;
  kind: Kind;
  /** The operator chose this channel rather than the priority order. */
  picked: boolean;
  hand: boolean;
  void: boolean;
  /** Every impulse in it was cleared or marked invalid on the device. */
  deviceCleared: boolean;
  pin: string | null;
  /** Its pin is only a keep: held where it landed, not placed by a person. */
  kept: boolean;
}

export type Placement =
  | { row: string; pinned: boolean; kept?: boolean }
  | { tray: 'voided' | 'column off' | 'no row waiting' | 'cleared on device' | 'paused' };

export interface Replay {
  rows: Row[];
  columns: SheetColumn[];
  crossings: Crossing[];
  byKey: Map<string, Crossing>;
  /** `${rowId}|${columnId}` -> crossing. */
  cells: Map<string, Crossing>;
  placement: Map<string, Placement>;
  /** Column id -> index of the row the next impulse will land on (-1: none). */
  next: Map<string, number>;
  /** Rows skipped before the last start. */
  dns: Set<string>;
  /** Columns paused now: their new times land on no boat until someone resumes them. */
  held: Set<string>;
  /** Whether a cell was cleared (× on its time): no automatic time lands in it. */
  cleared(rowId: string, columnId: string): boolean;
  start: SheetColumn | undefined;
  finish: SheetColumn | undefined;
  cell(rowId: string, columnId: string): Crossing | undefined;
  /** Which day of the set a crossing is on: 0 for the first day, 1 for the next... */
  day(g: Crossing): number;
}

const floorDiv = (a: bigint, b: bigint) => (a >= 0n ? a / b : -((-a + b - 1n) / b));

/** Exact time from one crossing to another, across midnight if need be. Negative if `to` is earlier. */
export function span(from: { at: bigint; time: TimeOfDay }, to: { at: bigint; time: TimeOfDay }): Duration {
  return { micros: to.at - from.at, decimals: Math.max(from.time.decimals, to.time.decimals) };
}

export const cellKey = (rowId: string, columnId: string): string => `${rowId}|${columnId}`;

const cmpBig = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

/** The set an impulse belongs to: its own for keyed times, otherwise whichever was live when it arrived. */
export function setOf(imp: SheetImpulse, state: SheetState): string | null {
  if (imp.keyed) return imp.keyed.setId;
  const seq = BigInt(imp.seq);
  let set: string | null = null;
  for (const p of state.live) if (p.afterSeq < seq) set = p.setId;
  return set;
}

/**
 * The operator's columns, plus an automatic one (role ignored) for every
 * channel that has fired but isn't in any column yet, so nothing is hidden.
 */
export function effectiveColumns(state: SheetState, impulses: readonly SheetImpulse[]): SheetColumn[] {
  const cols: SheetColumn[] = (state.columns ?? []).map((c) => ({ ...c, auto: false }));
  const mapped = new Set(cols.flatMap((c) => c.channels.map(chanKey)));
  const seen = new Map<string, ChannelRef>();
  for (const raw of impulses) {
    const m = swapped(state, raw);
    if (m.keyed || !fromEventUploader(state, m)) continue;
    const ref = { uploaderId: m.uploaderId, channel: m.channel };
    const k = chanKey(ref);
    if (!mapped.has(k) && !seen.has(k)) seen.set(k, ref);
  }
  const extra = [...seen.values()].sort((a, b) => a.channel.localeCompare(b.channel, undefined, { numeric: true }) || a.uploaderId.localeCompare(b.uploaderId));
  for (const ref of extra) {
    cols.push({ id: channelColumnId('auto', ref), name: ref.channel, role: 'ignored', channels: [ref], hidden: false, auto: true });
  }
  return cols;
}

/** Group a set's impulses into crossings, column by column. */
export function crossings(state: SheetState, columns: SheetColumn[], impulses: readonly SheetImpulse[]): Crossing[] {
  const colOf = new Map<string, SheetColumn>();
  for (const c of columns) for (const ch of c.channels) colOf.set(chanKey(ch), c);
  const byCol = new Map<string, SheetImpulse[]>();
  for (const m of impulses) {
    const c = m.keyed ? columns.find((x) => x.id === m.keyed!.pointId) : colOf.get(chanKey(m));
    if (!c) continue;
    (byCol.get(c.id) ?? byCol.set(c.id, []).get(c.id)!).push(m);
  }
  const out: Crossing[] = [];
  for (const c of columns) {
    const list = (byCol.get(c.id) ?? []).sort((a, b) => cmpBig(atOf(a), atOf(b)) || cmpBig(BigInt(a.seq), BigInt(b.seq)));
    let g: SheetImpulse[] | null = null, t0 = 0n, gHand = false;
    const groups: SheetImpulse[][] = [];
    for (const m of list) {
      const hand = !!m.keyed;
      if (g && !hand && !gHand && !g.some((x) => x.channel === m.channel && x.uploaderId === m.uploaderId) && atOf(m) - t0 <= CROSSING_WINDOW_MICROS) {
        g.push(m);
      } else {
        g = [m]; t0 = atOf(m); gHand = hand;
        groups.push(g);
      }
    }
    const rank = (m: SheetImpulse) => {
      const i = c.channels.findIndex((ch) => ch.uploaderId === m.uploaderId && ch.channel === m.channel);
      return i < 0 ? 99 : i;
    };
    for (const imps of groups) {
      const key = imps.map((m) => BigInt(m.seq)).reduce((a, b) => (b < a ? b : a)).toString();
      const hand = !!imps[0]!.keyed;
      const want = state.choice.get(key);
      const ranked = [...imps].sort((a, b) => rank(a) - rank(b));
      const chosen = (want && imps.find((m) => chanKey(m) === want)) || ranked[0]!;
      const pinSeq = imps.find((m) => state.pins.has(m.seq))?.seq;
      const pinned = pinSeq === undefined ? null : state.pins.get(pinSeq)!;
      out.push({
        key, column: c, imps, used: chosen, time: chosen.time, at: atOf(chosen),
        kind: hand ? 'hand' : KINDS[Math.min(rank(chosen), 2)] ?? 'button',
        picked: !!want && chanKey(chosen) === want,
        hand,
        void: imps.some((m) => state.voids.has(m.seq)),
        deviceCleared: imps.every((m) => m.flags.includes('cleared') || m.flags.includes('invalid')),
        pin: pinned,
        kept: pinSeq !== undefined && state.kept.has(pinSeq),
      });
    }
  }
  return out;
}

/** What the placement rule needs to know about a set's boats and cells. */
export interface PlacementView {
  /** The set's boats in start order. */
  readonly rows: readonly Row[];
  /** Whether the cell has a time. */
  has(rowId: string, columnId: string): boolean;
  /** Whether the cell was cleared (× on its time): no automatic time lands in it. */
  cleared(rowId: string, columnId: string): boolean;
  /** The boat's start on the running clock, if it has one. */
  startAt(rowId: string): bigint | undefined;
  /** Whether the boat has a finish time. */
  finished(rowId: string): boolean;
  /** Index of the boat with the latest-placed start so far (-1: none). */
  readonly lastStart: number;
}

/**
 * Which boat the next time in a column goes on: the race sheet's placement rule, shared by the
 * ledger console's replay and the slalom app's placer. Returns the row index, or -1 for none.
 *
 * - A marker a person moved (`marker`, a row id) wins if that boat can still take a time there.
 * - A start goes on the first boat after the last start that has no start yet.
 * - A split or finish goes on the earliest boat that started before `t` (no later than `t` with
 *   `asOf`, used for showing the markers) and has no time in that column; a split never goes on
 *   a boat that has finished.
 * - Locked boats, boats marked DNS/DNF and cleared cells never take automatic times.
 */
export function nextRow(
  v: PlacementView,
  column: Pick<Column, 'id' | 'role'>,
  t: bigint | null,
  opts: { asOf?: boolean; marker?: string } = {},
): number {
  const { rows } = v;
  const c = column.id;
  if (opts.marker !== undefined) {
    const i = rows.findIndex((r) => r.id === opts.marker);
    if (i >= 0 && !rows[i]!.locked && !v.has(opts.marker, c)) return i;
  }
  if (column.role === 'start') {
    for (let i = v.lastStart + 1; i < rows.length; i++) {
      const r = rows[i]!;
      if (r.status || r.locked || v.cleared(r.id, c)) continue;
      if (!v.has(r.id, c)) return i;
    }
    return -1;
  }
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.status || r.locked || v.has(r.id, c) || v.cleared(r.id, c)) continue;
    const s = v.startAt(r.id);
    if (s === undefined) continue;
    if (column.role === 'split' && v.finished(r.id)) continue;
    if (t !== null && (opts.asOf ? s > t : s >= t)) continue;
    return i;
  }
  return -1;
}

/**
 * Place a set's crossings on its rows. Pinned crossings go first; the rest
 * fill the next waiting row in arrival order, following any pointers the
 * operator set ("the next start goes on bib 15").
 *
 * - A start goes on the first row after the last start that has no start yet.
 * - A split or finish goes on the earliest row that has started before it,
 *   has no time in that column, and (for splits) hasn't finished.
 * - Locked rows and rows marked DNS/DNF never take automatic times.
 */
export function replay(state: SheetState, setId: string, impulses: readonly SheetImpulse[]): Replay {
  const allImpulses = state.swaps.length ? impulses.map((m) => swapped(state, m)) : impulses;
  const set = state.sets.find((s) => s.id === setId);
  const rows = set?.rows ?? [];
  const mine = allImpulses.filter((m) => fromEventUploader(state, m) && setOf(m, state) === setId);
  const columns = effectiveColumns(state, allImpulses);
  const G = crossings(state, columns, mine);
  const byKey = new Map(G.map((g) => [g.key, g]));
  const cells = new Map<string, Crossing>();
  const placement = new Map<string, Placement>();
  const ridx = new Map(rows.map((r, i) => [r.id, i]));
  const off = (c: SheetColumn) => c.hidden || c.role === 'ignored';
  const start = columns.find((c) => c.role === 'start' && !c.hidden);
  const finishes = columns.filter((c) => c.role === 'finish' && !c.hidden);

  for (const g of G) {
    if (g.void) { placement.set(g.key, { tray: 'voided' }); continue; }
    if (off(g.column)) { placement.set(g.key, { tray: 'column off' }); continue; }
    if (g.pin !== null && ridx.has(g.pin) && !cells.has(cellKey(g.pin, g.column.id))) {
      cells.set(cellKey(g.pin, g.column.id), g);
      placement.set(g.key, g.kept ? { row: g.pin, pinned: true, kept: true } : { row: g.pin, pinned: true });
    } else if (g.deviceCleared) {
      placement.set(g.key, { tray: 'cleared on device' });
    }
  }

  const cleared = set?.cleared ?? new Set<string>();
  const over = new Map<string, string>();
  const ptrs = [...(set?.pointers ?? [])].sort((a, b) => cmpBig(a.afterSeq, b.afterSeq));
  let pi = 0, lastStart = -1;
  const view: PlacementView = {
    rows,
    has: (rowId, columnId) => cells.has(cellKey(rowId, columnId)),
    cleared: (rowId, columnId) => cleared.has(cellKey(rowId, columnId)),
    startAt: (rowId) => (start ? cells.get(cellKey(rowId, start.id))?.at : undefined),
    finished: (rowId) => finishes.some((f) => cells.has(cellKey(rowId, f.id))),
    get lastStart() { return lastStart; },
  };
  // A marker someone moved is used once, by the next time in its column.
  const target = (c: SheetColumn, t: bigint | null, asOf = false): number => {
    const o = over.get(c.id);
    over.delete(c.id);
    return nextRow(view, c, t, { asOf, marker: o });
  };

  // Paused columns (hold): from each hold's afterSeq on, until it's resumed.
  const hs = [...(set?.holds ?? [])].sort((a, b) => cmpBig(a.afterSeq, b.afterSeq));
  const held = new Set<string>();
  let hi = 0;
  const holdUpTo = (seq: bigint | null) => {
    for (; hi < hs.length && (seq === null || hs[hi]!.afterSeq < seq); hi++) {
      if (hs[hi]!.on) held.add(hs[hi]!.pt); else held.delete(hs[hi]!.pt);
    }
  };

  for (const g of [...G].sort((a, b) => cmpBig(BigInt(a.key), BigInt(b.key)))) {
    while (pi < ptrs.length && ptrs[pi]!.afterSeq < BigInt(g.key)) { over.set(ptrs[pi]!.pt, ptrs[pi]!.row); pi++; }
    holdUpTo(BigInt(g.key));
    const done = placement.get(g.key);
    if (done) {
      // A start the ledger held where it landed (a keep) counts as the last start so far, as it did
      // when it was automatic, so the next start doesn't drop back into an earlier boat's empty
      // cell. One a person pinned doesn't: drag a held-up boat up and the next start is its.
      if ('row' in done && done.kept && g.column.role === 'start') lastStart = Math.max(lastStart, ridx.get(done.row) ?? -1);
      continue;
    }
    if (held.has(g.column.id)) { placement.set(g.key, { tray: 'paused' }); continue; }
    const i = target(g.column, g.at);
    if (i < 0) { placement.set(g.key, { tray: 'no row waiting' }); continue; }
    cells.set(cellKey(rows[i]!.id, g.column.id), g);
    placement.set(g.key, { row: rows[i]!.id, pinned: false });
    if (g.column.role === 'start') lastStart = Math.max(lastStart, i);
  }
  while (pi < ptrs.length) { over.set(ptrs[pi]!.pt, ptrs[pi]!.row); pi++; }
  holdUpTo(null);

  // The markers must show where the next impulse will really land. It will be no
  // earlier than the most recent arrival in this set, so a boat whose start is
  // later than that (a start list carried over from another day, say) can't take it.
  let latest: bigint | null = null, latestSeq = -1n;
  for (const g of G) {
    if (g.hand) continue;
    for (const m of g.imps) if (BigInt(m.seq) > latestSeq) { latestSeq = BigInt(m.seq); latest = atOf(m); }
  }
  const next = new Map<string, number>();
  for (const c of columns) if (!off(c)) next.set(c.id, target(c, latest, true));

  const dns = new Set<string>();
  if (start) {
    let last = -1;
    rows.forEach((r, i) => { if (cells.has(cellKey(r.id, start.id))) last = i; });
    rows.forEach((r, i) => { if (i < last && !r.status && !cells.has(cellKey(r.id, start.id)) && !cleared.has(cellKey(r.id, start.id))) dns.add(r.id); });
  }

  // Days counted from the set's first day, for showing "+1d" on times past midnight.
  let first: bigint | null = null;
  for (const g of G) { const d = floorDiv(g.at, DAY_MICROS); if (first === null || d < first) first = d; }

  return {
    rows, columns, crossings: G, byKey, cells, placement, next, dns, held, start, finish: finishes[0],
    cleared: (rowId, columnId) => cleared.has(cellKey(rowId, columnId)),
    cell: (rowId, columnId) => cells.get(cellKey(rowId, columnId)),
    day: (g) => (first === null ? 0 : Number(floorDiv(g.at, DAY_MICROS) - first)),
  };
}

/** How far back boatsOnCourse looks for boats still out when a set goes live. */
export const ON_COURSE_WINDOW_MICROS = 15n * 60_000_000n;

/**
 * Boats that seem to be on the course when the live set went live: of the
 * starts in the 15 minutes before it, as many as there were fewer finishes
 * after the first of them, latest first in time order. Their split and finish
 * times may still arrive, and would land on the first rows of the new set.
 * Only a hint for the operator: it counts rather than matching each finish to
 * its boat, so a stray start (a beam test, say) can't hold on to a finish
 * and make every later boat look unfinished.
 */
export function boatsOnCourse(state: SheetState, impulses: readonly SheetImpulse[]): Crossing[] {
  const period = state.live.at(-1);
  if (!period?.setId) return [];
  const cols = effectiveColumns(state, impulses);
  const start = cols.find((c) => c.role === 'start' && !c.hidden);
  const finish = cols.find((c) => c.role === 'finish' && !c.hidden);
  if (!start || !finish) return [];
  const before = impulses
    .filter((m) => !m.keyed && BigInt(m.seq) <= period.afterSeq)
    .map((m) => swapped(state, m))
    .filter((m) => fromEventUploader(state, m));
  const G = crossings(state, [start, finish], before).filter((g) => !g.void);
  if (!G.length) return [];
  const newest = G.reduce((a, g) => (g.at > a ? g.at : a), G[0]!.at);
  const starts = G.filter((g) => g.column.id === start.id && g.at >= newest - ON_COURSE_WINDOW_MICROS).sort((a, b) => cmpBig(a.at, b.at));
  if (!starts.length) return [];
  const finishes = G.filter((g) => g.column.id === finish.id && g.at > starts[0]!.at).length;
  return finishes >= starts.length ? [] : starts.slice(finishes);
}

/** Elapsed time for a row (finish - start), or null if either is missing. Negative means finish before start. */
export function elapsed(r: Replay, rowId: string): Duration | null {
  if (!r.start || !r.finish) return null;
  const s = r.cell(rowId, r.start.id), f = r.cell(rowId, r.finish.id);
  return s && f ? span(s, f) : null;
}

export interface CellWarning {
  /** missed: empty, but a later column has a time. order: out of order with another column. */
  kind: 'missed' | 'order';
  messages: string[];
}

/**
 * Times in a row should run start, splits (in column order), finish. Flags
 * out-of-order times and empty cells that a later column suggests were missed.
 * Never blocks anything.
 */
export function orderWarnings(r: Replay, row: Row, visible: SheetColumn[]): Map<string, CellWarning> {
  const ord = [
    ...visible.filter((c) => c.role === 'start'),
    ...visible.filter((c) => c.role === 'split'),
    ...visible.filter((c) => c.role === 'finish'),
  ];
  const tm = ord.map((c) => r.cell(row.id, c.id)?.at ?? null);
  const W = new Map<string, CellWarning>();
  const add = (c: SheetColumn, msg: string, kind: CellWarning['kind']) => {
    const w = W.get(c.id) ?? { kind, messages: [] };
    w.messages.push(msg);
    W.set(c.id, w);
  };
  ord.forEach((c, j) => {
    if (tm[j] === null) {
      if (row.status || r.dns.has(row.id)) return;
      const later = ord.find((_, k) => k > j && tm[k] !== null);
      if (later) add(c, `No ${c.name} time, but ${later.name} has one: the ${c.name} beam probably missed this boat`, 'missed');
      return;
    }
    for (let i = 0; i < j; i++) {
      if (tm[i] !== null && tm[i]! > tm[j]!) {
        add(c, `${c.name} is earlier than ${ord[i]!.name}`, 'order');
        add(ord[i]!, `${ord[i]!.name} is later than ${c.name}`, 'order');
      }
    }
  });
  return W;
}
