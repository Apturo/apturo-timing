import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  type AddEntryRequest, type EntriesState, type ChangeEntryRequest, type EnterRequest, type OrganiserEntries, type OrganiserEntry, type PublicEntry,
  shownName, type YourEntries, type YourEntry,
} from '@apturo-timing/slalom-client';
import { type ClassRule, crewOf, describeRule, eligible, eligibleClasses, suggestClasses } from '@apturo-timing/slalom-rules';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import type { Person } from '../common/actor.js';
import { DB, type Db } from '../db/db.module.js';
import { classes, entries, events, paddlers, runs, sets } from '../db/schema.js';
import type { Tx } from '../race/cells.js';
import { type EntryLine, Notices } from './notices.js';
import { downloadState } from '../download/download.service.js';

type EventRow = typeof events.$inferSelect;
type ClassRow = typeof classes.$inferSelect;
type EntryRow = typeof entries.$inferSelect;
type PaddlerRow = typeof paddlers.$inferSelect;

const ANYONE: ClassRule = { boat: null, category: null, minAge: null, maxAge: null, ageBy: 'year' };
const ruleOf = (c: ClassRow) => ({ ...(c.rule ?? ANYONE), id: c.id, name: c.name });
const today = () => new Date().toISOString().slice(0, 10);
const partner = alias(paddlers, 'partner');
const unique = (e: unknown) => (e as { cause?: { code?: string } }).cause?.code === '23505';

/** Whether people can enter online now: from publishing until the closing time. */
export function entriesState(e: Pick<EventRow, 'entriesCloseAt' | 'publishedAt' | 'lockedAt'>, now = new Date()): EntriesState {
  if (!e.entriesCloseAt) return 'none';
  return now < e.entriesCloseAt && !e.lockedAt ? 'open' : 'closed';
}

/**
 * Entering events. Paddlers (or their parents) enter themselves on the event page while entries
 * are open; the server, not the page, refuses anything else: closed entries, classes they can't
 * enter by age or sex, full classes. Organisers can always add, move or withdraw anyone, and their
 * entries after the closing time are marked late.
 */
@Injectable()
export class EntriesService {
  constructor(@Inject(DB) private readonly db: Db, private readonly notices: Notices) {}

  private async published(db: Db | Tx, slug: string, lock = false): Promise<EventRow> {
    const q = db.select().from(events).where(and(eq(events.slug, slug.toLowerCase()), isNotNull(events.publishedAt)));
    const [e] = lock ? await q.for('update') : await q;
    if (!e) throw new NotFoundException('There\'s no event at this address.');
    return e;
  }

  private async event(db: Db | Tx, id: string, lock = false): Promise<EventRow> {
    const q = db.select().from(events).where(eq(events.id, id));
    const [e] = lock ? await q.for('update') : await q;
    if (!e) throw new NotFoundException('No such event');
    return e;
  }

  private classesOf(db: Db | Tx, eventId: string): Promise<ClassRow[]> {
    return db.select().from(classes).where(eq(classes.eventId, eventId)).orderBy(asc(classes.position));
  }

  private activeCount(db: Db | Tx, classId: string): Promise<number> {
    return db.select({ n: sql<number>`count(*)::int` }).from(entries).where(and(eq(entries.classId, classId), isNull(entries.withdrawnAt))).then((r) => r[0]!.n);
  }

  // ---------- the public side ----------

  /** Who has entered each class (not withdrawn), names as each paddler chose to be shown. */
  async enteredLists(eventId: string): Promise<Map<string, PublicEntry[]>> {
    const rows = await this.db.select({ classId: entries.classId, name: paddlers.name, club: paddlers.club, showAs: paddlers.showAs, partnerName: partner.name, partnerShowAs: partner.showAs })
      .from(entries).innerJoin(paddlers, eq(paddlers.id, entries.paddlerId)).leftJoin(partner, eq(partner.id, entries.partnerId))
      .where(and(eq(entries.eventId, eventId), isNull(entries.withdrawnAt))).orderBy(asc(entries.enteredAt), asc(entries.id));
    const out = new Map<string, PublicEntry[]>();
    for (const r of rows) {
      const list = out.get(r.classId) ?? [];
      list.push({ name: shownName(r.name, r.showAs), club: r.club, partner: r.partnerName ? shownName(r.partnerName, r.partnerShowAs ?? 'full') : null });
      out.set(r.classId, list);
    }
    return out;
  }

  /** Your paddlers at an event: what each can enter (narrowest first), what's suggested, and their entries. */
  async yours(slug: string, p: Person): Promise<YourEntries> {
    return this.yoursAt(this.db, await this.published(this.db, slug), p);
  }

  private async yoursAt(db: Db | Tx, e: EventRow, p: Person): Promise<YourEntries> {
    const [mine, cls] = await Promise.all([
      db.select().from(paddlers).where(and(eq(paddlers.personId, p.id), isNull(paddlers.eventId), isNull(paddlers.deletedAt))).orderBy(desc(paddlers.isSelf), asc(paddlers.createdAt)),
      this.classesOf(db, e.id),
    ]);
    if (!mine.length) return { paddlers: [] };
    const ids = mine.map((m) => m.id);
    const [here, before] = await Promise.all([
      // Their entries, and crews they're the second paddler of (shown on both).
      db.select({ e: entries, partnerName: partner.name, mainName: paddlers.name }).from(entries)
        .innerJoin(paddlers, eq(paddlers.id, entries.paddlerId)).leftJoin(partner, eq(partner.id, entries.partnerId))
        .where(and(eq(entries.eventId, e.id), or(inArray(entries.paddlerId, ids), inArray(entries.partnerId, ids)), isNull(entries.withdrawnAt))).orderBy(asc(entries.enteredAt)),
      // Their classes at the last event they entered, to suggest the same boats again.
      db.select({ paddlerId: entries.paddlerId, eventId: entries.eventId, name: classes.name, rule: classes.rule, at: entries.enteredAt })
        .from(entries).innerJoin(classes, eq(classes.id, entries.classId))
        .where(and(inArray(entries.paddlerId, ids), ne(entries.eventId, e.id), isNull(entries.withdrawnAt))).orderBy(desc(entries.enteredAt)).limit(200),
    ]);
    // Bibs and start times only once the start list is on the event page.
    const runIds = e.startListPublishedAt ? here.map((h) => h.e.runId).filter((id): id is string => !!id) : [];
    const placed = new Map((runIds.length ? await db.select({ id: runs.id, bib: runs.bib, sched: runs.sched }).from(runs).where(inArray(runs.id, runIds)) : []).map((r) => [r.id, r]));
    const date = e.date ?? today();
    const rules = cls.map(ruleOf);
    const name = new Map(cls.map((c) => [c.id, c.name]));
    const order = (classId: string) => cls.findIndex((c) => c.id === classId);
    return {
      paddlers: mine.map((m) => {
        const who = { birthDate: m.birthDate, sex: m.sex ?? null };
        const lastEvent = before.find((b) => b.paddlerId === m.id)?.eventId;
        const last = before.filter((b) => b.paddlerId === m.id && b.eventId === lastEvent).reverse().map((b) => ({ name: b.name, boat: b.rule?.boat ?? null }));
        return {
          id: m.id, name: m.name, self: m.isSelf, shown: shownName(m.name, m.showAs),
          eligible: eligibleClasses(rules, who, date).map((c) => c.id),
          suggested: suggestClasses(rules, who, date, last, m.races).map((c) => c.id),
          entries: here.filter((h) => h.e.paddlerId === m.id || h.e.partnerId === m.id).sort((a, b) => order(a.e.classId) - order(b.e.classId)).map(({ e: x, partnerName, mainName }): YourEntry => ({
            id: x.id, classId: x.classId, className: name.get(x.classId) ?? '', partner: (x.paddlerId === m.id ? partnerName : mainName) ?? null,
            late: x.late, enteredAt: x.enteredAt.toISOString(), version: x.version,
            run: x.runId && placed.has(x.runId) ? { bib: placed.get(x.runId)!.bib, sched: placed.get(x.runId)!.sched } : null,
          })),
        };
      }),
    };
  }

  /** Enter one of your paddlers in classes, while entries are open. Classes they're already in are left as they are. */
  async enter(slug: string, p: Person, req: z.output<typeof EnterRequest>): Promise<YourEntries> {
    const added: EntryLine[] = [];
    let partnerName: string | null = null;
    const r = await this.db.transaction(async (tx) => {
      // The event's row is the lock: one entry at a time per event, so limits hold.
      const e = await this.published(tx, slug, true);
      if (entriesState(e) !== 'open') throw new ConflictException({ message: e.entriesCloseAt ? 'Entries have closed. Ask the organisers: they can still add you.' : 'This event doesn\'t take entries online. Ask the organisers.' });
      const [m] = await tx.select().from(paddlers).where(and(eq(paddlers.id, req.paddlerId), eq(paddlers.personId, p.id), isNull(paddlers.deletedAt)));
      if (!m) throw new NotFoundException('No such paddler of yours');
      const cls = await this.classesOf(tx, e.id);
      const date = e.date ?? today();
      const picked = req.classIds.map((id) => {
        const c = cls.find((x) => x.id === id);
        if (!c) throw new BadRequestException('That class isn\'t at this event');
        return c;
      });
      let partnerId: string | null = null;
      if (picked.some((c) => crewOf(c.rule?.boat ?? null) === 2)) {
        partnerId = await this.partnerFor(tx, e, p, m, req);
        partnerName = (await tx.select({ name: paddlers.name }).from(paddlers).where(eq(paddlers.id, partnerId)))[0]?.name ?? null;
      }
      for (const c of picked) {
        if (!eligible(c.rule ?? ANYONE, { birthDate: m.birthDate, sex: m.sex ?? null }, date)) {
          throw new ConflictException({ message: `${m.name} can't enter ${c.name}. It's for: ${describeRule(c.rule ?? ANYONE, e.date)}.` });
        }
        const crewBoat = crewOf(c.rule?.boat ?? null) === 2;
        const inClass = (id: string) => tx.select({ id: entries.id }).from(entries)
          .where(and(eq(entries.classId, c.id), or(eq(entries.paddlerId, id), eq(entries.partnerId, id)), isNull(entries.withdrawnAt))).then((r) => r.length > 0);
        if (await inClass(m.id)) continue;
        if (crewBoat && partnerId && (await inClass(partnerId))) throw new ConflictException({ message: `${m.name}'s partner is already in a crew in ${c.name}.` });
        if (c.entryLimit !== null && (await this.activeCount(tx, c.id)) >= c.entryLimit) {
          throw new ConflictException({ message: `${c.name} is full (${c.entryLimit} ${c.entryLimit === 1 ? 'entry' : 'entries'}). Ask the organisers if there's room for one more.` });
        }
        await tx.insert(entries).values({
          eventId: e.id, classId: c.id, paddlerId: m.id, partnerId: crewBoat ? partnerId : null,
          enteredBy: p.name, enteredById: p.id,
        });
        added.push({ className: c.name, partner: crewBoat ? partnerName : null });
      }
      return { yours: await this.yoursAt(tx, e, p), e, paddler: m.name };
    });
    await this.notices.entered(p.id, r.e, r.paddler, added);
    return r.yours;
  }

  /** A crew boat's second paddler: another of your paddlers, or someone by name (made on the event). */
  private async partnerFor(tx: Tx, e: EventRow, p: Person, m: PaddlerRow, req: z.output<typeof EnterRequest>): Promise<string> {
    if (req.partnerId) {
      if (req.partnerId === m.id) throw new BadRequestException('A crew needs two different paddlers');
      const [o] = await tx.select({ id: paddlers.id }).from(paddlers).where(and(eq(paddlers.id, req.partnerId), eq(paddlers.personId, p.id), isNull(paddlers.deletedAt)));
      if (!o) throw new NotFoundException('No such paddler of yours');
      return o.id;
    }
    if (!req.partnerName) throw new BadRequestException(`Who's paddling with ${m.name}? A C2 needs a partner.`);
    return this.eventPaddler(tx, e.id, req.partnerName, m.club);
  }

  /** The event's paddler with this name and club (as start lists match people), made if there's none. */
  private async eventPaddler(tx: Tx, eventId: string, name: string, club: string): Promise<string> {
    const [have] = await tx.select({ id: paddlers.id }).from(paddlers)
      .where(and(eq(paddlers.eventId, eventId), sql`lower(${paddlers.name}) = lower(${name})`, eq(paddlers.club, club)));
    if (have) return have.id;
    const [made] = await tx.insert(paddlers).values({ eventId, name, club }).returning({ id: paddlers.id });
    return made!.id;
  }

  /** Withdraw one of your entries, while entries are open. */
  async withdraw(slug: string, p: Person, entryId: string): Promise<YourEntries> {
    return this.db.transaction(async (tx) => {
      const e = await this.published(tx, slug, true);
      // Either paddler of a crew can withdraw it.
      const [x] = /^[0-9a-f-]{36}$/i.test(entryId) ? await tx.select({ id: entries.id, version: entries.version }).from(entries)
        .innerJoin(paddlers, eq(paddlers.id, entries.paddlerId)).leftJoin(partner, eq(partner.id, entries.partnerId))
        .where(and(eq(entries.id, entryId), eq(entries.eventId, e.id), or(eq(paddlers.personId, p.id), eq(partner.personId, p.id)), isNull(entries.withdrawnAt))) : [];
      if (!x) throw new NotFoundException('No such entry of yours');
      if (entriesState(e) !== 'open') throw new ConflictException({ message: 'Entries have closed, so entries can\'t be withdrawn here any more. Tell the organisers.' });
      await tx.update(entries).set({ withdrawnAt: new Date(), withdrawnBy: p.name, version: x.version + 1 }).where(eq(entries.id, x.id));
      return this.yoursAt(tx, e, p);
    });
  }

  // ---------- the organisers' side ----------

  private organiserView = (r: { e: EntryRow; p: PaddlerRow; partnerName: string | null; run?: { id: string; bib: string; sched: string } | null }): OrganiserEntry => ({
    run: r.run?.id ? { id: r.run.id, bib: r.run.bib, sched: r.run.sched } : null,
    id: r.e.id, classId: r.e.classId, paddlerId: r.e.paddlerId, name: r.p.name, club: r.p.club, partner: r.partnerName,
    account: r.p.eventId === null, byOrganiser: r.e.byOrganiser, late: r.e.late, enteredAt: r.e.enteredAt.toISOString(), enteredBy: r.e.enteredBy,
    withdrawnAt: r.e.withdrawnAt?.toISOString() ?? null, withdrawnBy: r.e.withdrawnBy, version: r.e.version,
  });

  private async one(db: Db | Tx, eventId: string, id: string): Promise<OrganiserEntry> {
    const [r] = await db.select({ e: entries, p: paddlers, partnerName: partner.name, run: { id: runs.id, bib: runs.bib, sched: runs.sched } }).from(entries)
      .innerJoin(paddlers, eq(paddlers.id, entries.paddlerId)).leftJoin(partner, eq(partner.id, entries.partnerId)).leftJoin(runs, eq(runs.id, entries.runId))
      .where(and(eq(entries.id, id), eq(entries.eventId, eventId)));
    if (!r) throw new NotFoundException('No such entry');
    return this.organiserView({ ...r, run: r.run?.id ? r.run as { id: string; bib: string; sched: string } : null });
  }

  /** Every entry of an event, withdrawn ones too, oldest first. Never a date of birth. */
  async list(eventId: string): Promise<OrganiserEntries> {
    const e = await this.event(this.db, eventId);
    const rows = await this.db.select({ e: entries, p: paddlers, partnerName: partner.name, run: { id: runs.id, bib: runs.bib, sched: runs.sched } }).from(entries)
      .innerJoin(paddlers, eq(paddlers.id, entries.paddlerId)).leftJoin(partner, eq(partner.id, entries.partnerId)).leftJoin(runs, eq(runs.id, entries.runId))
      .where(eq(entries.eventId, eventId)).orderBy(asc(entries.enteredAt), asc(entries.id));
    const [s] = e.entriesSetId ? await this.db.select({ id: sets.id, name: sets.name }).from(sets).where(eq(sets.id, e.entriesSetId)) : [];
    return {
      entries: { state: entriesState(e), closesAt: e.entriesCloseAt?.toISOString() ?? null },
      list: rows.map((r) => this.organiserView({ ...r, run: r.run?.id ? r.run as { id: string; bib: string; sched: string } : null })),
      startList: s ? { setId: s.id, setName: s.name, publishedAt: e.startListPublishedAt?.toISOString() ?? null } : null,
      download: downloadState(e),
    };
  }

  /** An organiser enters someone with no account: a name and class are enough. Late after entries close; limits don't stop them. */
  async add(eventId: string, actor: string, actorId: string | null, req: z.output<typeof AddEntryRequest>): Promise<OrganiserEntry> {
    return this.db.transaction(async (tx) => {
      const e = await this.event(tx, eventId, true);
      const [c] = await tx.select().from(classes).where(and(eq(classes.id, req.classId), eq(classes.eventId, e.id)));
      if (!c) throw new BadRequestException('That class isn\'t at this event');
      const crew = crewOf(c.rule?.boat ?? null) === 2;
      if (crew && !req.partnerName) throw new BadRequestException(`Who's paddling with ${req.name}? ${c.name} needs a partner.`);
      const paddlerId = await this.eventPaddler(tx, e.id, req.name, req.club);
      const partnerId = crew ? await this.eventPaddler(tx, e.id, req.partnerName!, req.club) : null;
      try {
        const [x] = await tx.insert(entries).values({
          eventId: e.id, classId: c.id, paddlerId, partnerId, late: !!e.entriesCloseAt && new Date() >= e.entriesCloseAt,
          enteredBy: actor, enteredById: actorId, byOrganiser: true,
        }).returning({ id: entries.id });
        return this.one(tx, e.id, x!.id);
      } catch (err) {
        if (unique(err)) throw new ConflictException({ message: `${req.name} is already entered in ${c.name}.` });
        throw err;
      }
    });
  }

  /** An organiser moves an entry to another class, or withdraws it or brings it back. */
  async change(eventId: string, actor: string, id: string, req: z.output<typeof ChangeEntryRequest>): Promise<OrganiserEntry> {
    const r = await this.db.transaction(async (tx) => {
      const [x] = /^[0-9a-f-]{36}$/i.test(id) ? await tx.select().from(entries).where(and(eq(entries.id, id), eq(entries.eventId, eventId))).for('update') : [];
      if (!x) throw new NotFoundException('No such entry');
      if (x.version !== req.version) throw new ConflictException({ message: 'Someone changed this entry a moment ago. It\'s showing as it is now.', current: await this.one(tx, eventId, id) });
      const set: Partial<EntryRow> = { version: x.version + 1 };
      if (req.classId && req.classId !== x.classId) {
        const [c] = await tx.select({ id: classes.id }).from(classes).where(and(eq(classes.id, req.classId), eq(classes.eventId, eventId)));
        if (!c) throw new BadRequestException('That class isn\'t at this event');
        set.classId = c.id;
      }
      if (req.withdrawn === true && !x.withdrawnAt) Object.assign(set, { withdrawnAt: new Date(), withdrawnBy: actor });
      if (req.withdrawn === false && x.withdrawnAt) Object.assign(set, { withdrawnAt: null, withdrawnBy: null });
      try {
        await tx.update(entries).set(set).where(eq(entries.id, id));
      } catch (err) {
        if (unique(err)) throw new ConflictException({ message: 'They\'re already entered in that class.' });
        throw err;
      }
      return { after: await this.one(tx, eventId, id), before: x, e: await this.event(tx, eventId) };
    });
    // Tell whoever entered them with their account.
    const { after, before, e } = r;
    if (!before.byOrganiser && before.enteredById) {
      const names = new Map((await this.classesOf(this.db, eventId)).map((c) => [c.id, c.name]));
      const now: EntryLine = { className: names.get(after.classId) ?? '', partner: after.partner };
      if (req.withdrawn === true && !before.withdrawnAt) await this.notices.changedByOrganisers(before.enteredById, e, after.name, 'withdrawn', now);
      else if (req.withdrawn === false && before.withdrawnAt) await this.notices.changedByOrganisers(before.enteredById, e, after.name, 'back', now);
      else if (after.classId !== before.classId && !after.withdrawnAt) await this.notices.changedByOrganisers(before.enteredById, e, after.name, 'moved', now, names.get(before.classId));
    }
    return after;
  }
}
