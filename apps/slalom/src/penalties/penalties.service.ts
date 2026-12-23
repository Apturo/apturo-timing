import type { Actor } from '../common/actor.js';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { CellConflict, GateResult, PenaltyMark, Run, RunResult, RunSet, RunTime, TimingPoint } from '@apturo-timing/slalom-client';
import { gatePenalty, type GatePenalty, outstanding, type Penalty, pen, ranks, total } from '@apturo-timing/slalom-rules';
import { and, eq } from 'drizzle-orm';
import { DB, type Db } from '../db/db.module.js';
import { gates, penaltyMarks, runs } from '../db/schema.js';
import { conflictMessage, lastChange, record } from '../race/cells.js';
import { ChangeBus } from '../times/bus.js';

type MarkRow = typeof penaltyMarks.$inferSelect;

/** A mark's cell in the history: `mark:<run>:<gate>:<judge>` (the judge's name encoded). */
export const markCell = (runId: string, gate: number, judge: string) => `mark:${runId}:${gate}:${encodeURIComponent(judge)}`;

const toMark = (m: MarkRow): PenaltyMark => ({
  runId: m.runId, gate: m.gate, judge: m.judge, value: m.value as Penalty | null, device: m.device, version: m.version, at: m.at.toISOString(),
});

/**
 * Gate penalties. Each person's mark is their own cell (run × gate × judge), so judges never wait
 * for or conflict with each other; a gate's penalty, Pen, Total, ranks and outstanding gates are
 * worked out when read, with the rules in packages/slalom-rules.
 */
@Injectable()
export class PenaltiesService {
  constructor(@Inject(DB) private readonly db: Db, private readonly bus: ChangeBus) {}

  /** Mark a gate for a run as `judge` (null takes the mark back), if the mark is still at `version`. */
  async mark(by: Actor, req: { runId: string; gate: number; value: Penalty | null; version: number; device: string }): Promise<PenaltyMark> {
    const [run] = await this.db.select().from(runs).where(eq(runs.id, req.runId));
    if (!run) throw new NotFoundException('No such run');
    const [g] = await this.db.select().from(gates).where(and(eq(gates.setId, run.setId), eq(gates.number, req.gate)));
    if (!g) throw new BadRequestException(`This run's course has no gate ${req.gate}`);
    const judge = by.id;
    const cell = markCell(run.id, req.gate, judge);
    const key = and(eq(penaltyMarks.runId, run.id), eq(penaltyMarks.gate, req.gate), eq(penaltyMarks.judge, judge));
    const out = await this.db.transaction(async (tx) => {
      const [cur] = await tx.select().from(penaltyMarks).where(key).for('update');
      const now = cur?.value ?? null, version = cur?.version ?? 0;
      if (now === req.value && (cur || req.value === null)) return cur ? toMark(cur) : null;
      if (version !== req.version) {
        const last = await lastChange(tx, cell);
        throw new ConflictException({
          message: conflictMessage(`your mark at gate ${req.gate} for bib ${run.bib}`, now === null ? '' : String(now), last),
          current: { value: now, version, by: last?.by ?? null, at: last?.at.toISOString() ?? null },
        } satisfies CellConflict);
      }
      const vals = { value: req.value, device: req.device, version: version + 1, at: new Date() };
      let row: MarkRow | undefined;
      try {
        [row] = cur
          ? await tx.update(penaltyMarks).set(vals).where(key).returning()
          : await tx.insert(penaltyMarks).values({ runId: run.id, gate: req.gate, judge, eventId: run.eventId, ...vals }).returning();
      } catch (e) {
        // Two devices of the same judge marking the same gate for the first time at once.
        if ((e as { cause?: { code?: string } }).cause?.code === '23505') throw new ConflictException({ message: `You marked gate ${req.gate} for bib ${run.bib} on another device a moment ago. It's showing now.` });
        throw e;
      }
      await record(tx, { eventId: run.eventId, actor: by.name, actorId: by.id, action: randomUUID(), reason: req.device }, cell, now, req.value, row!.version);
      return toMark(row!);
    });
    this.bus.changed(run.eventId);
    return out ?? { runId: run.id, gate: req.gate, judge, value: null, device: req.device, version: 0, at: new Date().toISOString() };
  }

  /** Every mark in an event, each gate's penalty, and each run's Pen, Total, rank and outstanding gates. */
  async forEvent(eventId: string, d: { sets: RunSet[]; runs: Run[]; points: TimingPoint[]; times: RunTime[]; elapsed: { runId: string; seconds: string }[] }):
    Promise<{ marks: PenaltyMark[]; gates: GateResult[]; results: RunResult[] }> {
    const rows = await this.db.select().from(penaltyMarks).where(eq(penaltyMarks.eventId, eventId));
    const byCell = new Map<string, Penalty[]>();
    for (const m of rows) if (m.value !== null) (byCell.get(`${m.runId}|${m.gate}`) ?? byCell.set(`${m.runId}|${m.gate}`, []).get(`${m.runId}|${m.gate}`)!).push(m.value as Penalty);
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
        const p = gatePenalty(byCell.get(`${r.id}|${g}`) ?? []);
        gp.push(p);
        if (p.value !== null) gateResults.push({ runId: r.id, gate: g, value: p.value, votes: p.votes, split: p.split, tie: p.tie });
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
