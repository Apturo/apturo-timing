import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { parseBibList } from '@apturo-timing/race-sheet';
import { type LatePlace, type MadeStartList, type PublicEvent, shownName, type StartListPreview, type StartListRequest } from '@apturo-timing/slalom-client';
import { lateStart, planStartList, schedSeconds, type StartEntry } from '@apturo-timing/slalom-rules';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import { DB, type Db } from '../db/db.module.js';
import { classes, entries, events, paddlers, runs, sets } from '../db/schema.js';
import { cellKey, record, type Tx, type Who } from '../race/cells.js';
import { Notices } from './notices.js';

type EventRow = typeof events.$inferSelect;
type PaddlerRow = typeof paddlers.$inferSelect;
const partner = alias(paddlers, 'partner');
const crewName = (a: string, b: string | null | undefined) => (b ? `${a} & ${b}` : a);

/**
 * The interval between starts on a start list: the commonest gap between one start and the next
 * in the same class (gaps between classes are often longer), else the smallest gap, else a minute.
 */
export function startInterval(rs: readonly { classId: string | null; sched: string }[]): number {
  const same = new Map<number, number>();
  const all: number[] = [];
  for (let i = 1; i < rs.length; i++) {
    const a = schedSeconds(rs[i - 1]!.sched), b = schedSeconds(rs[i]!.sched);
    if (a === null || b === null || b <= a) continue;
    all.push(b - a);
    if (rs[i - 1]!.classId === rs[i]!.classId) same.set(b - a, (same.get(b - a) ?? 0) + 1);
  }
  return [...same].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0]?.[0] ?? (all.length ? Math.min(...all) : 60);
}

/** The run a start list goes into: the one of that name still waiting for its boats, or a new one at the end. */
export async function runFor(tx: Tx, eventId: string, name: string, who: Who): Promise<typeof sets.$inferSelect> {
  const all = await tx.select().from(sets).where(eq(sets.eventId, eventId)).orderBy(asc(sets.position)).for('update');
  for (const s of all.filter((x) => x.name.toLowerCase() === name.trim().toLowerCase())) {
    if (!(await tx.select({ id: runs.id }).from(runs).where(eq(runs.setId, s.id)).limit(1)).length) return s;
  }
  const [s] = await tx.insert(sets).values({ eventId, name, position: (all.at(-1)?.position ?? 0) + 1 }).returning();
  await record(tx, who, cellKey('set', s!.id), null, { name, gates: 0, sections: 0 }, 1);
  return s!;
}

/**
 * The first start list from the entries, made into a new set (once per event): classes in the
 * organiser's order, drawn or in the order entered, bibs and start times. Late entries are added
 * to it at the end of their class without moving anyone. Published, it's on the event page, and
 * everyone entered is emailed once.
 */
@Injectable()
export class StartLists {
  constructor(@Inject(DB) private readonly db: Db, private readonly notices: Notices) {}

  private async event(db: Db | Tx, id: string, lock = false): Promise<EventRow> {
    const q = db.select().from(events).where(eq(events.id, id));
    const [e] = lock ? await q.for('update') : await q;
    if (!e) throw new NotFoundException('No such event');
    return e;
  }

  /** The set made from the entries, if it still exists. */
  private async entriesSet(db: Db | Tx, e: EventRow) {
    if (!e.entriesSetId) return null;
    const [s] = await db.select().from(sets).where(and(eq(sets.id, e.entriesSetId), eq(sets.eventId, e.id)));
    return s ?? null;
  }

  private active(db: Db | Tx, eventId: string) {
    return db.select({ e: entries, p: paddlers, partner }).from(entries)
      .innerJoin(paddlers, eq(paddlers.id, entries.paddlerId)).leftJoin(partner, eq(partner.id, entries.partnerId))
      .where(and(eq(entries.eventId, eventId), isNull(entries.withdrawnAt))).orderBy(asc(entries.enteredAt));
  }

  private plan(rows: Awaited<ReturnType<StartLists['active']>>, req: z.output<typeof StartListRequest>) {
    const skip = parseBibList(req.skipBibs);
    if (!skip) throw new BadRequestException('Bibs to skip look like 7, 13, 20-25');
    const list: StartEntry[] = rows.map(({ e, p, partner: q }) => ({
      id: e.id, classId: e.classId, enteredAt: e.enteredAt.toISOString(), name: crewName(p.name, q?.name),
      // The same person entered twice (a registered paddler, or the same typed name) is one person.
      who: [p.name, ...(q ? [q.name] : [])],
    }));
    return planStartList(list, { ...req, skipBibs: skip });
  }

  async preview(eventId: string, req: z.output<typeof StartListRequest>): Promise<StartListPreview> {
    await this.event(this.db, eventId);
    const [rows, cls] = await Promise.all([this.active(this.db, eventId), this.db.select().from(classes).where(eq(classes.eventId, eventId))]);
    const { starts, warnings } = this.plan(rows, req);
    const byId = new Map(rows.map((r) => [r.e.id, r]));
    const name = new Map(cls.map((c) => [c.id, c.name]));
    return {
      rows: starts.map((s) => {
        const r = byId.get(s.entryId)!;
        return { entryId: s.entryId, bib: s.bib, sched: s.sched, className: name.get(s.classId) ?? '', name: crewName(r.p.name, r.partner?.name), club: r.p.club };
      }),
      warnings,
      leftOut: rows.filter((r) => !req.classOrder.includes(r.e.classId)).length,
    };
  }

  /**
   * The paddler a run is for: the entry's own paddler if the organisers typed them in, else a
   * copy on the event of the registered paddler (so their date of birth stays with their
   * account); a crew is one start-list paddler named for both.
   */
  private async runPaddler(tx: Tx, eventId: string, p: PaddlerRow, q: PaddlerRow | null): Promise<string> {
    if (!q && p.eventId === eventId) return p.id;
    const name = crewName(p.name, q?.name), club = p.club;
    const registeredId = q ? null : p.id;
    const [have] = await tx.select({ id: paddlers.id }).from(paddlers).where(and(
      eq(paddlers.eventId, eventId), sql`lower(${paddlers.name}) = lower(${name})`, eq(paddlers.club, club),
      registeredId ? eq(paddlers.registeredId, registeredId) : sql`true`,
    ));
    if (have) return have.id;
    const [made] = await tx.insert(paddlers).values({ eventId, name, club, showAs: q ? 'full' : p.showAs, registeredId }).returning({ id: paddlers.id });
    return made!.id;
  }

  private async addRun(tx: Tx, who: Who, setId: string, eventId: string, position: number, x: { bib: string; sched: string; classId: string; className: string },
    r: { e: typeof entries.$inferSelect; p: PaddlerRow; partner: PaddlerRow | null }): Promise<string> {
    const paddlerId = await this.runPaddler(tx, eventId, r.p, r.partner);
    const [run] = await tx.insert(runs).values({ eventId, setId, position, bib: x.bib, paddlerId, classId: x.classId, sched: x.sched }).returning({ id: runs.id });
    await record(tx, who, cellKey('run', run!.id), null, { bib: x.bib, name: crewName(r.p.name, r.partner?.name), club: r.p.club, cls: x.className, sched: x.sched, label: '' }, 1);
    await tx.update(entries).set({ runId: run!.id }).where(eq(entries.id, r.e.id));
    return run!.id;
  }

  async make(eventId: string, actor: string, req: z.output<typeof StartListRequest>): Promise<MadeStartList> {
    return this.db.transaction(async (tx) => {
      const e = await this.event(tx, eventId, true);
      const existing = await this.entriesSet(tx, e);
      if (existing) throw new ConflictException({ message: `The start list was made already, in ${existing.name}. Add late entries to it from Entries.` });
      const [rows, cls] = await Promise.all([this.active(tx, eventId), tx.select().from(classes).where(eq(classes.eventId, eventId))]);
      if (req.classOrder.some((id) => !cls.some((c) => c.id === id))) throw new BadRequestException('A class in the order isn\'t at this event');
      const { starts } = this.plan(rows, req);
      if (!starts.length) throw new ConflictException({ message: 'Nobody has entered the classes chosen yet.' });
      const who: Who = { eventId, actor, reason: 'start list from entries' };
      const s = await runFor(tx, eventId, req.setName, who);
      const byId = new Map(rows.map((r) => [r.e.id, r]));
      const name = new Map(cls.map((c) => [c.id, c.name]));
      let pos = 0;
      for (const x of starts) await this.addRun(tx, who, s.id, eventId, ++pos, { ...x, className: name.get(x.classId) ?? '' }, byId.get(x.entryId)!);
      await tx.update(events).set({ entriesSetId: s.id }).where(eq(events.id, eventId));
      return { setId: s.id, runs: starts.length };
    });
  }

  /** A late entry onto the start list: after its class's last start, the next bib, nobody else moves. */
  async placeLate(eventId: string, actor: string, entryId: string): Promise<LatePlace> {
    return this.db.transaction(async (tx) => {
      const e = await this.event(tx, eventId);
      const s = await this.entriesSet(tx, e);
      if (!s) throw new ConflictException({ message: 'Make the start list from the entries first.' });
      await tx.select({ id: sets.id }).from(sets).where(eq(sets.id, s.id)).for('update');
      const [r] = /^[0-9a-f-]{36}$/i.test(entryId) ? await tx.select({ e: entries, p: paddlers, partner }).from(entries)
        .innerJoin(paddlers, eq(paddlers.id, entries.paddlerId)).leftJoin(partner, eq(partner.id, entries.partnerId))
        .where(and(eq(entries.id, entryId), eq(entries.eventId, eventId))) : [];
      if (!r) throw new NotFoundException('No such entry');
      if (r.e.withdrawnAt) throw new ConflictException({ message: `${r.p.name} has withdrawn.` });
      if (r.e.runId) throw new ConflictException({ message: `${r.p.name} is on the start list already.` });
      const rs = await tx.select().from(runs).where(eq(runs.setId, s.id)).orderBy(asc(runs.position));
      const interval = startInterval(rs);
      const place = lateStart(rs, r.e.classId, interval);
      const next = rs.find((x) => x.position > place.afterPosition);
      const position = next ? (place.afterPosition + next.position) / 2 : place.afterPosition + 1;
      const [c] = await tx.select({ name: classes.name }).from(classes).where(eq(classes.id, r.e.classId));
      const runId = await this.addRun(tx, { eventId, actor, reason: 'late entry' }, s.id, eventId, position, { bib: place.bib, sched: place.sched, classId: r.e.classId, className: c?.name ?? '' }, r);
      return { runId, bib: place.bib, sched: place.sched, clash: place.clash };
    });
  }

  async publish(eventId: string, published: boolean): Promise<void> {
    const e = await this.event(this.db, eventId);
    const s = await this.entriesSet(this.db, e);
    if (published && !s) throw new ConflictException({ message: 'Make the start list from the entries first.' });
    if (published && e.sourceLink) throw new ConflictException({ message: 'This race was downloaded from the hosted app: its start list goes on the public page there, which already has everyone\'s email.' });
    await this.db.update(events).set({ startListPublishedAt: published ? new Date() : null }).where(eq(events.id, eventId));
    if (published && e.publishedAt && !e.startListNoticedAt) {
      const [claimed] = await this.db.update(events).set({ startListNoticedAt: new Date() })
        .where(and(eq(events.id, eventId), isNull(events.startListNoticedAt))).returning({ id: events.id });
      if (claimed) await this.emailStarts(e, s!.id);
    }
  }

  /** Each account that entered someone on the start list, with its paddlers' starts. */
  private async emailStarts(e: EventRow, setId: string): Promise<void> {
    const rows = await this.db.select({ by: entries.enteredById, byOrganiser: entries.byOrganiser, name: paddlers.name, partner: partner.name, bib: runs.bib, sched: runs.sched, cls: classes.name, pos: runs.position })
      .from(entries).innerJoin(runs, eq(runs.id, entries.runId)).innerJoin(paddlers, eq(paddlers.id, entries.paddlerId))
      .leftJoin(partner, eq(partner.id, entries.partnerId)).leftJoin(classes, eq(classes.id, runs.classId))
      .where(and(eq(entries.eventId, e.id), eq(runs.setId, setId), isNull(entries.withdrawnAt))).orderBy(asc(runs.position));
    const byPerson = new Map<string, typeof rows>();
    for (const r of rows) if (r.by && !r.byOrganiser) byPerson.set(r.by, [...(byPerson.get(r.by) ?? []), r]);
    for (const [person, xs] of byPerson) {
      await this.notices.startList(person, e, xs.map((x) => ({ name: crewName(x.name, x.partner), bib: x.bib, className: x.cls ?? '', sched: x.sched })));
    }
  }

  /** The published start list for the event page, live from the run sheet. */
  async publicStartList(e: EventRow): Promise<PublicEvent['startList']> {
    if (!e.startListPublishedAt) return null;
    const s = await this.entriesSet(this.db, e);
    if (!s) return null;
    const rs = await this.db.select({ run: runs, p: paddlers, cls: classes.name }).from(runs).innerJoin(paddlers, eq(paddlers.id, runs.paddlerId))
      .leftJoin(classes, eq(classes.id, runs.classId)).where(eq(runs.setId, s.id)).orderBy(asc(runs.position));
    // Names as each paddler chose them: from the entry when the run came from one.
    const ids = rs.map((r) => r.run.id);
    const fromEntries = ids.length ? await this.db.select({ runId: entries.runId, p: paddlers, partner }).from(entries)
      .innerJoin(paddlers, eq(paddlers.id, entries.paddlerId)).leftJoin(partner, eq(partner.id, entries.partnerId))
      .where(inArray(entries.runId, ids)) : [];
    const entryOf = new Map(fromEntries.map((x) => [x.runId!, x]));
    return {
      setName: s.name,
      rows: rs.map(({ run, p, cls }) => {
        const en = entryOf.get(run.id);
        const name = en ? crewName(shownName(en.p.name, en.p.showAs), en.partner ? shownName(en.partner.name, en.partner.showAs) : null) : shownName(p.name, p.showAs);
        return { bib: run.bib, name: e.hideNames ? null : name, club: p.club, className: cls ?? '', sched: run.sched };
      }),
    };
  }
}
