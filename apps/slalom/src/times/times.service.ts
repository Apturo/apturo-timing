import type { Actor } from '../common/actor.js';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ESTIMATED_FLAG } from '@apturo-timing/ledger-client';
import { formatSeconds, tryParseTimeOfDay } from '@apturo-timing/exact-time';
import { CROSSING_WINDOW_MICROS, DAY_MICROS, keyedTime, nextRow, type PlacedTime, type PlacementView, type Row } from '@apturo-timing/race-sheet';
import type { CellConflict, Marker, RecoverList, RunTime, TimesResponse, UndoResponse } from '@apturo-timing/slalom-client';
import { latestEntry } from '@apturo-timing/slalom-rules';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { DB, type Db } from '../db/db.module.js';
import { cellHistory, crossings, events, impulses, markers, penaltyMarks, runs, runTimes, sets, timingPoints } from '../db/schema.js';
import { conflictMessage, historySeq, isCellKind, lastChange, record, restoreField, type Tx, type Who } from '../race/cells.js';
import { entryOf, markBefore, markCell, markState } from '../penalties/marks.js';
import { ChangeBus } from './bus.js';

type Kind = 'primary' | 'backup' | 'button' | 'hand';
type How = 'auto' | 'moved' | 'recovered' | 'keyed';
type RunRow = typeof runs.$inferSelect;
type PointRow = typeof timingPoints.$inferSelect;
type CrossingRow = typeof crossings.$inferSelect;
type TimeRow = typeof runTimes.$inferSelect;

/** What a time cell holds: the history keeps these, and Undo puts them back. */
interface CellState { crossingId: string | null; time: string | null; at: string | null; kind: Kind | null; how: How | null; cleared: boolean }
const EMPTY: CellState = { crossingId: null, time: null, at: null, kind: null, how: null, cleared: false };
const stateOf = (r: TimeRow | undefined): CellState => (r
  ? { crossingId: r.crossingId, time: r.time, at: r.at === null ? null : String(r.at), kind: r.kind, how: r.how, cleared: r.cleared }
  : EMPTY);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const KINDS = ['primary', 'backup', 'button'] as const;
const kindOf = (rank: number): Kind => (rank < 0 ? 'button' : KINDS[Math.min(rank, 2)]!);
const decimalsOf = (t: string) => tryParseTimeOfDay(t)?.decimals ?? 0;

/** Who the placer is in history and conflict messages ("Timing set bib 12's Finish to …"). */
export const PLACER = 'Timing';

/**
 * The event's running clock: a time of day received at `recvMs` takes the day that keeps it
 * closest to when it was received, measured against the event's first impulse (the race sheet's
 * rule, so times past midnight carry on and no time zone is needed).
 */
export function clockAt(ref: { tod: bigint; ms: number } | null, tod: bigint, recvMs: number): bigint {
  if (!ref) return tod;
  const drift = (recvMs - ref.ms) * 1000 - Number(tod - ref.tod);
  return tod + BigInt(Math.round(drift / Number(DAY_MICROS))) * DAY_MICROS;
}

/** A time of day placed on the running clock on the day closest to `near`. */
function nearest(tod: bigint, near: bigint): bigint {
  const k = (near - tod) / DAY_MICROS;
  const abs = (x: bigint) => (x < 0n ? -x : x);
  return [k - 1n, k, k + 1n].map((d) => tod + d * DAY_MICROS).reduce((a, b) => (abs(b - near) < abs(a - near) ? b : a));
}

/** A new impulse as the placer sees it. */
export interface PlacerImpulse { seq: bigint; uploaderId: string; channel: string; deviceTime: string; flags: string[]; recvMs: number }

interface SetView {
  runs: RunRow[];
  cells: Map<string, TimeRow>;
  view: PlacementView;
}
const ck = (runId: string, pointId: string) => `${runId}|${pointId}`;

/**
 * A run's times: the placer puts each new crossing in an empty cell (once, as it arrives), and
 * people move, swap, void, clear, recover and key in times as single-cell changes with versions.
 * Every change to the times of an event takes the event's row lock for its moment, so the placer
 * and the people at the timing shed never interleave; penalties never take it.
 */
@Injectable()
export class TimesService {
  constructor(@Inject(DB) private readonly db: Db, private readonly bus: ChangeBus) {}

  // ---------- reading ----------

  private async points(db: Db | Tx, eventId: string): Promise<PointRow[]> {
    return db.select().from(timingPoints).where(eq(timingPoints.eventId, eventId)).orderBy(asc(timingPoints.position));
  }

  private roles(points: PointRow[]) {
    return { start: points.find((p) => p.role === 'start'), finishes: points.filter((p) => p.role === 'finish') };
  }

  /** A set's runs and time cells, and the placement rule's view of them. */
  private async setView(db: Db | Tx, setId: string, points: PointRow[]): Promise<SetView> {
    const rs = await db.select().from(runs).where(eq(runs.setId, setId)).orderBy(asc(runs.position));
    const ts = rs.length ? await db.select().from(runTimes).where(inArray(runTimes.runId, rs.map((r) => r.id))) : [];
    const cells = new Map(ts.map((t) => [ck(t.runId, t.pointId), t]));
    const { start, finishes } = this.roles(points);
    const rows: Row[] = rs.map((r) => ({ id: r.id, bib: r.bib, name: '', sched: r.sched, label: r.label, status: r.status as Row['status'], locked: false, copied: false }));
    let lastStart = -1;
    // The last start the placer put on a boat: the next start goes after it.
    if (start) rs.forEach((r, i) => { const c = cells.get(ck(r.id, start.id)); if (c?.time && c.how === 'auto') lastStart = i; });
    const view: PlacementView = {
      rows,
      has: (r, c) => !!cells.get(ck(r, c))?.time,
      cleared: (r, c) => !!cells.get(ck(r, c))?.cleared,
      startAt: (r) => (start ? cells.get(ck(r, start.id))?.at ?? undefined : undefined),
      finished: (r) => finishes.some((f) => !!cells.get(ck(r, f.id))?.time),
      lastStart,
    };
    return { runs: rs, cells, view };
  }

  /** Say which times the device estimated (a camera that lost sight of the boat at the line). */
  private async marked(eventId: string, times: RunTime[]): Promise<RunTime[]> {
    const rows = await this.db.select({ id: crossings.id }).from(crossings).innerJoin(impulses, eq(impulses.seq, crossings.usedSeq))
      .where(and(eq(crossings.eventId, eventId), sql`${ESTIMATED_FLAG} = any(${impulses.flags})`));
    const est = new Set(rows.map((r) => r.id));
    return est.size ? times.map((t) => (t.time && t.crossingId && est.has(t.crossingId) ? { ...t, estimated: true } : t)) : times;
  }

  private toTime(t: TimeRow): RunTime {
    return { runId: t.runId, pointId: t.pointId, crossingId: t.crossingId, time: t.time, at: t.at === null ? null : String(t.at), kind: t.kind, how: t.how, cleared: t.cleared, version: t.version };
  }

  /** Where the next time at each point will land in each set, as the markers show it. */
  private async markersOf(db: Db | Tx, eventId: string, setIds: string[], points: PointRow[]): Promise<Marker[]> {
    if (!setIds.length || !points.length) return [];
    const ms = await db.select().from(markers).where(eq(markers.eventId, eventId));
    const out: Marker[] = [];
    for (const setId of setIds) {
      const sv = await this.setView(db, setId, points);
      // The next time is no earlier than the latest one to arrive in this set.
      const [l] = await db.select({ at: sql<string | null>`max(${crossings.at})::text` }).from(crossings)
        .where(and(eq(crossings.setId, setId), sql`${crossings.kind} <> 'hand'`));
      const latest = l?.at ? BigInt(l.at) : null;
      for (const p of points) {
        const m = ms.find((x) => x.setId === setId && x.pointId === p.id);
        // A paused point still shows where its next time would go: clicking that cell resumes it.
        const i = nextRow(sv.view, { id: p.id, role: p.role }, latest, { asOf: true, marker: m?.nextRunId ?? undefined });
        out.push({ setId, pointId: p.id, runId: i < 0 ? null : sv.runs[i]!.id, moved: !!m?.nextRunId && sv.runs[i]?.id === m.nextRunId, paused: !!m?.paused, version: m?.version ?? 0 });
      }
    }
    return out;
  }

  /** The times part of an event's detail: every time cell, the markers, and elapsed times. */
  async forEvent(eventId: string, setIds: string[]): Promise<{ times: RunTime[]; markers: Marker[]; elapsed: { runId: string; seconds: string; hand: boolean }[] }> {
    const points = await this.points(this.db, eventId);
    const ts = await this.db.select().from(runTimes).where(eq(runTimes.eventId, eventId));
    const { start, finishes } = this.roles(points);
    const finish = finishes[0];
    const elapsed: { runId: string; seconds: string; hand: boolean }[] = [];
    if (start && finish) {
      const byCell = new Map(ts.map((t) => [ck(t.runId, t.pointId), t]));
      for (const t of ts) {
        if (t.pointId !== start.id || !t.time || t.at === null) continue;
        const f = byCell.get(ck(t.runId, finish.id));
        if (!f?.time || f.at === null) continue;
        elapsed.push({
          runId: t.runId,
          seconds: formatSeconds({ micros: f.at - t.at, decimals: Math.max(decimalsOf(t.time), decimalsOf(f.time)) }),
          hand: t.kind === 'hand' || f.kind === 'hand',
        });
      }
    }
    return { times: await this.marked(eventId, ts.map((t) => this.toTime(t))), markers: await this.markersOf(this.db, eventId, setIds, points), elapsed };
  }

  /** Runs in a set that have a start time (Start times… and Delay leave them alone). */
  async started(setId: string): Promise<Set<string>> {
    const r = await this.db.select({ runId: runTimes.runId }).from(runTimes).innerJoin(runs, eq(runs.id, runTimes.runId))
      .innerJoin(timingPoints, eq(timingPoints.id, runTimes.pointId))
      .where(and(eq(runs.setId, setId), eq(timingPoints.role, 'start'), sql`${runTimes.time} IS NOT NULL`));
    return new Set(r.map((x) => x.runId));
  }

  /** Whether a run has any time. */
  async hasTimes(tx: Tx, runId: string): Promise<boolean> {
    const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(runTimes).where(and(eq(runTimes.runId, runId), sql`${runTimes.time} IS NOT NULL`));
    return !!r?.n;
  }

  // ---------- cells ----------

  private async lockEvent(tx: Tx, eventId: string) {
    const [e] = await tx.select().from(events).where(eq(events.id, eventId)).for('update');
    if (!e) throw new NotFoundException('No such event');
    return e;
  }

  private async cellRow(tx: Tx, runId: string, pointId: string): Promise<TimeRow | undefined> {
    const [r] = await tx.select().from(runTimes).where(and(eq(runTimes.runId, runId), eq(runTimes.pointId, pointId)));
    return r;
  }

  /**
   * Set a time cell, if it's still at `expect` (null: no check, for the placer and the other half
   * of a swap). The same contents as now is a success. Records the change.
   */
  private async putCell(tx: Tx, who: Who, run: RunRow, point: PointRow, next: CellState, expect: number | null, opts: { placer?: boolean } = {}): Promise<RunTime> {
    const cur = await this.cellRow(tx, run.id, point.id);
    const now = stateOf(cur);
    const version = cur?.version ?? 0;
    if (same(now, next)) return cur ? this.toTime(cur) : { runId: run.id, pointId: point.id, ...EMPTY, at: null, version: 0 };
    if (expect !== null && version !== expect) {
      const last = await lastChange(tx, `time:${run.id}:${point.id}`);
      const body: CellConflict = {
        message: conflictMessage(`bib ${run.bib}'s ${point.name}`, now.time ?? (now.cleared ? 'cleared' : ''), last),
        current: { value: now.time, version, by: last?.by ?? null, at: last?.at.toISOString() ?? null },
      };
      throw new ConflictException(body);
    }
    const v = version + 1;
    const vals = {
      crossingId: next.crossingId, time: next.time, at: next.at === null ? null : BigInt(next.at), kind: next.kind, how: next.how, cleared: next.cleared,
      version: v, ...(opts.placer ? { placerVersion: v } : {}),
    };
    const [row] = cur
      ? await tx.update(runTimes).set(vals).where(and(eq(runTimes.runId, run.id), eq(runTimes.pointId, point.id))).returning()
      : await tx.insert(runTimes).values({ runId: run.id, pointId: point.id, eventId: run.eventId, ...vals }).returning();
    await record(tx, who, `time:${run.id}:${point.id}`, now, next, v);
    return this.toTime(row!);
  }

  private async setUnplaced(tx: Tx, crossingId: string | null, why: string | null) {
    if (crossingId) await tx.update(crossings).set({ unplaced: why }).where(eq(crossings.id, crossingId));
  }

  /** Void a crossing (False time) or bring it back. */
  private async setVoid(tx: Tx, who: Who, g: CrossingRow, voided: boolean, unplaced: string | null) {
    if (g.voided === voided && g.unplaced === unplaced) return;
    const [n] = await tx.update(crossings).set({ voided, unplaced, version: g.version + 1 }).where(eq(crossings.id, g.id)).returning();
    await record(tx, who, `crossing:${g.id}:void`, { voided: g.voided, unplaced: g.unplaced }, { voided, unplaced }, n!.version);
  }

  private cellState(g: CrossingRow, how: How): CellState {
    return { crossingId: g.id, time: g.time, at: String(g.at), kind: g.kind, how, cleared: false };
  }

  // ---------- the placer ----------

  /**
   * Place one new impulse in an event: join the crossing it belongs to (the same point's channels
   * within 1 s), or start a new one and put it on the boat the placement rule picks. Called by the
   * placer, once per impulse per event that uses its channel. Returns whether anything changed.
   */
  async place(tx: Tx, eventId: string, pointId: string, imp: PlacerImpulse): Promise<boolean> {
    const ev = await this.lockEvent(tx, eventId);
    const points = await this.points(tx, eventId);
    const p = points.find((x) => x.id === pointId);
    const tod = tryParseTimeOfDay(imp.deviceTime);
    if (!p || !tod) return false;
    const rank = p.channels.findIndex((c) => c.uploaderId === imp.uploaderId && c.channel === imp.channel);
    let ref = ev.clockRefTod !== null && ev.clockRefMs !== null ? { tod: ev.clockRefTod, ms: ev.clockRefMs } : null;
    if (!ref) {
      ref = { tod: tod.micros, ms: imp.recvMs };
      await tx.update(events).set({ clockRefTod: ref.tod, clockRefMs: ref.ms }).where(eq(events.id, eventId));
    }
    const at = clockAt(ref, tod.micros, imp.recvMs);
    const setId = ev.liveSetId;
    const who: Who = { eventId, actor: PLACER, reason: 'impulse' };

    // Part of a crossing already here? Same point and set, within 1 s, and not a channel it has.
    const near = await tx.select().from(crossings).where(and(
      eq(crossings.eventId, eventId), eq(crossings.pointId, pointId), sql`${crossings.kind} <> 'hand'`,
      setId ? eq(crossings.setId, setId) : sql`${crossings.setId} IS NULL`,
      sql`${crossings.firstAt} BETWEEN ${at - CROSSING_WINDOW_MICROS} AND ${at + CROSSING_WINDOW_MICROS}`,
    )).orderBy(sql`abs(${crossings.firstAt} - ${at})`).limit(3);
    for (const g of near) {
      const imps = await tx.select().from(impulses).where(inArray(impulses.seq, g.seqs));
      if (imps.some((m) => m.uploaderId === imp.uploaderId && m.channel === imp.channel)) continue;
      const used = imps.find((m) => m.seq === g.usedSeq);
      const usedRank = used ? p.channels.findIndex((c) => c.uploaderId === used.uploaderId && c.channel === used.channel) : 99;
      const better = rank >= 0 && (usedRank < 0 || rank < usedRank);
      const upd = { seqs: [...g.seqs, imp.seq], firstAt: at < g.firstAt ? at : g.firstAt, ...(better ? { usedSeq: imp.seq, time: tod.text, at, kind: kindOf(rank) } : {}) };
      const [n] = await tx.update(crossings).set(upd).where(eq(crossings.id, g.id)).returning();
      if (better) {
        // The beam's time replaces the button's, unless a person has changed the cell since.
        const [cell] = await tx.select().from(runTimes).where(eq(runTimes.crossingId, g.id));
        if (cell && cell.placerVersion === cell.version) {
          const run = (await tx.select().from(runs).where(eq(runs.id, cell.runId)))[0]!;
          await this.putCell(tx, { ...who, reason: 'better channel' }, run, p, { ...stateOf(cell), time: n!.time, at: String(n!.at), kind: n!.kind }, null, { placer: true });
        }
      }
      return true;
    }

    const [g] = await tx.insert(crossings).values({
      eventId, pointId, setId, seqs: [imp.seq], usedSeq: imp.seq, time: tod.text, at, firstAt: at, kind: kindOf(rank),
    }).returning();
    let why: string | null = null;
    if (!setId) why = 'stopped';
    else if (imp.flags.includes('cleared') || imp.flags.includes('invalid')) why = 'cleared on device';
    else {
      const [m] = await tx.select().from(markers).where(and(eq(markers.setId, setId), eq(markers.pointId, pointId)));
      if (m?.paused) why = 'paused';
      else {
        const sv = await this.setView(tx, setId, points);
        const i = nextRow(sv.view, { id: p.id, role: p.role }, at, { marker: m?.nextRunId ?? undefined });
        // A marker someone moved is used once, by the next time at its point.
        if (m?.nextRunId) await tx.update(markers).set({ nextRunId: null, version: m.version + 1 }).where(and(eq(markers.setId, setId), eq(markers.pointId, pointId)));
        if (i < 0) why = 'no boat waiting';
        else await this.putCell(tx, who, sv.runs[i]!, p, this.cellState(g!, 'auto'), null, { placer: true });
      }
    }
    if (why) await this.setUnplaced(tx, g!.id, why);
    return true;
  }

  // ---------- people's changes ----------

  /** Run one person's change to an event's times as one action (what Undo takes back). */
  private async act<T>(eventId: string, actor: string, fn: (tx: Tx, who: Who) => Promise<T>): Promise<T> {
    const who: Who = { eventId, actor, action: randomUUID() };
    const out = await this.db.transaction(async (tx) => { await this.lockEvent(tx, eventId); return fn(tx, who); });
    this.bus.changed(eventId);
    return out;
  }

  /** A run and a point of the same event, for a cell. */
  private async cellOf(runId: string, pointId: string): Promise<{ run: RunRow; point: PointRow }> {
    const [run] = await this.db.select().from(runs).where(eq(runs.id, runId));
    if (!run) throw new NotFoundException('No such run');
    const [point] = await this.db.select().from(timingPoints).where(eq(timingPoints.id, pointId));
    if (!point || point.eventId !== run.eventId) throw new NotFoundException('No such timing point in this event');
    return { run, point };
  }

  private async done(eventId: string, times: RunTime[]): Promise<TimesResponse> {
    return { times: await this.marked(eventId, times), historySeq: await historySeq(this.db, eventId) };
  }

  /** Move a set's marker for a point (the next time there lands on that run), or pause/resume the point. */
  async marker(setId: string, pointId: string, actor: string, req: { runId?: string | null; paused?: boolean; version: number }): Promise<Marker> {
    const [s] = await this.db.select().from(sets).where(eq(sets.id, setId));
    if (!s) throw new NotFoundException('No such set');
    const [p] = await this.db.select().from(timingPoints).where(eq(timingPoints.id, pointId));
    if (!p || p.eventId !== s.eventId) throw new NotFoundException('No such timing point in this event');
    if (req.runId) {
      const [r] = await this.db.select({ setId: runs.setId }).from(runs).where(eq(runs.id, req.runId));
      if (r?.setId !== setId) throw new BadRequestException('That run isn\'t in this set');
    }
    await this.act(s.eventId, actor, async (tx, who) => {
      const [m] = await tx.select().from(markers).where(and(eq(markers.setId, setId), eq(markers.pointId, pointId)));
      const version = m?.version ?? 0;
      const now = { nextRunId: m?.nextRunId ?? null, paused: m?.paused ?? false };
      const next = { nextRunId: req.runId === undefined ? now.nextRunId : req.runId, paused: req.paused ?? now.paused };
      if (same(now, next)) return;
      if (version !== req.version) {
        const last = await lastChange(tx, `marker:${setId}:${pointId}`);
        throw new ConflictException({
          message: `${last?.by ?? 'Someone'} changed where the next ${p.name} time goes a moment ago${last?.by === PLACER || !last ? ' (a time arrived)' : ''}. It's showing now: check it and try again.`,
          current: { value: now, version, by: last?.by ?? null, at: last?.at.toISOString() ?? null },
        } satisfies CellConflict);
      }
      if (m) await tx.update(markers).set({ ...next, version: version + 1 }).where(and(eq(markers.setId, setId), eq(markers.pointId, pointId)));
      else await tx.insert(markers).values({ setId, pointId, eventId: s.eventId, ...next, version: 1 });
      await record(tx, who, `marker:${setId}:${pointId}`, now, next, version + 1);
    });
    const ms = await this.markersOf(this.db, s.eventId, [setId], await this.points(this.db, s.eventId));
    return ms.find((x) => x.pointId === pointId)!;
  }

  /** False time: void the time in the cell. The cell stays open for the real time; nothing else moves. */
  async falseTime(actor: string, c: { runId: string; pointId: string; version: number }): Promise<TimesResponse> {
    const { run, point } = await this.cellOf(c.runId, c.pointId);
    return this.act(run.eventId, actor, async (tx, who) => {
      const cur = await this.cellRow(tx, run.id, point.id);
      if (!cur?.crossingId) throw new BadRequestException('There\'s no time here to void');
      const [g] = await tx.select().from(crossings).where(eq(crossings.id, cur.crossingId));
      const t = await this.putCell(tx, who, run, point, EMPTY, c.version);
      await this.setVoid(tx, who, g!, true, 'voided');
      return this.done(run.eventId, [t]);
    });
  }

  /** ×: empty the cell and keep automatic times out of it. The time stays in Recover time; nothing else moves. */
  async clear(actor: string, c: { runId: string; pointId: string; version: number }): Promise<TimesResponse> {
    const { run, point } = await this.cellOf(c.runId, c.pointId);
    return this.act(run.eventId, actor, async (tx, who) => {
      const cur = await this.cellRow(tx, run.id, point.id);
      const t = await this.putCell(tx, who, run, point, { ...EMPTY, cleared: true }, c.version);
      if (cur?.crossingId) await this.setUnplaced(tx, cur.crossingId, 'cleared');
      return this.done(run.eventId, [t]);
    });
  }

  /** Drag a time to another run's cell at the same point. If that cell has a time, the two swap. */
  async move(actor: string, req: { from: { runId: string; pointId: string; version: number }; to: { runId: string; pointId: string; version: number } }): Promise<TimesResponse> {
    if (req.from.pointId !== req.to.pointId) throw new BadRequestException('A time moves to another boat at the same timing point');
    if (req.from.runId === req.to.runId) throw new BadRequestException('That\'s the same cell');
    const a = await this.cellOf(req.from.runId, req.from.pointId);
    const b = await this.cellOf(req.to.runId, req.to.pointId);
    if (a.run.setId !== b.run.setId) throw new BadRequestException('A time moves to another boat in the same set');
    return this.act(a.run.eventId, actor, async (tx, who) => {
      const from = stateOf(await this.cellRow(tx, a.run.id, a.point.id));
      const to = stateOf(await this.cellRow(tx, b.run.id, b.point.id));
      if (!from.time) throw new BadRequestException('There\'s no time there to move');
      const t1 = await this.putCell(tx, who, b.run, b.point, { ...from, how: 'moved', cleared: false }, req.to.version);
      const t2 = await this.putCell(tx, who, a.run, a.point, to.time ? { ...to, how: 'moved', cleared: false } : EMPTY, req.from.version);
      return this.done(a.run.eventId, [t1, t2]);
    });
  }

  /**
   * Recover time: put a crossing in this cell, using one of its channels if `seq` is given. If it
   * was on another boat, the two swap; the time that was here is voided otherwise (the race
   * sheet's rule). A voided crossing comes back.
   */
  async recover(actor: string, req: { runId: string; pointId: string; version: number; crossingId: string; seq?: string }): Promise<TimesResponse> {
    const { run, point } = await this.cellOf(req.runId, req.pointId);
    return this.act(run.eventId, actor, async (tx, who) => {
      let [g] = await tx.select().from(crossings).where(eq(crossings.id, req.crossingId));
      if (!g || g.eventId !== run.eventId || g.pointId !== point.id) throw new NotFoundException(`No such ${point.name} time in this event`);
      if (req.seq !== undefined && BigInt(req.seq) !== g.usedSeq) {
        const seq = BigInt(req.seq);
        if (!g.seqs.includes(seq)) throw new BadRequestException('That impulse isn\'t part of this time');
        const [m] = await tx.select().from(impulses).where(eq(impulses.seq, seq));
        const ev = (await tx.select().from(events).where(eq(events.id, run.eventId)))[0]!;
        const tod = tryParseTimeOfDay(m!.deviceTime)!;
        const at = clockAt(ev.clockRefTod === null ? null : { tod: ev.clockRefTod, ms: ev.clockRefMs! }, tod.micros, m!.receivedAt.getTime());
        const rank = point.channels.findIndex((c) => c.uploaderId === m!.uploaderId && c.channel === m!.channel);
        [g] = await tx.update(crossings).set({ usedSeq: seq, time: tod.text, at, kind: kindOf(rank) }).where(eq(crossings.id, g.id)).returning();
      }
      const cur = stateOf(await this.cellRow(tx, run.id, point.id));
      const [other] = await tx.select().from(runTimes).where(eq(runTimes.crossingId, g!.id));
      const out: RunTime[] = [];
      if (other && !(other.runId === run.id && other.pointId === point.id)) {
        const [orun] = await tx.select().from(runs).where(eq(runs.id, other.runId));
        out.push(await this.putCell(tx, who, orun!, point, cur.time ? { ...cur, how: 'moved' } : EMPTY, null));
      } else if (cur.crossingId && cur.crossingId !== g!.id) {
        const [old] = await tx.select().from(crossings).where(eq(crossings.id, cur.crossingId));
        await this.setVoid(tx, who, old!, true, 'voided');
      }
      if (g!.voided || g!.unplaced) await this.setVoid(tx, who, g!, false, null);
      out.unshift(await this.putCell(tx, who, run, point, this.cellState(g!, 'recovered'), req.version));
      return this.done(run.eventId, out);
    });
  }

  /**
   * Key in a backup time: a time of day, or a run time counted from the boat's start (back from
   * its finish, for a start). It replaces any time in the cell (that one is voided).
   */
  async keyIn(actor: string, req: { runId: string; pointId: string; version: number; time?: string; runTime?: string }): Promise<TimesResponse> {
    const { run, point } = await this.cellOf(req.runId, req.pointId);
    const points = await this.points(this.db, run.eventId);
    const { start, finishes } = this.roles(points);
    return this.act(run.eventId, actor, async (tx, who) => {
      const placed = async (p: PointRow | undefined): Promise<PlacedTime | undefined> => {
        if (!p || p.id === point.id) return undefined;
        const c = await this.cellRow(tx, run.id, p.id);
        const t = c?.time ? tryParseTimeOfDay(c.time) : null;
        return t && c?.at !== null && c?.at !== undefined ? { time: t, at: c.at } : undefined;
      };
      const st = await placed(start), fi = await placed(finishes[0]);
      const ev = (await tx.select().from(events).where(eq(events.id, run.eventId)))[0]!;
      const ref = ev.clockRefTod === null ? null : { tod: ev.clockRefTod, ms: ev.clockRefMs! };
      const typed = (req.time ?? req.runTime)!;
      // A time of day goes on the day closest to the boat's other time, or to now.
      const clock = (m: bigint) => (st ?? fi ? nearest(m, (st ?? fi)!.at) : clockAt(ref, m, Date.now()));
      const k = keyedTime(typed, { isStart: point.role === 'start', start: st, finish: fi }, clock, req.time !== undefined ? 'time' : 'run');
      if ('error' in k) throw new BadRequestException(k.error);
      const cur = await this.cellRow(tx, run.id, point.id);
      const [g] = await tx.insert(crossings).values({
        eventId: run.eventId, pointId: point.id, setId: run.setId, seqs: [], usedSeq: null, time: k.time, at: k.at, firstAt: k.at, kind: 'hand',
        typed, keyedBy: actor,
      }).returning();
      const t = await this.putCell(tx, who, run, point, this.cellState(g!, 'keyed'), req.version);
      if (cur?.crossingId) {
        const [old] = await tx.select().from(crossings).where(eq(crossings.id, cur.crossingId));
        await this.setVoid(tx, who, old!, true, 'voided');
      }
      return this.done(run.eventId, [t]);
    });
  }

  /** Every crossing at a cell's point in its set (and any that arrived while stopped), for Recover time. */
  async crossingsFor(runId: string, pointId: string): Promise<RecoverList> {
    const { run, point } = await this.cellOf(runId, pointId);
    const gs = await this.db.select().from(crossings).where(and(
      eq(crossings.eventId, run.eventId), eq(crossings.pointId, point.id), sql`(${crossings.setId} = ${run.setId} OR ${crossings.setId} IS NULL)`,
    )).orderBy(asc(crossings.at));
    const sv = await this.setView(this.db, run.setId, await this.points(this.db, run.eventId));
    const where = new Map<string, string>();
    for (const c of sv.cells.values()) if (c.crossingId && c.pointId === point.id) where.set(c.crossingId, c.runId);
    const bibOf = new Map(sv.runs.map((r) => [r.id, r.bib]));
    // The neighbouring boats' times at this point: a time between them probably belongs here.
    const i = sv.runs.findIndex((r) => r.id === run.id);
    const atOfRun = (r: RunRow | undefined) => (r ? sv.cells.get(ck(r.id, point.id))?.at ?? null : null);
    let before: bigint | null = null, after: bigint | null = null;
    for (let j = i - 1; j >= 0 && before === null; j--) before = atOfRun(sv.runs[j]);
    for (let j = i + 1; j < sv.runs.length && after === null; j++) after = atOfRun(sv.runs[j]);
    const seqs = gs.flatMap((g) => g.seqs);
    const imps = seqs.length ? await this.db.select().from(impulses).where(inArray(impulses.seq, seqs)) : [];
    const rankOf = (m: { uploaderId: string; channel: string }) => point.channels.findIndex((c) => c.uploaderId === m.uploaderId && c.channel === m.channel);
    const cur = sv.cells.get(ck(run.id, point.id));
    return {
      cell: cur ? this.toTime(cur) : null,
      crossings: gs.map((g) => ({
        id: g.id, time: g.time, at: String(g.at), kind: g.kind, voided: g.voided,
        runId: where.get(g.id) ?? null, bib: bibOf.get(where.get(g.id) ?? '') ?? null,
        unplaced: where.has(g.id) ? null : g.unplaced ?? (g.voided ? 'voided' : null),
        between: (before === null || g.at > before) && (after === null || g.at < after),
        channels: imps.filter((m) => g.seqs.includes(m.seq)).sort((a, b) => rankOf(a) - rankOf(b))
          .map((m) => ({ seq: String(m.seq), uploaderId: m.uploaderId, channel: m.channel, time: m.deviceTime, kind: kindOf(rankOf(m)), used: m.seq === g.usedSeq })),
        typed: g.typed, keyedBy: g.keyedBy,
      })),
    };
  }

  // ---------- undo ----------

  /**
   * Take back your own last change in the event: every cell it changed goes back, if nobody has
   * changed it since (otherwise nothing is undone, and you're told who did). Times that arrived
   * since are never taken back. Changes to a run (or a set) that has been deleted are passed over.
   */
  async undo(eventId: string, actor: Actor): Promise<UndoResponse> {
    let n = 0;
    await this.db.transaction(async (tx) => {
      await this.lockEvent(tx, eventId);
      const r = await tx.execute<{ action: string }>(sql`
        SELECT h.action FROM slalom.cell_history h
        WHERE h.event_id = ${eventId} AND h.actor_id = ${actor.id} AND h.action IS NOT NULL AND h.undoes IS NULL
          AND NOT EXISTS (SELECT 1 FROM slalom.cell_history u WHERE u.undoes = h.action)
          AND NOT EXISTS (
            SELECT 1 FROM slalom.cell_history x WHERE x.action = h.action AND (
              (split_part(x.cell, ':', 1) IN ('time', 'mark', 'run') AND NOT EXISTS (SELECT 1 FROM slalom.runs r WHERE r.id::text = split_part(x.cell, ':', 2)))
              OR (split_part(x.cell, ':', 1) IN ('marker', 'set') AND NOT EXISTS (SELECT 1 FROM slalom.sets s WHERE s.id::text = split_part(x.cell, ':', 2)))))
        ORDER BY h.seq DESC LIMIT 1`);
      const action = r.rows[0]?.action;
      if (!action) throw new ConflictException({ message: 'You have nothing to undo in this event.' });
      const rows = await tx.select().from(cellHistory).where(eq(cellHistory.action, action)).orderBy(sql`${cellHistory.seq} DESC`);
      const who: Who = { eventId, actor: actor.name, actorId: actor.id, reason: 'undo', undoes: action };
      const touched = new Set<string>();
      const refuse = async (cell: string) => {
        const last = await lastChange(tx, cell);
        throw new ConflictException({ message: `${last?.by ?? 'Someone'} has changed it since, so nothing was undone.` });
      };
      for (const h of rows) {
        const [kind, id, field] = h.cell.split(':') as [string, string, string | undefined];
        if (kind === 'time') {
          const [run] = await tx.select().from(runs).where(eq(runs.id, id));
          const [point] = await tx.select().from(timingPoints).where(eq(timingPoints.id, field!));
          const cur = run && point ? await this.cellRow(tx, run.id, point.id) : undefined;
          if (!run || !point || (cur?.version ?? 0) !== h.version) await refuse(h.cell);
          const old = (h.old ?? EMPTY) as CellState, nw = (h.new ?? EMPTY) as CellState;
          await this.putCell(tx, who, run!, point!, old, null);
          if (old.crossingId) touched.add(old.crossingId);
          if (nw.crossingId) touched.add(nw.crossingId);
        } else if (kind === 'crossing') {
          const [g] = await tx.select().from(crossings).where(eq(crossings.id, id));
          if (!g || g.version !== h.version) await refuse(h.cell);
          const old = h.old as { voided: boolean; unplaced: string | null };
          await this.setVoid(tx, who, g!, old.voided, old.unplaced);
        } else if (kind === 'marker') {
          const [m] = await tx.select().from(markers).where(and(eq(markers.setId, id), eq(markers.pointId, field!)));
          if ((m?.version ?? 0) !== h.version) await refuse(h.cell);
          const old = h.old as { nextRunId: string | null; paused: boolean };
          await tx.update(markers).set({ ...old, version: m!.version + 1 }).where(and(eq(markers.setId, id), eq(markers.pointId, field!)));
          await record(tx, who, h.cell, h.new, old, m!.version + 1);
        } else if (kind === 'mark') {
          const [, runId, gate, judge] = h.cell.split(':') as [string, string, string, string];
          const key = and(eq(penaltyMarks.runId, runId), eq(penaltyMarks.gate, Number(gate)), eq(penaltyMarks.judge, decodeURIComponent(judge)));
          const [m] = await tx.select().from(penaltyMarks).where(key).for('update');
          if (!m || m.version !== h.version) await refuse(h.cell);
          const [e] = await tx.select({ crowd: events.crowdJudging }).from(events).where(eq(events.id, eventId));
          if (!e!.crowd) {
            // The last entry counts: if someone else has entered this gate since, theirs stands.
            const all = await tx.select().from(penaltyMarks).where(and(eq(penaltyMarks.runId, runId), eq(penaltyMarks.gate, Number(gate))));
            const last = latestEntry(all.map(entryOf));
            if (last && last.judge !== m!.judge) await refuse(markCell(runId, Number(gate), last.judge));
          }
          // Back to what it was, and to when it was entered, so an earlier entry of someone else's counts again.
          const was = markBefore(h.old);
          await tx.update(penaltyMarks).set({ value: was.value, cleared: was.cleared, at: was.at ? new Date(was.at) : new Date(), version: m!.version + 1 }).where(key);
          await record(tx, who, h.cell, markState(m!), was.value, m!.version + 1);
        } else if (isCellKind(kind) && field) {
          if (!await restoreField(tx, who, kind, id, field, h.old, h.version ?? -1)) await refuse(h.cell);
        } else {
          throw new ConflictException({ message: 'That change can\'t be undone.' });
        }
        n++;
      }
      // Crossings that came out of a cell, or went into one, say where they are now.
      for (const id of touched) {
        const [inCell] = await tx.select({ runId: runTimes.runId }).from(runTimes).where(eq(runTimes.crossingId, id));
        const [g] = await tx.select().from(crossings).where(eq(crossings.id, id));
        if (g) await this.setUnplaced(tx, id, inCell ? null : g.voided ? 'voided' : g.unplaced ?? 'undone');
      }
    });
    this.bus.changed(eventId);
    return { undone: n, historySeq: await historySeq(this.db, eventId) };
  }
}
