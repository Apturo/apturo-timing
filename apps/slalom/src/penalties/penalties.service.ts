import type { Actor } from '../common/actor.js';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { CellConflict, GateResult, PenaltyMark, Run, RunResult, RunSet, RunTime, TimingPoint } from '@apturo-timing/slalom-client';
import { gatePenalty, type GatePenalty, lastPenalty, latestEntry, outstanding, RULING, type Penalty, pen, ranks, total } from '@apturo-timing/slalom-rules';
import { and, eq, sql } from 'drizzle-orm';
import { DB, type Db } from '../db/db.module.js';
import { events, gates, penaltyMarks, runs } from '../db/schema.js';
import { conflictMessage, lastChange, record } from '../race/cells.js';
import { ChangeBus } from '../times/bus.js';
import { entryOf, markCell, type MarkRow, markState } from './marks.js';

const toMark = (m: MarkRow): PenaltyMark => ({
  runId: m.runId, gate: m.gate, judge: m.judge, name: m.name, value: m.value as Penalty | null, device: m.device, version: m.version, at: m.at.toISOString(),
});

/**
 * Gate penalties. Each person's entry is their own row (run × gate × judge), kept whichever way the
 * race is judged. Usually the last entry for a gate is its penalty; a race can turn on crowd
 * judging, and then the majority of everyone's marks is. A gate's penalty, Pen, Total, ranks and outstanding gates are
 * worked out when read, with the rules in packages/slalom-rules.
 */
@Injectable()
export class PenaltiesService {
  constructor(@Inject(DB) private readonly db: Db, private readonly bus: ChangeBus) {}

  /**
   * Enter a gate's penalty for a run. The last entry counts, so it's never refused because someone
   * else entered one first, and null empties the gate. With crowd judging it's `by`'s own mark,
   * and null takes it back, if it's still at `version`.
   *
   * `tapped`: when a judge's phone took it, which may be a while ago with no signal. It counts from
   * then, so it never replaces a newer entry, and their own newer one stays.
   *
   * `ruling` (crowd judging): an official deciding the gate, whatever the marks say. It's kept as
   * an entry of its own, shared by the officials, so `version` tells one if another has just ruled.
   */
  async mark(by: Actor, req: { runId: string; gate: number; value: Penalty | null; version: number; device: string }, { tapped, ruling }: { tapped?: Date; ruling?: boolean } = {}): Promise<PenaltyMark> {
    const [run] = await this.db.select().from(runs).where(eq(runs.id, req.runId));
    if (!run) throw new NotFoundException('No such run');
    const [g] = await this.db.select().from(gates).where(and(eq(gates.setId, run.setId), eq(gates.number, req.gate)));
    if (!g) throw new BadRequestException(`This run's course has no gate ${req.gate}`);
    const judge = ruling ? RULING : by.id;
    const cell = markCell(run.id, req.gate, judge);
    const gateIs = and(eq(penaltyMarks.runId, run.id), eq(penaltyMarks.gate, req.gate));
    const key = and(gateIs, eq(penaltyMarks.judge, judge));
    const out = await this.db.transaction(async (tx) => {
      // One entry at a time per gate of a run, so there's always one that's last. Other gates and times never wait.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${run.id}:${req.gate}`}, 0))`);
      const [e] = await tx.select({ crowd: events.crowdJudging }).from(events).where(eq(events.id, run.eventId));
      const all = await tx.select().from(penaltyMarks).where(gateIs);
      const cur = all.find((m) => m.judge === judge);
      const version = cur?.version ?? 0;
      let at = tapped ?? new Date();
      if (ruling && !e!.crowd) throw new ConflictException({ message: 'Crowd judging is off, so the last entry counts: enter the penalty instead.' });
      if (tapped && cur && cur.at > at) return toMark(cur);
      if (e!.crowd) {
        const now = cur?.value ?? null;
        if (now === req.value) return cur ? toMark(cur) : null;
        if (!tapped && version !== req.version) {
          const last = await lastChange(tx, cell);
          throw new ConflictException({
            message: conflictMessage(`${ruling ? 'the ruling' : 'your mark'} at gate ${req.gate} for bib ${run.bib}`, now === null ? '' : String(now), last),
            current: { value: now, version, by: last?.by ?? null, at: last?.at.toISOString() ?? null },
          } satisfies CellConflict);
        }
      } else {
        const last = latestEntry(all.map(entryOf));
        // It says that already. (Agreeing with someone else's is still kept: it's a vote if crowd judging is turned on.)
        if ((last?.value ?? null) === req.value && (req.value === null || last!.judge === judge)) return last ? toMark(last) : null;
        // Always after the one it replaces, even if this computer's clock went back.
        if (last && at <= last.at && !tapped) at = new Date(last.at.getTime() + 1);
      }
      const vals = { name: by.name, value: req.value, cleared: !e!.crowd && req.value === null, device: req.device, version: version + 1, at };
      const [row] = cur
        ? await tx.update(penaltyMarks).set(vals).where(key).returning()
        : await tx.insert(penaltyMarks).values({ runId: run.id, gate: req.gate, judge, eventId: run.eventId, ...vals }).returning();
      await record(tx, { eventId: run.eventId, actor: by.name, actorId: by.id, action: randomUUID(), reason: req.device }, cell, markState(cur), req.value, row!.version);
      return toMark(row!);
    });
    this.bus.changed(run.eventId);
    return out ?? { runId: run.id, gate: req.gate, judge, name: by.name, value: null, device: req.device, version: 0, at: new Date().toISOString() };
  }

  /**
   * The rest of a run was clear: 0 on every gate nobody has entered yet, all as one change (one
   * Undo). A gate with any entry is left alone, even one that arrives at the same moment.
   */
  async restClear(by: Actor, runId: string): Promise<{ gates: number[] }> {
    const [run] = await this.db.select().from(runs).where(eq(runs.id, runId));
    if (!run) throw new NotFoundException('No such run');
    const course = await this.db.select({ n: gates.number }).from(gates).where(eq(gates.setId, run.setId)).orderBy(gates.number);
    const action = randomUUID(), done: number[] = [];
    await this.db.transaction(async (tx) => {
      // The same locks as single entries, always in gate order, so two of these can't wait on each other.
      for (const { n } of course) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${run.id}:${n}`}, 0))`);
      const [e] = await tx.select({ crowd: events.crowdJudging }).from(events).where(eq(events.id, run.eventId));
      const rows = await tx.select().from(penaltyMarks).where(eq(penaltyMarks.runId, run.id));
      for (const { n: gate } of course) {
        const all = rows.filter((m) => m.gate === gate), last = latestEntry(all.map(entryOf));
        if (e!.crowd ? all.some((m) => m.value !== null) : (last?.value ?? null) !== null) continue;
        const cur = all.find((m) => m.judge === by.id), now = new Date();
        const at = last && now <= last.at ? new Date(last.at.getTime() + 1) : now;
        const vals = { name: by.name, value: 0, cleared: false, device: 'shed', version: (cur?.version ?? 0) + 1, at };
        const [row] = await tx.insert(penaltyMarks).values({ runId: run.id, gate, judge: by.id, eventId: run.eventId, ...vals })
          .onConflictDoUpdate({ target: [penaltyMarks.runId, penaltyMarks.gate, penaltyMarks.judge], set: vals }).returning();
        await record(tx, { eventId: run.eventId, actor: by.name, actorId: by.id, action, reason: 'rest clear' }, markCell(run.id, gate, by.id), markState(cur), 0, row!.version);
        done.push(gate);
      }
    });
    if (done.length) this.bus.changed(run.eventId);
    return { gates: done };
  }

  /** Every entry in an event, each gate's penalty (`crowd`: the majority, else the last entry), and each run's Pen, Total, rank and outstanding gates. */
  async forEvent(eventId: string, d: { crowd: boolean; sets: RunSet[]; runs: Run[]; points: TimingPoint[]; times: RunTime[]; elapsed: { runId: string; seconds: string }[] }):
    Promise<{ marks: PenaltyMark[]; gates: GateResult[]; results: RunResult[] }> {
    const rows = await this.db.select().from(penaltyMarks).where(eq(penaltyMarks.eventId, eventId));
    const byCell = new Map<string, ReturnType<typeof entryOf>[]>();
    for (const m of rows) {
      const k = `${m.runId}|${m.gate}`;
      (byCell.get(k) ?? byCell.set(k, []).get(k)!).push(entryOf(m));
    }
    const finish = d.points.find((p) => p.role === 'finish');
    const finished = new Set(d.times.filter((t) => t.pointId === finish?.id && t.time).map((t) => t.runId));
    const elapsed = new Map(d.elapsed.map((e) => [e.runId, e.seconds]));
    const setOf = new Map(d.sets.map((s) => [s.id, s]));
    const gateResults: GateResult[] = [];
    const results: RunResult[] = [];
    for (const r of d.runs) {
      const set = setOf.get(r.setId);
      const n = set?.gates.length ?? 0;
      const gp: GatePenalty[] = [];
      for (let g = 1; g <= n; g++) {
        const es = byCell.get(`${r.id}|${g}`) ?? [];
        const p = d.crowd ? gatePenalty(es.filter((x) => x.judge !== RULING).map((x) => x.value).filter((x) => x !== null), es.find((x) => x.judge === RULING)?.value ?? null) : lastPenalty(es);
        gp.push(p);
        if (p.value !== null) gateResults.push({ runId: r.id, gate: g, value: p.value, votes: p.votes, split: p.split, tie: p.tie, ruled: p.ruled });
      }
      const o = outstanding(n, set?.sections ?? [], (g) => gp[g - 1]!.value !== null, finished.has(r.id));
      const el = elapsed.get(r.id);
      const p = pen(gp);
      const t = el !== undefined && !r.status ? total(el, p) : null;
      results.push({ runId: r.id, pen: p, total: t, rank: null, provisional: t !== null && gp.some((x) => x.value === null), outstanding: o.gates, waitingOn: o.sections });
    }
    // Ranks within each class, per set.
    const byRun = new Map(results.map((x) => [x.runId, x]));
    for (const s of d.sets) {
      const rk = ranks(d.runs.filter((r) => r.setId === s.id).map((r) => ({ id: r.id, cls: r.classId, total: byRun.get(r.id)!.total, status: r.status })));
      for (const [id, rank] of rk) byRun.get(id)!.rank = rank;
    }
    return { marks: rows.map(toMark), gates: gateResults, results };
  }
}
