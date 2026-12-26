import { randomUUID } from 'node:crypto';
import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { ReadableSite } from '@apturo-timing/ledger-client';
import {
  delayFrom, fillBibs, nextBib, parseBibList, parseClock, parseEntryList, parseMinutes, renumber, type Row, scheduleFrom,
} from '@apturo-timing/race-sheet';
import {
  type AddRunsRequest, type AddRunsResponse, Bib, type CellChange, ClassRule, ChannelRef, type ChangesResponse, type CopyCompetitors, type Course, type PromoteRequest,
  type CreateEventRequest, type CreatePointRequest, type CreateSetRequest, type EntryRow, type EventDetail, type EventSummary, type Gate, type LockResponse,
  type RaceListItem, Role, type Run, RunStatus, type RunSet, Sched, type Section, type SlalomClass, type TimingPoint,
} from '@apturo-timing/slalom-client';
import { fitSections, promotionFrom, promotionList, sectionRanges, templateFor, raceType } from '@apturo-timing/slalom-rules';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../db/db.module.js';
import { classes, entries, events, gates, impulses, paddlers, raceDrafts, penaltyMarks, runs, runTimes, sections, sets, timingPoints } from '../db/schema.js';
import { LedgerLink } from '../ledger-link.js';
import { PenaltiesService } from '../penalties/penalties.service.js';
import { ChangeBus } from '../times/bus.js';
import { TimesService } from '../times/times.service.js';
import { endOfDayIn } from '../events/dates.js';
import { entriesState, toPage } from '../events/pages.js';
import { cellKey, forceCell, historySeq, record, refuseStale, type Tx, type Who, writeCell } from './cells.js';

type EventRow = typeof events.$inferSelect;
type RunRow = typeof runs.$inferSelect;
type PaddlerRow = typeof paddlers.$inferSelect;

const toEvent = (e: EventRow): EventSummary => ({
  id: e.id, name: e.name, date: e.date, timeZone: e.timeZone, liveSetId: e.liveSetId, createdBy: e.createdBy,
  createdAt: e.createdAt.toISOString(), version: e.version, liveVersion: e.liveVersion,
  siteId: e.siteId, siteName: e.siteName, configId: e.configId, configName: e.configName, configVersion: e.configVersion,
  slug: e.slug, published: !!e.publishedAt, crowdJudging: e.crowdJudging, crowdVersion: e.crowdVersion, raceType: e.raceType,
  lockedAt: e.lockedAt?.toISOString() ?? null, lockedBy: e.lockedBy,
});
const toPoint = (p: typeof timingPoints.$inferSelect): TimingPoint => ({
  id: p.id, name: p.name, role: p.role, channels: p.channels, position: p.position, version: p.version,
});
const toClass = (c: typeof classes.$inferSelect): SlalomClass => ({
  id: c.id, name: c.name, position: c.position, version: c.version, rule: c.rule ?? null, limit: c.entryLimit ?? null,
});
/** A ready-made class's rule, for a class of that name (K1W U16…). */
const ruleFor = (name: string): ClassRule | null => {
  const t = templateFor(name);
  return t ? { boat: t.boat, category: t.category, minAge: t.minAge, maxAge: t.maxAge, ageBy: t.ageBy } : null;
};
const toRun = (r: RunRow, p: PaddlerRow): Run => ({
  id: r.id, setId: r.setId, bib: r.bib, paddlerId: p.id, name: p.name, club: p.club, classId: r.classId, sched: r.sched,
  label: r.label, status: r.status, note: r.note,
  versions: {
    order: r.positionVersion, bib: r.bibVersion, name: p.version, club: p.version, class: r.classVersion, sched: r.schedVersion,
    label: r.labelVersion, status: r.statusVersion, note: r.noteVersion,
  },
});
/** A run as the race sheet's shared rules see it (bibs, start times). */
const asRow = (r: RunRow): Row => ({ id: r.id, bib: r.bib, name: '', sched: r.sched, label: r.label, status: r.status === 'DSQ' ? 'DNF' : r.status, locked: false, copied: false });

/** 10:00 → 10:00:00, the way the race sheet keeps scheduled starts. */
const normSched = (s: string) => (s && s.split(':').length === 2 ? `${s}:00` : s);

/** A value for a field, checked; a 400 with the reason otherwise. */
function check<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new BadRequestException(r.error.issues[0]?.message ?? 'Invalid value');
  return r.data;
}

/** The gates and sections of a course, checked: sections are in order, don't overlap and cover every gate. */
function course(c: z.output<typeof Course>): { gates: Gate[]; sections: Section[] } {
  const gs: Gate[] = typeof c.gates === 'number'
    ? Array.from({ length: c.gates }, (_, i) => ({ number: i + 1, kind: 'down' as const }))
    : [...c.gates].sort((a, b) => a.number - b.number);
  gs.forEach((g, i) => { if (g.number !== i + 1) throw new BadRequestException('Gates are numbered 1, 2, 3… with none missing'); });
  const secs = c.sections.map((s, i) => ({ number: i + 1, first: s.first, last: s.last }));
  let next = 1;
  for (const s of secs) {
    if (s.first !== next || s.last < s.first || s.last > gs.length) {
      throw new BadRequestException(`Sections split the course in order: section ${s.number} should start at gate ${next} and end at or before gate ${gs.length}`);
    }
    next = s.last + 1;
  }
  if (secs.length && next !== gs.length + 1) throw new BadRequestException(`The sections stop at gate ${next - 1}: every gate needs a section (the course has ${gs.length})`);
  return { gates: gs, sections: secs };
}

@Injectable()
export class RaceService {
  constructor(
    @Inject(DB) private readonly db: Db, private readonly times: TimesService, private readonly bus: ChangeBus,
    private readonly penalties: PenaltiesService, private readonly ledger: LedgerLink,
  ) {}

  // ---------- reading ----------

  /** Events, newest first: all of them, or only these ids. */
  async list(ids: string[] | null = null): Promise<RaceListItem[]> {
    if (ids && !ids.length) return [];
    const rows = await this.db.select().from(events).where(ids ? inArray(events.id, ids) : undefined).orderBy(sql`${events.date} DESC NULLS LAST`, desc(events.createdAt));
    if (!rows.length) return [];
    const shown = rows.map((r) => r.id);
    const [entered, perSet] = await Promise.all([
      this.db.select({ id: entries.eventId, n: count() }).from(entries).where(and(inArray(entries.eventId, shown), isNull(entries.withdrawnAt))).groupBy(entries.eventId),
      this.db.select({ id: sets.eventId, n: count(runs.id) }).from(sets).leftJoin(runs, eq(runs.setId, sets.id)).where(inArray(sets.eventId, shown)).groupBy(sets.eventId, sets.id),
    ]);
    const now = new Date();
    return rows.map((e) => {
      const own = perSet.filter((x) => x.id === e.id);
      return {
        ...toEvent(e), endDate: e.endDate, venue: e.venue, entriesCloseAt: e.entriesCloseAt?.toISOString() ?? null, entriesState: entriesState(e, now),
        entered: entered.find((x) => x.id === e.id)?.n ?? 0, sets: own.length, boats: Math.max(0, ...own.map((x) => x.n)),
      };
    });
  }

  private async eventRow(db: Db | Tx, id: string): Promise<EventRow> {
    const [e] = await db.select().from(events).where(eq(events.id, id));
    if (!e) throw new NotFoundException('No such event');
    return e;
  }

  private async setsOf(db: Db | Tx, eventId: string): Promise<RunSet[]> {
    const ss = await db.select().from(sets).where(eq(sets.eventId, eventId)).orderBy(asc(sets.position));
    if (!ss.length) return [];
    const ids = ss.map((s) => s.id);
    const [gs, secs] = await Promise.all([
      db.select().from(gates).where(inArray(gates.setId, ids)).orderBy(asc(gates.number)),
      db.select().from(sections).where(inArray(sections.setId, ids)).orderBy(asc(sections.number)),
    ]);
    return ss.map((s) => ({
      id: s.id, name: s.name, position: s.position, version: s.version, courseVersion: s.courseVersion,
      lockedAt: s.lockedAt?.toISOString() ?? null, lockedBy: s.lockedBy,
      gates: gs.filter((g) => g.setId === s.id).map((g) => ({ number: g.number, kind: g.kind })),
      sections: secs.filter((x) => x.setId === s.id).map((x) => ({ number: x.number, first: x.firstGate, last: x.lastGate })),
    }));
  }

  private async runsOf(db: Db | Tx, where: { eventId?: string; setId?: string; ids?: string[] }): Promise<Run[]> {
    const cond = where.ids ? inArray(runs.id, where.ids) : where.setId ? eq(runs.setId, where.setId) : eq(runs.eventId, where.eventId!);
    const rows = await db.select({ r: runs, p: paddlers }).from(runs).innerJoin(paddlers, eq(paddlers.id, runs.paddlerId))
      .where(cond).orderBy(asc(runs.setId), asc(runs.position));
    return rows.map(({ r, p }) => toRun(r, p));
  }

  private async run(db: Db | Tx, id: string): Promise<Run> {
    const [r] = await this.runsOf(db, { ids: [id] });
    if (!r) throw new NotFoundException('No such run');
    return r;
  }

  async detail(id: string): Promise<EventDetail> {
    const e = await this.eventRow(this.db, id);
    const [points, cls, ss, rs, seq] = await Promise.all([
      this.db.select().from(timingPoints).where(eq(timingPoints.eventId, id)).orderBy(asc(timingPoints.position)),
      this.db.select().from(classes).where(eq(classes.eventId, id)).orderBy(asc(classes.position)),
      this.setsOf(this.db, id),
      this.runsOf(this.db, { eventId: id }),
      historySeq(this.db, id),
    ]);
    // Runs grouped by set in the sets' order, each in start order.
    const order = new Map(ss.map((s, i) => [s.id, i]));
    rs.sort((a, b) => (order.get(a.setId) ?? 0) - (order.get(b.setId) ?? 0));
    const t = await this.times.forEvent(id, ss.map((s) => s.id));
    const pts = points.map(toPoint);
    const p = await this.penalties.forEvent(id, { crowd: e.crowdJudging, sets: ss, runs: rs, points: pts, times: t.times, elapsed: t.elapsed });
    return { event: toEvent(e), points: pts, classes: cls.map(toClass), sets: ss, runs: rs, ...t, ...p, page: toPage(e), historySeq: seq };
  }

  // ---------- events ----------

  /** Make a race with everything asked for, or nothing at all. `owner`: whose unfinished New race it may come from. */
  async createEvent(actor: string, req: z.output<typeof CreateEventRequest>, owner = actor): Promise<EventDetail> {
    const setup = req.fromConfig ? await this.siteSetup(req.fromConfig) : null;
    const id = await this.db.transaction(async (tx) => {
      if (req.draftId) {
        // Pressed twice, or finished on another device: one race, not two.
        const gone = await tx.delete(raceDrafts).where(and(eq(raceDrafts.id, req.draftId), eq(raceDrafts.ownerId, owner))).returning({ id: raceDrafts.id });
        if (!gone.length) throw new ConflictException({ message: 'This race has been created or discarded already. Look under Your races.' });
      }
      const timeZone = req.timeZone ?? setup?.site.timeZone ?? null;
      const [e] = await tx.insert(events).values({
        name: req.name, date: req.date ?? null, timeZone, createdBy: actor, venue: req.venue ?? '', hideNames: req.hideNames ?? false,
        entriesCloseAt: req.entriesCloseDay ? endOfDayIn(req.entriesCloseDay, timeZone) : null,
      }).returning();
      const who: Who = { eventId: e!.id, actor, reason: 'created' };
      await record(tx, who, cellKey('event', e!.id), null, { name: req.name }, 1);
      if (req.copyFrom) await this.copySetup(tx, req.copyFrom, e!.id, who);
      if (setup) await this.writeSiteSetup(tx, e!.id, setup, who);
      await this.fitSetup(tx, e!.id, req, who);
      return e!.id;
    });
    return this.detail(id);
  }

  /** Timing points from a site's setup in the ledger, for a race that has none yet. */
  async useSiteSetup(eventId: string, actor: string, ref: { siteId: string; configId: string }): Promise<EventDetail> {
    const setup = await this.siteSetup(ref);
    await this.db.transaction(async (tx) => {
      await this.eventRow(tx, eventId);
      const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(timingPoints).where(eq(timingPoints.eventId, eventId));
      if (n!.n > 0) throw new ConflictException('This race has timing points already. Remove them first to use a site\'s setup instead.');
      await this.writeSiteSetup(tx, eventId, setup, { eventId, actor, reason: 'added' });
    });
    this.bus.changed(eventId);
    return this.detail(eventId);
  }

  /** A site and one of its setups, read fresh from the ledger (never taken from the browser). */
  private async siteSetup(ref: { siteId: string; configId: string }): Promise<{ site: ReadableSite; config: ReadableSite['configs'][number] }> {
    let list: ReadableSite[];
    try {
      list = await this.ledger.client.readableSites();
    } catch {
      this.ledger.wake();
      throw new BadGatewayException('Can\'t read the site\'s setup from the ledger right now. If it was asleep it\'s starting: try again in a minute.');
    }
    const site = list.find((s) => s.id === ref.siteId);
    const config = site?.configs.find((c) => c.id === ref.configId);
    if (!site || !config) throw new NotFoundException('That site\'s setup isn\'t in the ledger, or uses uploaders this app can\'t read');
    return { site, config };
  }

  /** Each of the setup's time columns (but ignored ones) becomes a timing point, with its channels in the same order. */
  /** The classes, number of runs and gates asked for, over whatever was copied. */
  private async fitSetup(tx: Tx, eventId: string, req: z.output<typeof CreateEventRequest>, who: Who): Promise<void> {
    if (req.classes) {
      const want = new Set(req.classes.map((n) => n.toLowerCase()));
      const have = await tx.select().from(classes).where(eq(classes.eventId, eventId));
      const extra = have.filter((c) => !want.has(c.name.toLowerCase())).map((c) => c.id);
      if (extra.length) await tx.delete(classes).where(inArray(classes.id, extra));
      await this.newClasses(tx, eventId, who.actor, req.classes);
    }
    if (req.raceType) {
      await tx.delete(sets).where(eq(sets.eventId, eventId));
      await tx.insert(sets).values(raceType(req.raceType)!.runs.map((r, i) => ({ eventId, name: r.name, position: i + 1 })));
      await tx.update(events).set({ raceType: req.raceType }).where(eq(events.id, eventId));
    }
    if (req.runs !== undefined) {
      const have = await this.setsOf(tx, eventId);
      const extra = have.slice(req.runs).map((s) => s.id);
      if (extra.length) await tx.delete(sets).where(inArray(sets.id, extra));
      const last = have.slice(0, req.runs).at(-1);
      const names = new Set(have.map((s) => s.name.toLowerCase()));
      for (let i = have.length, k = i + 1; i < req.runs; i++, k++) {
        while (names.has(`run ${k}`)) k++;
        const [s] = await tx.insert(sets).values({ eventId, name: `Run ${k}`, position: (have.at(-1)?.position ?? 0) + i - have.length + 1 }).returning();
        await this.writeCourse(tx, s!.id, { gates: last?.gates ?? [], sections: last?.sections ?? [] });
      }
    }
    if (req.gates !== undefined) {
      for (const s of await this.setsOf(tx, eventId)) {
        if (s.gates.length === req.gates) continue;
        const kinds = new Map(s.gates.map((g) => [g.number, g.kind]));
        const starts = fitSections(req.gates, s.sections.map((x) => x.first));
        await this.writeCourse(tx, s.id, {
          gates: Array.from({ length: req.gates }, (_, i) => ({ number: i + 1, kind: kinds.get(i + 1) ?? 'down' })),
          sections: sectionRanges(req.gates, starts).map((x, i) => ({ number: i + 1, ...x })),
        });
      }
    }
  }

  private async writeSiteSetup(tx: Tx, eventId: string, s: { site: ReadableSite; config: ReadableSite['configs'][number] }, who: Who): Promise<void> {
    const cols = s.config.columns.filter((c) => c.role !== 'ignored');
    if (cols.length) {
      await tx.insert(timingPoints).values(cols.map((c, i) => ({
        eventId, name: c.name.trim().slice(0, 40) || c.role, role: c.role as 'start' | 'split' | 'finish', channels: c.channels, position: i + 1,
      })));
    }
    await tx.update(events).set({
      siteId: s.site.id, siteName: s.site.name, configId: s.config.id, configName: s.config.name, configVersion: s.config.version,
    }).where(eq(events.id, eventId));
    await record(tx, who, cellKey('event', eventId, 'setup'), null, { site: s.site.name, setup: s.config.name, version: s.config.version }, null);
  }

  /** Another event's timing points, classes, sets (with their courses) and way of judging, never its runs. */
  private async copySetup(tx: Tx, fromId: string, toId: string, who: Who): Promise<void> {
    const from = await this.eventRow(tx, fromId);
    // Same place, same setup: it still says where its timing points came from.
    await tx.update(events).set({
      siteId: from.siteId, siteName: from.siteName, configId: from.configId, configName: from.configName, configVersion: from.configVersion,
      crowdJudging: from.crowdJudging, raceType: from.raceType,
    }).where(eq(events.id, toId));
    const pts = await tx.select().from(timingPoints).where(eq(timingPoints.eventId, fromId));
    if (pts.length) await tx.insert(timingPoints).values(pts.map((p) => ({ eventId: toId, name: p.name, role: p.role, channels: p.channels, position: p.position })));
    const cls = await tx.select().from(classes).where(eq(classes.eventId, fromId));
    if (cls.length) await tx.insert(classes).values(cls.map((c) => ({ eventId: toId, name: c.name, position: c.position, rule: c.rule, entryLimit: c.entryLimit })));
    for (const s of await this.setsOf(tx, fromId)) {
      const [n] = await tx.insert(sets).values({ eventId: toId, name: s.name, position: s.position }).returning();
      await this.writeCourse(tx, n!.id, { gates: s.gates, sections: s.sections });
    }
    await record(tx, who, cellKey('event', toId, 'setup'), null, { copiedFrom: fromId }, null);
  }

  async changeEvent(id: string, actor: string, c: CellChange): Promise<EventSummary> {
    const value = c.field === 'name' ? check(z.string().trim().min(1).max(80), c.value)
      : c.field === 'date' ? check(z.iso.date().nullable(), c.value)
        : c.field === 'timeZone' ? check(z.string().max(64).nullable(), c.value)
          : c.field === 'crowdJudging' ? check(z.boolean(), c.value)
            : (() => { throw new BadRequestException('An event\'s name, date, timeZone or crowdJudging can be changed here'); })();
    const label = c.field === 'crowdJudging' ? 'crowd judging' : `the event's ${c.field === 'timeZone' ? 'time zone' : c.field}`;
    await this.db.transaction((tx) => writeCell(tx, { eventId: id, actor }, 'event', id, c.field, value, c.version, label));
    return toEvent(await this.eventRow(this.db, id));
  }

  /**
   * Delete a race for good, with everything in it: runs, times, penalties, entries, its event page
   * and its history. The people typed onto its start lists go too; registered paddlers belong to
   * their accounts and stay. Not while it's racing.
   */
  async removeEvent(id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [e] = await tx.select().from(events).where(eq(events.id, id)).for('update');
      if (!e) throw new NotFoundException('No such event');
      if (e.liveSetId) throw new ConflictException({ message: `${e.name} has a live run. Stop it first.` });
      if (e.lockedAt) throw new ConflictException({ message: `${e.name} is locked. Unlock it first.` });
      // Its locked runs go with it: a lead has typed "delete" for the whole race.
      await tx.execute(sql`SELECT set_config('slalom.deleting', 'on', true)`);
      // Taken before the race goes: its paddlers would only lose their race, not go with it.
      const theirs = await tx.select({ id: paddlers.id }).from(paddlers).where(eq(paddlers.eventId, id));
      await tx.delete(events).where(eq(events.id, id));
      if (theirs.length) await tx.delete(paddlers).where(inArray(paddlers.id, theirs.map((p) => p.id)));
    });
  }

  /** Make a set live (or none: stopped). Impulses then go to that set's runs. */
  async setLive(id: string, actor: string, setId: string | null, version: number): Promise<EventSummary> {
    if (setId) {
      const [s] = await this.db.select({ eventId: sets.eventId }).from(sets).where(eq(sets.id, setId));
      if (!s || s.eventId !== id) throw new NotFoundException('No such set in this event');
    }
    await this.db.transaction((tx) => writeCell(tx, { eventId: id, actor }, 'event', id, 'live', setId, version, 'which set is live'));
    this.bus.changed(id);
    return toEvent(await this.eventRow(this.db, id));
  }

  // ---------- locking ----------

  /**
   * Lock a run, or the whole race with every run in it. From then on the database refuses any
   * change to it (0021_locks.sql). The advisory locks wait for changes already on their way, so
   * each is either in before the lock or refused after it.
   */
  async lock(eventId: string, actor: string, req: { setId?: string; markMissing: boolean }): Promise<LockResponse> {
    const out = { dnf: 0, dns: 0 };
    await this.db.transaction(async (tx) => {
      const [e] = await tx.select().from(events).where(eq(events.id, eventId)).for('no key update');
      if (!e) throw new NotFoundException('No such event');
      if (!req.setId) await tx.execute(sql`SELECT pg_advisory_xact_lock(slalom.lock_key(${eventId}::uuid))`);
      const list = await tx.select().from(sets).where(req.setId ? eq(sets.id, req.setId) : eq(sets.eventId, eventId)).orderBy(asc(sets.id)).for('no key update');
      if (req.setId && !list.length) throw new NotFoundException('No such run');
      const live = list.find((s) => s.id === e.liveSetId);
      if (live) throw new ConflictException({ message: `${live.name} is live. Stop it before you lock ${req.setId ? 'it' : 'the race'}.` });
      const who: Who = { eventId, actor, reason: 'locked' }, at = new Date();
      for (const s of list) {
        if (s.lockedAt) continue;
        await tx.execute(sql`SELECT pg_advisory_xact_lock(slalom.lock_key(${s.id}::uuid))`);
        if (req.markMissing) {
          const rows = await tx.execute<{ id: string; status: string; timed: boolean; finished: boolean }>(sql`
            SELECT r.id, r.status, count(t.time) > 0 AS timed, count(t.time) FILTER (WHERE p.role = 'finish') > 0 AS finished
            FROM slalom.runs r LEFT JOIN slalom.run_times t ON t.run_id = r.id LEFT JOIN slalom.timing_points p ON p.id = t.point_id
            WHERE r.set_id = ${s.id} GROUP BY r.id`);
          // A run nobody raced says nothing about its boats.
          if (rows.rows.some((r) => r.timed)) {
            for (const r of rows.rows) {
              if (r.status || r.finished) continue;
              await forceCell(tx, who, 'run', r.id, 'status', r.timed ? 'DNF' : 'DNS');
              out[r.timed ? 'dnf' : 'dns']++;
            }
          }
        }
        await tx.update(sets).set({ lockedAt: at, lockedBy: actor }).where(eq(sets.id, s.id));
        await record(tx, who, cellKey('set', s.id, 'locked'), false, true, null);
      }
      if (!req.setId && !e.lockedAt) {
        await tx.update(events).set({ lockedAt: at, lockedBy: actor }).where(eq(events.id, eventId));
        await record(tx, who, cellKey('event', eventId, 'locked'), false, true, null);
      }
    });
    return out;
  }

  /** Unlock a run, or the race. Its runs stay locked, so only the one being corrected is opened. */
  async unlock(eventId: string, actor: string, setId?: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [e] = await tx.select().from(events).where(eq(events.id, eventId)).for('no key update');
      if (!e) throw new NotFoundException('No such event');
      const who: Who = { eventId, actor, reason: 'unlocked' };
      if (!setId) {
        if (!e.lockedAt) return;
        await tx.update(events).set({ lockedAt: null, lockedBy: null }).where(eq(events.id, eventId));
        await record(tx, who, cellKey('event', eventId, 'locked'), true, false, null);
        return;
      }
      if (e.lockedAt) throw new ConflictException({ message: 'The race is locked. Unlock the race first, then this run.' });
      const [s] = await tx.update(sets).set({ lockedAt: null, lockedBy: null }).where(and(eq(sets.id, setId), isNotNull(sets.lockedAt))).returning({ id: sets.id });
      if (s) await record(tx, who, cellKey('set', setId, 'locked'), true, false, null);
    });
  }

  // ---------- timing points ----------

  /** A channel belongs to one timing point of a race: refuse one another point already has. */
  private async refuseTaken(tx: Tx, eventId: string, channels: { uploaderId: string; channel: string }[], except?: string): Promise<void> {
    const seen = new Set<string>();
    for (const c of channels) {
      const k = `${c.uploaderId}|${c.channel}`;
      if (seen.has(k)) throw new BadRequestException(`${c.channel} is listed twice`);
      seen.add(k);
    }
    const others = (await tx.select().from(timingPoints).where(eq(timingPoints.eventId, eventId))).filter((p) => p.id !== except);
    for (const c of channels) {
      const p = others.find((o) => o.channels.some((x) => x.uploaderId === c.uploaderId && x.channel === c.channel));
      if (p) throw new ConflictException({ message: `${c.channel} is already ${p.name}'s. Take it off ${p.name} first.` });
    }
  }

  /**
   * When each of a race's timing point channels last fired (in the last three hours, test impulses
   * left out), for the setup's check that every one works.
   */
  async pointsFired(eventId: string): Promise<{ uploaderId: string; channel: string; lastAt: string }[]> {
    await this.eventRow(this.db, eventId);
    const pts = await this.db.select().from(timingPoints).where(eq(timingPoints.eventId, eventId));
    const chans = pts.flatMap((p) => p.channels);
    if (!chans.length) return [];
    const ups = [...new Set(chans.map((c) => c.uploaderId))];
    const rows = await this.db.select({ uploaderId: impulses.uploaderId, channel: impulses.channel, at: sql<string>`max(${impulses.receivedAt})` })
      .from(impulses)
      .where(and(inArray(impulses.uploaderId, ups), sql`${impulses.receivedAt} > now() - interval '3 hours'`, sql`not ('test' = any(${impulses.flags}))`))
      .groupBy(impulses.uploaderId, impulses.channel);
    return rows.filter((r) => chans.some((c) => c.uploaderId === r.uploaderId && c.channel === r.channel))
      .map((r) => ({ uploaderId: r.uploaderId, channel: r.channel, lastAt: new Date(r.at).toISOString() }));
  }

  async addPoint(eventId: string, actor: string, req: z.output<typeof CreatePointRequest>): Promise<TimingPoint> {
    await this.eventRow(this.db, eventId);
    return this.db.transaction(async (tx) => {
      await this.refuseTaken(tx, eventId, req.channels);
      // In course order: a new start goes after the starts, a split after the splits (before the finish), a finish at the end.
      const order = { start: 0, split: 1, finish: 2 } as const;
      const have = await tx.select({ role: timingPoints.role, position: timingPoints.position }).from(timingPoints)
        .where(eq(timingPoints.eventId, eventId)).orderBy(asc(timingPoints.position));
      // Just before the first point that comes later on the course (a split before the first finish), else at the end.
      const after = have.find((x) => order[x.role] > order[req.role]);
      const before = after ? have.filter((x) => x.position < after.position).at(-1) : have.at(-1);
      const position = before && after ? (before.position + after.position) / 2 : after ? after.position - 1 : (before?.position ?? 0) + 1;
      const [p] = await tx.insert(timingPoints).values({ eventId, name: req.name, role: req.role, channels: req.channels, position }).returning();
      await record(tx, { eventId, actor, reason: 'added' }, cellKey('point', p!.id), null, { name: req.name, role: req.role, channels: req.channels }, 1);
      return toPoint(p!);
    });
  }

  private async pointRow(id: string) {
    const [p] = await this.db.select().from(timingPoints).where(eq(timingPoints.id, id));
    if (!p) throw new NotFoundException('No such timing point');
    return p;
  }

  async changePoint(id: string, actor: string, c: CellChange): Promise<TimingPoint> {
    const p = await this.pointRow(id);
    const value = c.field === 'name' ? check(z.string().trim().min(1).max(80), c.value)
      : c.field === 'role' ? check(Role, c.value)
        : c.field === 'channels' ? check(z.array(ChannelRef).max(8), c.value)
          : c.field === 'position' ? check(z.number(), c.value)
            : (() => { throw new BadRequestException('A timing point\'s name, role, channels or position can be changed'); })();
    await this.db.transaction(async (tx) => {
      if (c.field === 'channels') await this.refuseTaken(tx, p.eventId, value as { uploaderId: string; channel: string }[], id);
      await writeCell(tx, { eventId: p.eventId, actor }, 'point', id, c.field, value, c.version, `${p.name}'s ${c.field}`);
    });
    return toPoint(await this.pointRow(id));
  }

  async removePoint(id: string, actor: string, version: number): Promise<void> {
    const p = await this.pointRow(id);
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(timingPoints).where(eq(timingPoints.id, id)).for('update');
      if (!row) return;
      if (row.version !== version) throw new ConflictException({ message: `${p.name} was changed a moment ago. Check it and try again.` });
      // Its times would go with it: never while a boat has one there.
      const [t] = await tx.select({ n: sql<number>`count(*)::int` }).from(runTimes).where(and(eq(runTimes.pointId, id), isNotNull(runTimes.time)));
      if (t!.n > 0) throw new ConflictException({ message: `${p.name} has times on ${t!.n} boat${t!.n === 1 ? '' : 's'}, so it can't be removed. Change its channels instead.` });
      await tx.delete(timingPoints).where(eq(timingPoints.id, id));
      await record(tx, { eventId: p.eventId, actor, reason: 'removed' }, cellKey('point', id), { name: p.name, role: p.role }, null, null);
    });
  }

  // ---------- classes ----------

  async addClass(eventId: string, actor: string, req: { name: string; rule?: ClassRule | null; limit?: number | null }): Promise<SlalomClass> {
    await this.eventRow(this.db, eventId);
    return this.db.transaction(async (tx) => {
      const [c] = await this.newClasses(tx, eventId, actor, [req.name], { rule: req.rule, limit: req.limit });
      if (!c) throw new ConflictException({ message: `There's already a class called ${req.name}` });
      return c;
    });
  }

  /** Add the classes not in the event yet (by name, ignoring case), in the order given. */
  private async newClasses(tx: Tx, eventId: string, actor: string, names: string[], with1: { rule?: ClassRule | null; limit?: number | null } = {}): Promise<SlalomClass[]> {
    const have = await tx.select().from(classes).where(eq(classes.eventId, eventId));
    const known = new Set(have.map((c) => c.name.toLowerCase()));
    let pos = Math.max(0, ...have.map((c) => c.position));
    const out: SlalomClass[] = [];
    for (const n of names) {
      if (!n || known.has(n.toLowerCase())) continue;
      known.add(n.toLowerCase());
      // A ready-made class (K1W U16…) knows who can enter it, unless the rule was given.
      const rule = with1.rule !== undefined ? with1.rule : ruleFor(n);
      const [c] = await tx.insert(classes).values({ eventId, name: n, position: ++pos, rule, entryLimit: with1.limit ?? null }).returning();
      await record(tx, { eventId, actor, reason: 'added' }, cellKey('class', c!.id), null, { name: n, rule, limit: with1.limit ?? null }, 1);
      out.push(toClass(c!));
    }
    return out;
  }

  private async classRow(id: string) {
    const [c] = await this.db.select().from(classes).where(eq(classes.id, id));
    if (!c) throw new NotFoundException('No such class');
    return c;
  }

  async changeClass(id: string, actor: string, c: CellChange): Promise<SlalomClass> {
    const cl = await this.classRow(id);
    const value = c.field === 'name' ? check(z.string().trim().min(1).max(24), c.value)
      : c.field === 'position' ? check(z.number(), c.value)
        : c.field === 'rule' ? check(ClassRule.nullable(), c.value)
          : c.field === 'limit' ? check(z.int().min(1).max(10000).nullable(), c.value)
            : (() => { throw new BadRequestException('A class\'s name, position, rule or limit can be changed'); })();
    try {
      await this.db.transaction((tx) => writeCell(tx, { eventId: cl.eventId, actor }, 'class', id, c.field, value, c.version, `the class ${cl.name}'s ${c.field}`));
    } catch (e) {
      if ((e as { cause?: { code?: string } }).cause?.code === '23505') throw new ConflictException({ message: `There's already a class called ${String(value)}` });
      throw e;
    }
    return toClass(await this.classRow(id));
  }

  async removeClass(id: string, actor: string, version: number): Promise<void> {
    const cl = await this.classRow(id);
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(classes).where(eq(classes.id, id)).for('update');
      if (!row) return;
      if (row.version !== version) throw new ConflictException({ message: `The class ${cl.name} was changed a moment ago. Check it and try again.` });
      const [used] = await tx.select({ n: sql<number>`count(*)::int` }).from(runs).where(eq(runs.classId, id));
      if (used!.n) throw new ConflictException({ message: `${used!.n} run${used!.n === 1 ? ' is' : 's are'} in ${cl.name}. Move them to another class first.` });
      await tx.delete(classes).where(eq(classes.id, id));
      await record(tx, { eventId: cl.eventId, actor, reason: 'removed' }, cellKey('class', id), { name: cl.name }, null, null);
    });
  }

  // ---------- sets and courses ----------

  private async writeCourse(tx: Tx, setId: string, c: { gates: Gate[]; sections: Section[] }): Promise<void> {
    await tx.delete(gates).where(eq(gates.setId, setId));
    await tx.delete(sections).where(eq(sections.setId, setId));
    if (c.gates.length) await tx.insert(gates).values(c.gates.map((g) => ({ setId, number: g.number, kind: g.kind })));
    if (c.sections.length) await tx.insert(sections).values(c.sections.map((s) => ({ setId, number: s.number, firstGate: s.first, lastGate: s.last })));
  }

  async addSet(eventId: string, actor: string, req: z.output<typeof CreateSetRequest>): Promise<{ set: RunSet; runs: Run[] }> {
    await this.eventRow(this.db, eventId);
    const crs = req.course ? course(req.course) : { gates: [], sections: [] };
    const setId = await this.db.transaction(async (tx) => {
      const [m] = await tx.select({ p: sql<number>`coalesce(max(${sets.position}), 0)` }).from(sets).where(eq(sets.eventId, eventId));
      const [s] = await tx.insert(sets).values({ eventId, name: req.name, position: Number(m?.p ?? 0) + 1 }).returning();
      const who: Who = { eventId, actor, reason: 'added' };
      await this.writeCourse(tx, s!.id, crs);
      await record(tx, who, cellKey('set', s!.id), null, { name: req.name, gates: crs.gates.length, sections: crs.sections.length }, 1);
      if (req.copyFrom) await this.copyCompetitors(tx, eventId, s!.id, req.copyFrom, who);
      return s!.id;
    });
    const set = (await this.setsOf(this.db, eventId)).find((s) => s.id === setId)!;
    return { set, runs: await this.runsOf(this.db, { setId }) };
  }

  /** Fill an empty set (a club race's second run, say) with another set's competitors. */
  async copyRuns(setId: string, actor: string, req: z.output<typeof CopyCompetitors>): Promise<Run[]> {
    await this.db.transaction(async (tx) => {
      const [s] = await tx.select().from(sets).where(eq(sets.id, setId)).for('update');
      if (!s) throw new NotFoundException('No such set');
      const [n] = await tx.select({ n: count() }).from(runs).where(eq(runs.setId, setId));
      if (n!.n) throw new ConflictException({ message: `${s.name} has boats in it already.` });
      await this.copyCompetitors(tx, s.eventId, setId, req, { eventId: s.eventId, actor, reason: 'added' });
    });
    return this.runsOf(this.db, { setId });
  }

  /** A new set's competitors from another set: each run's competitor, class and bib (or a fresh bib), in the same or reverse order. */
  private async copyCompetitors(tx: Tx, eventId: string, setId: string, c: z.output<typeof CopyCompetitors>, who: Who): Promise<void> {
    const [src] = await tx.select().from(sets).where(eq(sets.id, c.setId));
    if (!src || src.eventId !== eventId) throw new NotFoundException('No such set to copy from');
    const from = await tx.select().from(runs).where(eq(runs.setId, c.setId)).orderBy(asc(runs.position));
    const list = c.order === 'reverse' ? [...from].reverse() : from;
    let n = c.firstBib;
    const fresh = new Map<string, string>();
    for (const [i, r] of list.entries()) {
      // A competitor with two runs in the source set (same bib) keeps one bib in the new set.
      const bib = c.bibs === 'keep' ? r.bib : fresh.get(r.bib) ?? (fresh.set(r.bib, String(n++)), fresh.get(r.bib)!);
      const [x] = await tx.insert(runs).values({ eventId, setId, position: i + 1, bib, paddlerId: r.paddlerId, classId: r.classId }).returning();
      await record(tx, who, cellKey('run', x!.id), null, { bib, paddlerId: r.paddlerId, classId: r.classId, copiedFrom: r.id }, 1);
    }
  }

  /**
   * Fill an empty semi-final or final with who goes through, worked out here from the results as
   * they are now. Each keeps their bib and class. What was decided is kept in the history.
   */
  async promote(setId: string, actor: string, req: z.output<typeof PromoteRequest>): Promise<Run[]> {
    const s = await this.setRow(this.db, setId);
    const d = await this.detail(s.eventId);
    const p = promotionFrom(d, setId);
    if (!p) throw new BadRequestException(`Who's in ${s.name} doesn't depend on another run's results.`);
    const list = promotionList(p.classes, req);
    if (req.expect && JSON.stringify(req.expect) !== JSON.stringify(list.map((x) => x.runId))) {
      throw new ConflictException({ message: 'The results have changed since you looked. Check who goes through and try again.' });
    }
    if (!list.length) throw new BadRequestException('Nobody goes through yet: say how many in at least one class.');
    const from = new Map(d.runs.map((r) => [r.id, r]));
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(sets).where(eq(sets.id, setId)).for('update');
      if (!row) throw new NotFoundException('No such set');
      const [n] = await tx.select({ n: count() }).from(runs).where(eq(runs.setId, setId));
      if (n!.n) throw new ConflictException({ message: `${row.name} has boats in it already.` });
      const who: Who = { eventId: s.eventId, actor, reason: 'promoted' };
      for (const [i, x] of list.entries()) {
        const r = from.get(x.runId)!;
        const [made] = await tx.insert(runs).values({ eventId: s.eventId, setId, position: i + 1, bib: r.bib, paddlerId: r.paddlerId, classId: r.classId, sched: x.sched }).returning();
        await record(tx, who, cellKey('run', made!.id), null, { bib: r.bib, paddlerId: r.paddlerId, classId: r.classId, sched: x.sched, promotedFrom: r.id }, 1);
      }
      await record(tx, who, cellKey('set', setId, 'promotion'), null, { from: p.from, classes: req.classes, order: req.order, boats: list.length, ...(req.rule ? { rule: req.rule } : {}) }, null);
    });
    return this.runsOf(this.db, { setId });
  }

  /** Take them out again, all or none: only while none has a time, a penalty or a status in this run. */
  async undoPromotion(setId: string, actor: string, runIds: string[]): Promise<void> {
    const s = await this.setRow(this.db, setId);
    await this.db.transaction(async (tx) => {
      await tx.select({ id: sets.id }).from(sets).where(eq(sets.id, setId)).for('update');
      const rows = await tx.select().from(runs).where(and(eq(runs.setId, setId), inArray(runs.id, runIds))).for('update');
      const [m] = rows.length ? await tx.select({ n: count() }).from(penaltyMarks).where(inArray(penaltyMarks.runId, rows.map((r) => r.id))) : [{ n: 0 }];
      let begun = !!m!.n || rows.some((r) => r.status);
      for (const r of rows) begun ||= await this.times.hasTimes(tx, r.id);
      if (begun) throw new ConflictException({ message: `${s.name} has started, so nobody was taken out.` });
      const who: Who = { eventId: s.eventId, actor, reason: 'removed' };
      if (rows.length) await tx.delete(runs).where(inArray(runs.id, rows.map((r) => r.id)));
      for (const r of rows) await record(tx, who, cellKey('run', r.id), { bib: r.bib, paddlerId: r.paddlerId }, null, null);
      await record(tx, who, cellKey('set', setId, 'promotion'), { boats: rows.length }, null, null);
    });
  }

  private async setRow(db: Db | Tx, id: string) {
    const [s] = await db.select().from(sets).where(eq(sets.id, id));
    if (!s) throw new NotFoundException('No such set');
    return s;
  }

  async changeSet(id: string, actor: string, c: CellChange): Promise<RunSet> {
    const s = await this.setRow(this.db, id);
    const value = c.field === 'name' ? check(z.string().trim().min(1).max(40), c.value)
      : c.field === 'position' ? check(z.number(), c.value)
        : (() => { throw new BadRequestException('A set\'s name or position can be changed here; its course with PUT …/course'); })();
    await this.db.transaction((tx) => writeCell(tx, { eventId: s.eventId, actor }, 'set', id, c.field, value, c.version, `${s.name}'s ${c.field}`));
    return (await this.setsOf(this.db, s.eventId)).find((x) => x.id === id)!;
  }

  /**
   * Replace a set's gates and sections, if nobody changed them since `version`. (Once judges
   * mark gates, a course can only change before the set has marks.)
   */
  async setCourse(id: string, actor: string, req: z.output<typeof Course> & { version: number }): Promise<RunSet> {
    const s = await this.setRow(this.db, id);
    const crs = course(req);
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(sets).where(eq(sets.id, id)).for('update');
      if (!row) throw new NotFoundException('No such set');
      const before = (await this.setsOf(tx, s.eventId)).find((x) => x.id === id)!;
      if (JSON.stringify({ g: before.gates, s: before.sections }) === JSON.stringify({ g: crs.gates, s: crs.sections })) return;
      if (row.courseVersion !== req.version) {
        throw new ConflictException({
          message: `${s.name}'s course was changed a moment ago (it has ${before.gates.length} gates in ${before.sections.length || 1} section${before.sections.length === 1 ? '' : 's'}). It's showing now.`,
          current: { value: { gates: before.gates, sections: before.sections }, version: row.courseVersion, by: null, at: null },
        });
      }
      await this.writeCourse(tx, id, crs);
      await tx.update(sets).set({ courseVersion: row.courseVersion + 1 }).where(eq(sets.id, id));
      await record(tx, { eventId: s.eventId, actor }, cellKey('set', id, 'course'), { gates: before.gates, sections: before.sections }, crs, row.courseVersion + 1);
    });
    return (await this.setsOf(this.db, s.eventId)).find((x) => x.id === id)!;
  }

  /**
   * Delete a set for good: its start list, times and penalties go with it. Its impulses stay (they
   * belong to the race's timing points), and so do entries, which can make a new start list.
   */
  async removeSet(id: string, actor: string, version: number): Promise<void> {
    const s = await this.setRow(this.db, id);
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(sets).where(eq(sets.id, id)).for('update');
      if (!row) return;
      if (row.version !== version) throw new ConflictException({ message: `${s.name} was changed a moment ago. Check it and try again.` });
      const e = await this.eventRow(tx, s.eventId);
      if (e.liveSetId === id) throw new ConflictException({ message: `${s.name} is live. Stop it, or make another set live, first.` });
      const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(runs).where(eq(runs.setId, id));
      await tx.delete(sets).where(eq(sets.id, id));
      // The start list made from the entries: off the event page, so a new one isn't public before it's published.
      if (e.entriesSetId === id) await tx.update(events).set({ entriesSetId: null, startListPublishedAt: null }).where(eq(events.id, e.id));
      await record(tx, { eventId: s.eventId, actor, reason: 'removed' }, cellKey('set', id), { name: s.name, boats: n!.n }, null, null);
    });
  }

  // ---------- runs ----------

  /** Add runs to the end of a set, from pasted text or rows. Lines already in the set (same bib and start) are skipped. */
  async addRuns(setId: string, actor: string, req: z.output<typeof AddRunsRequest>): Promise<AddRunsResponse> {
    const s = await this.setRow(this.db, setId);
    let skipped = 0;
    let rows: z.output<typeof EntryRow>[];
    if (req.text !== undefined) {
      const lines = req.text.split(/\r?\n/).filter((l) => l.trim()).length;
      rows = parseEntryList(req.text).map((r) => ({ ...r, sched: r.sched, cls: r.cls, club: r.club }));
      skipped = Math.max(0, lines - rows.length - (/^[^\d]/.test(req.text.trim()) ? 1 : 0));
    } else rows = req.rows!;
    for (const r of rows) {
      if (r.bib) check(Bib, r.bib);
      check(Sched, r.sched);
    }
    const missing = parseBibList(req.missing);
    if (!missing) throw new BadRequestException('Missing bibs look like 7, 12, 20-25');

    const ids = await this.db.transaction(async (tx) => {
      // One add at a time per set, so two pastes don't interleave or take the same bibs.
      await tx.select({ id: sets.id }).from(sets).where(eq(sets.id, setId)).for('update');
      const existing = await tx.select().from(runs).where(eq(runs.setId, setId)).orderBy(asc(runs.position));
      const have = new Set(existing.map((r) => `${r.bib}|${r.sched}`));
      const fresh = rows.filter((r) => !(r.bib && have.has(`${r.bib}|${normSched(r.sched)}`)));
      skipped += rows.length - fresh.length;
      const numbered = fillBibs(fresh, req.firstBib ?? nextBib(existing), missing, existing) as typeof fresh;
      const who: Who = { eventId: s.eventId, actor, reason: 'added' };
      const added = await this.newClasses(tx, s.eventId, actor, numbered.map((r) => r.cls));
      const cls = await tx.select().from(classes).where(eq(classes.eventId, s.eventId));
      const classId = (n: string) => (n ? cls.find((c) => c.name.toLowerCase() === n.toLowerCase())?.id ?? null : null);
      const people = await tx.select().from(paddlers).where(eq(paddlers.eventId, s.eventId));
      const key = (name: string, club: string) => `${name.toLowerCase()}|${club.toLowerCase()}`;
      const byKey = new Map(people.map((p) => [key(p.name, p.club), p.id]));
      let pos = Math.max(0, ...existing.map((r) => r.position));
      const out: string[] = [];
      for (const r of numbered) {
        let pid = byKey.get(key(r.name, r.club));
        if (!pid) {
          const [p] = await tx.insert(paddlers).values({ eventId: s.eventId, name: r.name, club: r.club }).returning({ id: paddlers.id });
          pid = p!.id;
          byKey.set(key(r.name, r.club), pid);
        }
        const [x] = await tx.insert(runs).values({
          eventId: s.eventId, setId, position: ++pos, bib: r.bib, paddlerId: pid, classId: classId(r.cls), sched: normSched(r.sched), label: r.label,
        }).returning({ id: runs.id });
        await record(tx, who, cellKey('run', x!.id), null, { bib: r.bib, name: r.name, club: r.club, cls: r.cls, sched: normSched(r.sched), label: r.label }, 1);
        out.push(x!.id);
      }
      return { out, added };
    });
    return { runs: ids.out.length ? await this.runsOf(this.db, { ids: ids.out }) : [], classesAdded: ids.added, skipped };
  }

  private async runRow(db: Db | Tx, id: string): Promise<RunRow> {
    const [r] = await db.select().from(runs).where(eq(runs.id, id));
    if (!r) throw new NotFoundException('No such run');
    return r;
  }

  /** Change one field of a run. Name and club are the paddler's, so they change on all their runs. */
  async changeRun(id: string, actor: string, c: CellChange): Promise<Run> {
    const r = await this.runRow(this.db, id);
    const who: Who = { eventId: r.eventId, actor, action: randomUUID() };
    // Names and clubs are the paddler's, in every run they're in: right to correct until the whole race is locked.
    if ((c.field === 'name' || c.field === 'club') && (await this.eventRow(this.db, r.eventId)).lockedAt) throw new ConflictException({ message: 'This race is locked, so it can\'t be changed. One of its leads can unlock it.', locked: true });
    const [p] = await this.db.select({ name: paddlers.name }).from(paddlers).where(eq(paddlers.id, r.paddlerId));
    // Named by bib, except the bib itself (and the name), which are named by the person.
    const label = (f: string) => (f === 'bib' || f === 'name' ? `${p?.name ?? `bib ${r.bib}`}'s ${f}` : `bib ${r.bib}'s ${f}`);
    await this.db.transaction(async (tx) => {
      switch (c.field) {
        case 'name': return writeCell(tx, who, 'paddler', r.paddlerId, 'name', check(z.string().trim().min(1).max(60), c.value), c.version, label('name'));
        case 'club': return writeCell(tx, who, 'paddler', r.paddlerId, 'club', check(z.string().trim().max(60), c.value), c.version, label('club'));
        case 'bib': return writeCell(tx, who, 'run', id, 'bib', check(Bib, c.value), c.version, label('bib'));
        case 'sched': return writeCell(tx, who, 'run', id, 'sched', normSched(check(Sched, c.value)), c.version, label('start time'));
        case 'label': return writeCell(tx, who, 'run', id, 'label', check(z.string().trim().max(24), c.value), c.version, label('run label'));
        case 'status': return writeCell(tx, who, 'run', id, 'status', check(RunStatus, c.value), c.version, label('status'));
        case 'note': return writeCell(tx, who, 'run', id, 'note', check(z.string().trim().max(200), c.value), c.version, label('note'));
        case 'class': {
          const v = check(z.uuid().nullable(), c.value);
          if (v) {
            const [cl] = await tx.select({ eventId: classes.eventId }).from(classes).where(eq(classes.id, v));
            if (!cl || cl.eventId !== r.eventId) throw new BadRequestException('No such class in this event');
          }
          return writeCell(tx, who, 'run', id, 'class', v, c.version, label('class'));
        }
        default: throw new BadRequestException('A run\'s name, club, bib, class, sched, label, status or note can be changed here; its place with …/move');
      }
    });
    this.bus.changed(r.eventId);
    return this.run(this.db, id);
  }

  /** Move a run to another place in its set's start order (0 = first). Times and marks stay with the run. */
  async moveRun(id: string, actor: string, to: number, version: number): Promise<Run> {
    const r = await this.runRow(this.db, id);
    await this.db.transaction(async (tx) => {
      await tx.select({ id: sets.id }).from(sets).where(eq(sets.id, r.setId)).for('update');
      const others = (await tx.select().from(runs).where(eq(runs.setId, r.setId)).orderBy(asc(runs.position))).filter((x) => x.id !== id);
      const i = Math.min(Math.max(0, to), others.length);
      const before = others[i - 1]?.position, after = others[i]?.position;
      let pos = before === undefined ? (after === undefined ? 1 : after - 1) : after === undefined ? before + 1 : (before + after) / 2;
      if (before !== undefined && after !== undefined && after - before < 1e-6) {
        // Positions have got too close together: space them out again (the order doesn't change, so no versions do).
        for (const [k, x] of others.entries()) await tx.update(runs).set({ position: (k + 1) * 2 }).where(eq(runs.id, x.id));
        pos = i * 2 + 1;
      }
      await writeCell(tx, { eventId: r.eventId, actor, action: randomUUID() }, 'run', id, 'order', pos, version, `bib ${r.bib}'s place in the start order`);
    });
    this.bus.changed(r.eventId);
    return this.run(this.db, id);
  }

  /** Remove a run, unless someone else changed any of its cells since `seen` (the newest change your screen had). */
  async removeRun(id: string, actor: string, seen: string): Promise<void> {
    const r = await this.runRow(this.db, id);
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(runs).where(eq(runs.id, id)).for('update');
      if (!row) return;
      const who: Who = { eventId: r.eventId, actor, reason: 'removed' };
      if (await this.times.hasTimes(tx, id)) throw new ConflictException({ message: `Bib ${r.bib} has times, so it can't be removed. Mark it DNS or DNF instead, or move its times first.` });
      await refuseStale(tx, who, ['bib', 'class', 'sched', 'label', 'status', 'note', 'order'].map((f) => cellKey('run', id, f)), seen);
      await tx.delete(runs).where(eq(runs.id, id));
      await record(tx, who, cellKey('run', id), { bib: r.bib, paddlerId: r.paddlerId }, null, null);
    });
    this.bus.changed(r.eventId);
  }

  /** The runs of a set, locked, with the index of `fromRunId`. */
  private async lockedSet(tx: Tx, setId: string, fromRunId: string): Promise<{ rows: RunRow[]; from: number; eventId: string }> {
    const s = await this.setRow(tx, setId);
    const rows = await tx.select().from(runs).where(eq(runs.setId, setId)).orderBy(asc(runs.position)).for('update');
    const from = rows.findIndex((r) => r.id === fromRunId);
    if (from < 0) throw new NotFoundException('That run isn\'t in this set');
    return { rows, from, eventId: s.eventId };
  }

  private async bulk(setId: string, actor: string, seen: string, fromRunId: string, field: 'bib' | 'sched',
    changes: (rows: RunRow[], from: number) => { runId: string; to: string }[]): Promise<ChangesResponse> {
    const r = await this.db.transaction(async (tx) => {
      const { rows, from, eventId } = await this.lockedSet(tx, setId, fromRunId);
      const who: Who = { eventId, actor, action: randomUUID() };
      const ch = changes(rows, from);
      await refuseStale(tx, who, ch.map((c) => cellKey('run', c.runId, field)), seen);
      for (const c of ch) await forceCell(tx, who, 'run', c.runId, field, c.to);
      return { changed: ch.length, eventId };
    });
    this.bus.changed(r.eventId);
    return { changed: r.changed, historySeq: await historySeq(this.db, r.eventId) };
  }

  /** Bibs…: renumber from a run on, in start order, skipping missing bibs (the race sheet's rule). */
  async renumber(setId: string, actor: string, req: { fromRunId: string; first: number; missing: string; seen: string }): Promise<ChangesResponse> {
    const missing = parseBibList(req.missing);
    if (!missing) throw new BadRequestException('Missing bibs look like 7, 12, 20-25');
    return this.bulk(setId, actor, req.seen, req.fromRunId, 'bib', (rows, from) =>
      renumber(rows.map(asRow), from, req.first, missing).map((c) => ({ runId: c.rowId, to: c.to })));
  }

  /** Start times…: a first start and an interval from a run on. */
  async startTimes(setId: string, actor: string, req: { fromRunId: string; first: string; interval: string; seen: string }): Promise<ChangesResponse> {
    const first = parseClock(req.first), every = parseMinutes(req.interval);
    if (first === null) throw new BadRequestException('The first start looks like 10:00 or 10:00:30');
    if (every === null || every <= 0n) throw new BadRequestException('The interval looks like 1:00 (a minute) or 0:45');
    const started = await this.times.started(setId);
    return this.bulk(setId, actor, req.seen, req.fromRunId, 'sched', (rows, from) =>
      scheduleFrom(rows.map(asRow), from, first, every, (r) => started.has(r.id)).map((c) => ({ runId: c.rowId, to: c.to })));
  }

  /** Delay from here: push every start from a run on back (or forward) by a time. */
  async delay(setId: string, actor: string, req: { fromRunId: string; by: string; seen: string }): Promise<ChangesResponse> {
    const by = parseMinutes(req.by);
    if (by === null || by === 0n) throw new BadRequestException('The delay looks like 2:00 (two minutes), or -1:00 to bring starts forward');
    const started = await this.times.started(setId);
    return this.bulk(setId, actor, req.seen, req.fromRunId, 'sched', (rows, from) =>
      delayFrom(rows.map(asRow), from, by, (r) => started.has(r.id)).map((c) => ({ runId: c.rowId, to: c.to })));
  }
}

