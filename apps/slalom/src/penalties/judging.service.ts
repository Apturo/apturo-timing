import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ForbiddenException, HttpException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { JoinedJudging, JudgeMarksRequest, JudgeRace, Judging, JudgingLink } from '@apturo-timing/slalom-client';
import { boardRun, latestEntry, type Penalty } from '@apturo-timing/slalom-rules';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Person } from '../common/actor.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { events, judgeLinks, judgePasses, penaltyMarks, runs } from '../db/schema.js';
import { RaceService } from '../race/race.service.js';
import { ChangeBus } from '../times/bus.js';
import { entryOf, type MarkRow } from './marks.js';
import { PenaltiesService } from './penalties.service.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** A race nobody's phone has asked about for this long is forgotten. */
const IDLE_MS = 5 * 60_000;

/** A phone that has asked this recently is there (one in a pocket asks every 15 seconds, if at all). */
const HERE_MS = 45_000;
/** How often being there is written down, while the gates stay the same. */
const SEEN_MS = 15_000;

/** The judge a request is from. */
export interface Judge { passId: string; judge: string; name: string; eventId: string; gates: number[]; seenAt: Date }

export interface Refused { runId: string; gate: number; message: string; locked?: boolean }

/** What every judge of a race sees, worked out once per change however many phones ask. */
interface Shared { race: Omit<JudgeRace, 'rev' | 'marks'>; marks: Map<string, MarkRow[]> }
interface Kept { rev: string; data: Shared | null; stale: boolean; busy: Promise<void> | null; usedAt: number; off: () => void }

/**
 * Judges' phones. A judge isn't one of the race's people: the race's judging link gives a phone a
 * pass that only works here, for reading who is racing and entering penalties. So the run sheet,
 * times, start lists and setup stay closed to them. With crowd judging anyone with the link can
 * judge, giving a name; otherwise judges sign in with Apturo first (on a laptop, a name is enough).
 */
@Injectable()
export class JudgingService {
  private readonly kept = new Map<string, Kept>();

  constructor(
    @Inject(DB) private readonly db: Db, @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig,
    private readonly race: RaceService, private readonly penalties: PenaltiesService, private readonly bus: ChangeBus,
  ) {}

  // ---------- the race's officials ----------

  async view(eventId: string): Promise<Judging> {
    const [l] = await this.db.select().from(judgeLinks).where(eq(judgeLinks.eventId, eventId));
    const rows = l ? await this.db.select().from(judgePasses).where(eq(judgePasses.linkId, l.id)).orderBy(asc(judgePasses.createdAt)) : [];
    return { link: l ? { token: l.token, madeBy: l.madeBy, madeAt: l.madeAt.toISOString() } : null, judges: judgesOf(rows) };
  }

  async newLink(eventId: string, by: string): Promise<Judging> {
    const [e] = await this.db.select({ id: events.id }).from(events).where(eq(events.id, eventId));
    if (!e) throw new NotFoundException('No such event');
    await this.db.transaction(async (tx) => {
      await tx.delete(judgeLinks).where(eq(judgeLinks.eventId, eventId));
      await tx.insert(judgeLinks).values({ eventId, token: `jl_${randomBytes(18).toString('base64url')}`, madeBy: by });
    });
    return this.view(eventId);
  }

  async stop(eventId: string): Promise<void> {
    await this.db.delete(judgeLinks).where(eq(judgeLinks.eventId, eventId));
  }

  // ---------- a judge's phone ----------

  private needsSignIn(crowd: boolean): boolean { return this.config.SLALOM_MODE === 'network' && !crowd; }

  private async find(token: string) {
    const [l] = await this.db.select({ link: judgeLinks, name: events.name, crowd: events.crowdJudging }).from(judgeLinks)
      .innerJoin(events, eq(events.id, judgeLinks.eventId)).where(eq(judgeLinks.token, token));
    if (!l) throw new NotFoundException('This judging code doesn\'t work any more. Ask the race organiser for the new one.');
    return l;
  }

  async link(token: string, person: Person | null): Promise<JudgingLink> {
    const l = await this.find(token);
    return { eventId: l.link.eventId, eventName: l.name, signIn: !person && this.needsSignIn(l.crowd), you: person?.name ?? null };
  }

  async join(token: string, person: Person | null, typed: string | undefined): Promise<JoinedJudging> {
    const l = await this.find(token);
    if (!person && this.needsSignIn(l.crowd)) throw new UnauthorizedException('Sign in with Apturo to judge this race');
    const name = person?.name ?? typed;
    if (!name) throw new ForbiddenException('Type your name first');
    const pass = `jp_${randomBytes(24).toString('base64url')}`;
    await this.db.insert(judgePasses).values({ linkId: l.link.id, personId: person?.id ?? null, judge: person?.id ?? `phone:${randomUUID()}`, name, passHash: sha256(pass) });
    return { eventId: l.link.eventId, eventName: l.name, name, pass };
  }

  /** Whose pass this is. Refused once the link is stopped, or if the race has come to ask its judges to sign in. */
  async judge(pass: unknown): Promise<Judge> {
    const [p] = typeof pass === 'string' && pass.startsWith('jp_')
      ? await this.db.select({ passId: judgePasses.id, gates: judgePasses.gates, seenAt: judgePasses.seenAt, judge: judgePasses.judge, name: judgePasses.name, personId: judgePasses.personId, eventId: judgeLinks.eventId, crowd: events.crowdJudging }).from(judgePasses)
        .innerJoin(judgeLinks, eq(judgeLinks.id, judgePasses.linkId)).innerJoin(events, eq(events.id, judgeLinks.eventId)).where(eq(judgePasses.passHash, sha256(pass)))
      : [];
    if (!p) throw new UnauthorizedException('Judging has stopped, or there\'s a new code. Scan the race\'s judging code again.');
    if (!p.personId && this.needsSignIn(p.crowd)) throw new UnauthorizedException('This race now asks its judges to sign in. Scan the race\'s judging code again.');
    return p;
  }

  /** The phone is there, judging these gates. */
  async seen(j: Judge, gates: number[], now = Date.now()): Promise<void> {
    if (now - j.seenAt.getTime() < SEEN_MS && String(gates) === String(j.gates)) return;
    await this.db.update(judgePasses).set({ gates, seenAt: new Date(now) }).where(eq(judgePasses.id, j.passId));
  }

  async raceFor(j: Judge, rev: string | undefined): Promise<JudgeRace | null> {
    const k = await this.load(j.eventId);
    if (k.rev === rev) return null;
    const { race, marks } = k.data!;
    const out: JudgeRace['marks'] = [];
    for (const rows of marks.values()) {
      const m = race.crowd ? rows.find((x) => x.judge === j.judge) : latestEntry(rows.map(entryOf));
      if (m && m.value !== null) out.push({ runId: rows[0]!.runId, gate: rows[0]!.gate, value: m.value as Penalty, mine: m.judge === j.judge });
    }
    return { rev: k.rev, ...race, marks: out };
  }

  async mark(j: Judge, marks: JudgeMarksRequest['marks'], now = Date.now()): Promise<{ refused: Refused[] }> {
    const ours = new Set((await this.db.select({ id: runs.id }).from(runs).where(and(eq(runs.eventId, j.eventId), inArray(runs.id, marks.map((m) => m.runId))))).map((r) => r.id));
    const refused: Refused[] = [];
    for (const m of marks) {
      if (!ours.has(m.runId)) { refused.push({ runId: m.runId, gate: m.gate, message: 'That boat isn\'t in this race any more' }); continue; }
      try {
        await this.penalties.mark({ id: j.judge, name: j.name }, { runId: m.runId, gate: m.gate, value: m.value, version: 0, device: 'phone' }, { tapped: new Date(now - m.agoMs) });
      } catch (e) {
        // The course changed or the boat was removed. Anything else: the phone keeps it and tries again.
        if (!(e instanceof HttpException) || e.getStatus() >= 500) throw e;
        const r = e.getResponse();
        refused.push({ runId: m.runId, gate: m.gate, message: e.message, locked: typeof r === 'object' && (r as { locked?: boolean }).locked === true });
      }
    }
    return { refused };
  }

  private async load(id: string): Promise<Kept> {
    const now = Date.now();
    for (const [key, x] of this.kept) if (key !== id && now - x.usedAt > IDLE_MS) { x.off(); this.kept.delete(key); }
    let k = this.kept.get(id);
    if (!k) {
      const made: Kept = { rev: '', data: null, stale: true, busy: null, usedAt: now, off: this.bus.on(id, () => { made.stale = true; }) };
      this.kept.set(id, k = made);
    }
    const at = k;
    at.usedAt = now;
    // Again if something changed meanwhile, so nobody is shown a race from before their own mark.
    for (let i = 0; i < 5 && (at.stale || at.busy); i++) {
      at.busy ??= (async () => {
        at.stale = false;
        try { at.data = await this.workOut(id); at.rev = randomBytes(6).toString('hex'); } catch (e) { at.stale = true; throw e; }
      })().finally(() => { at.busy = null; });
      await at.busy;
    }
    return at;
  }

  private async workOut(eventId: string): Promise<Shared> {
    const [[e], d] = await Promise.all([this.db.select({ hideNames: events.hideNames }).from(events).where(eq(events.id, eventId)), this.race.detail(eventId)]);
    const crowd = d.event.crowdJudging, setId = boardRun(d), set = d.sets.find((s) => s.id === setId);
    const at = (role: string) => { const p = d.points.find((x) => x.role === role)?.id; return new Set(d.times.filter((t) => t.pointId === p && t.time).map((t) => t.runId)); };
    const started = at('start'), finished = at('finish');
    const cls = new Map(d.classes.map((c) => [c.id, c.name]));
    const boats = d.runs.filter((r) => r.setId === setId);
    const rows = boats.length ? await this.db.select().from(penaltyMarks).where(and(eq(penaltyMarks.eventId, eventId), inArray(penaltyMarks.runId, boats.map((b) => b.id)))) : [];
    const marks = new Map<string, MarkRow[]>();
    for (const m of rows) { const key = `${m.runId}|${m.gate}`; (marks.get(key) ?? marks.set(key, []).get(key)!).push(m); }
    return {
      marks,
      race: {
        eventName: d.event.name, crowd,
        run: set ? { id: set.id, name: set.name, live: d.event.liveSetId === set.id, locked: !!set.lockedAt } : null,
        gates: set?.gates.length ?? 0,
        sections: (set?.sections ?? []).map((s) => ({ number: s.number, first: s.first, last: s.last })),
        boats: boats.map((r) => ({
          // Anyone can be a crowd judge, so a race that hides its names from the public hides them here too.
          runId: r.id, bib: r.bib, name: crowd && e?.hideNames ? null : r.name, cls: r.classId ? cls.get(r.classId) ?? null : null, sched: r.sched,
          state: r.status === 'DNS' ? 'out' as const : finished.has(r.id) || r.status ? 'done' as const : started.has(r.id) ? 'course' as const : 'wait' as const,
        })),
      },
    };
  }
}

/** One line a judge, however many phones they've joined with: the gates of those there now, or of the last one seen. */
function judgesOf(rows: (typeof judgePasses.$inferSelect)[], now = Date.now()): Judging['judges'] {
  const by = new Map<string, typeof rows>();
  for (const r of rows) (by.get(r.judge) ?? by.set(r.judge, []).get(r.judge)!).push(r);
  return [...by.values()].map((l) => {
    const here = l.filter((r) => now - r.seenAt.getTime() < HERE_MS);
    const from = here.length ? here : [l.reduce((a, b) => (b.seenAt > a.seenAt ? b : a))];
    return { name: l.at(-1)!.name, gates: [...new Set(from.flatMap((r) => r.gates))].sort((a, b) => a - b), here: here.length > 0 };
  });
}
