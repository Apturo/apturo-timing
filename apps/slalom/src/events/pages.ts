import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { CellConflict, EventPage, EventPageRequest, PublicClass, PublicEvent, PublicEvents, PublicEventSummary } from '@apturo-timing/slalom-client';
import { type ClassRule, describeRule, templateFor } from '@apturo-timing/slalom-rules';
import { and, asc, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Person } from '../common/actor.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { classes, eventPeople, events } from '../db/schema.js';
import { cellKey, lastChange, record, type Tx } from '../race/cells.js';
import { endOfDayIn } from './dates.js';
import { EntriesService, entriesState } from '../entries/entries.service.js';
import { StartLists } from '../entries/startlist.service.js';

type EventRow = typeof events.$inferSelect;
type ClassRow = typeof classes.$inferSelect;

/** Entries close two weeks before an event starts, at the end of that day where it's held. */
export const CLOSE_DAYS_BEFORE = 14;

export function suggestedClose(e: Pick<EventRow, 'date' | 'timeZone'>): string | null {
  if (!e.date) return null;
  const d = new Date(`${e.date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - CLOSE_DAYS_BEFORE);
  return endOfDayIn(d.toISOString().slice(0, 10), e.timeZone).toISOString();
}

export const toPage = (e: EventRow): EventPage => ({
  name: e.name, date: e.date, endDate: e.endDate, timeZone: e.timeZone, venue: e.venue, mapUrl: e.mapUrl, description: e.description,
  programme: e.programme, fees: e.fees, contact: e.contact, slug: e.slug, publishedAt: e.publishedAt?.toISOString() ?? null,
  entriesCloseAt: e.entriesCloseAt?.toISOString() ?? null, suggestedClose: suggestedClose(e), hideNames: e.hideNames, raceType: e.raceType, version: e.version,
});

export { entriesState } from '../entries/entries.service.js';

const PAGE_FIELDS = ['name', 'date', 'endDate', 'timeZone', 'venue', 'mapUrl', 'description', 'programme', 'fees', 'contact', 'slug', 'entriesCloseAt', 'hideNames', 'raceType'] as const;
type PageField = (typeof PAGE_FIELDS)[number];
const COLUMN: Record<PageField, keyof EventRow> = {
  name: 'name', date: 'date', endDate: 'endDate', timeZone: 'timeZone', venue: 'venue', mapUrl: 'mapUrl', description: 'description', programme: 'programme',
  fees: 'fees', contact: 'contact', slug: 'slug', entriesCloseAt: 'entriesCloseAt', hideNames: 'hideNames', raceType: 'raceType',
};
const shown = (v: unknown) => (v instanceof Date ? v.toISOString() : v ?? null);

/** A short address from the event's name and year: "Mangahao Club Race" in 2027 → mangahao-club-race-2027. */
export function slugFrom(name: string, date: string | null): string {
  const base = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '') || 'event';
  const year = date?.slice(0, 4);
  return year && !base.includes(year) ? `${base}-${year}` : base;
}

const classTitle = (c: ClassRow) => templateFor(c.name)?.title ?? c.name;
const ANYONE: ClassRule = { boat: null, category: null, minAge: null, maxAge: null, ageBy: 'year' };

/**
 * The event page: its details, publishing it, and the public events list. The details are saved
 * together from one form, under the event's version (which also covers its name, date and time
 * zone), so two leads editing at once can't overwrite each other unseen.
 */
@Injectable()
export class EventPages {
  constructor(@Inject(DB) private readonly db: Db, @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly entriesService: EntriesService, private readonly startLists: StartLists) {}

  private async row(db: Db | Tx, id: string, lock = false): Promise<EventRow> {
    const q = db.select().from(events).where(eq(events.id, id));
    const [e] = lock ? await q.for('update') : await q;
    if (!e) throw new NotFoundException('No such event');
    return e;
  }

  async page(id: string): Promise<EventPage> { return toPage(await this.row(this.db, id)); }

  async setPage(id: string, actor: string, req: z.output<typeof EventPageRequest>): Promise<EventPage> {
    await this.db.transaction(async (tx) => {
      const e = await this.row(tx, id, true);
      const want: Record<PageField, unknown> = {
        name: req.name, date: req.date, endDate: req.endDate, timeZone: req.timeZone, venue: req.venue, mapUrl: req.mapUrl, description: req.description,
        programme: req.programme, fees: req.fees, contact: req.contact, slug: req.slug ?? e.slug,
        entriesCloseAt: req.entriesCloseAt ? new Date(req.entriesCloseAt) : null, hideNames: req.hideNames, raceType: req.raceType === undefined ? e.raceType : req.raceType,
      };
      const changed = PAGE_FIELDS.filter((f) => JSON.stringify(shown(want[f])) !== JSON.stringify(shown(e[COLUMN[f]])));
      if (!changed.length) return;
      if (e.version !== req.version) {
        const last = await lastChange(tx, cellKey('event', id, 'page'));
        const body: CellConflict = {
          message: `${last?.by ?? 'Someone'} changed the event's details a moment ago. They're showing now: check them and save again if you still want to.`,
          current: { value: toPage(e), version: e.version, by: last?.by ?? null, at: last?.at.toISOString() ?? null },
        };
        throw new ConflictException(body);
      }
      if (want.slug !== e.slug && want.slug) await this.refuseTakenSlug(tx, String(want.slug), id);
      const set: Partial<EventRow> = { version: e.version + 1 };
      for (const f of changed) (set as Record<string, unknown>)[COLUMN[f]] = want[f];
      await tx.update(events).set(set).where(eq(events.id, id));
      const old: Record<string, unknown> = {}, now: Record<string, unknown> = {};
      for (const f of changed) { old[f] = shown(e[COLUMN[f]]); now[f] = shown(want[f]); }
      await record(tx, { eventId: id, actor }, cellKey('event', id, 'page'), old, now, e.version + 1);
    });
    return this.page(id);
  }

  private async refuseTakenSlug(tx: Tx, slug: string, id: string): Promise<void> {
    const [other] = await tx.select({ id: events.id }).from(events).where(eq(events.slug, slug));
    if (other && other.id !== id) throw new ConflictException({ message: `Another event's page is at ${slug} already. Choose another short address.` });
  }

  /** A free short address: the name's, or with -2, -3… on the end. */
  private async freeSlug(tx: Tx, base: string): Promise<string> {
    const rows = await tx.select({ slug: events.slug }).from(events).where(sql`${events.slug} = ${base} OR ${events.slug} LIKE ${`${base}-%`}`);
    const taken = new Set(rows.map((r) => r.slug));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  }

  /** Put the event on the public list (it needs a date and a venue), or take it off again. */
  async publish(id: string, actor: string, published: boolean, version: number): Promise<EventPage> {
    await this.db.transaction(async (tx) => {
      const e = await this.row(tx, id, true);
      if (!!e.publishedAt === published) return;
      if (e.version !== version) throw new ConflictException({ message: 'The event\'s details were changed a moment ago. Check them, then publish again.' });
      if (published && (!e.date || !e.venue.trim())) throw new BadRequestException('An event needs its date and venue before it goes on the public list');
      const slug = e.slug ?? await this.freeSlug(tx, slugFrom(e.name, e.date));
      await tx.update(events).set({ publishedAt: published ? new Date() : null, slug, version: e.version + 1 }).where(eq(events.id, id));
      await record(tx, { eventId: id, actor, reason: published ? 'published' : 'unpublished' }, cellKey('event', id, 'published'), !published, published, e.version + 1);
    });
    return this.page(id);
  }

  // ---------- the public side ----------

  private summary(e: EventRow): PublicEventSummary {
    return { slug: e.slug!, name: e.name, date: e.date, endDate: e.endDate, venue: e.venue, entries: { state: entriesState(e), closesAt: e.entriesCloseAt?.toISOString() ?? null } };
  }

  /** Published events: still to come (or on now) soonest first, then the last 30 past ones, newest first. */
  async publicList(): Promise<PublicEvents> {
    const last = sql`coalesce(${events.endDate}, ${events.date})`;
    const pub = and(isNotNull(events.publishedAt), isNotNull(events.slug), isNotNull(events.date));
    const [upcoming, past] = await Promise.all([
      this.db.select().from(events).where(and(pub, sql`${last} >= current_date - 1`)).orderBy(asc(events.date), asc(events.name)).limit(200),
      this.db.select().from(events).where(and(pub, sql`${last} < current_date - 1`)).orderBy(desc(events.date)).limit(30),
    ]);
    return { upcoming: upcoming.map((e) => this.summary(e)), past: past.map((e) => this.summary(e)) };
  }

  /** A published event's page by its short address. */
  async publicEvent(slug: string, viewer: Person | null): Promise<PublicEvent> {
    const [e] = await this.db.select().from(events).where(and(eq(events.slug, slug.toLowerCase()), isNotNull(events.publishedAt)));
    if (!e) throw new NotFoundException('There\'s no event at this address. It may have been taken off the list, or its address changed.');
    return this.asPublic(e, viewer);
  }

  /** The page as the public will see it, published or not, for the event's own people. */
  async preview(id: string, viewer: Person | null): Promise<PublicEvent> {
    return this.asPublic(await this.row(this.db, id), viewer);
  }

  private async asPublic(e: EventRow, viewer: Person | null): Promise<PublicEvent> {
    const cls = await this.db.select().from(classes).where(eq(classes.eventId, e.id)).orderBy(asc(classes.position));
    const entered = await this.entriesService.enteredLists(e.id);
    let you: PublicEvent['you'] = null;
    if (this.config.SLALOM_MODE === 'local') you = { role: null };
    else if (viewer) {
      const [m] = await this.db.select({ role: eventPeople.role }).from(eventPeople).where(and(eq(eventPeople.eventId, e.id), eq(eventPeople.personId, viewer.id)));
      if (m || viewer.operator) you = { role: m?.role ?? null };
    }
    return {
      id: e.id, slug: e.slug, name: e.name, date: e.date, endDate: e.endDate, timeZone: e.timeZone, venue: e.venue, mapUrl: e.mapUrl,
      description: e.description, programme: e.programme, fees: e.fees, contact: e.contact, published: !!e.publishedAt,
      entries: { state: entriesState(e), closesAt: e.entriesCloseAt?.toISOString() ?? null }, hideNames: e.hideNames, raceType: e.raceType,
      classes: cls.map((c): PublicClass => ({
        id: c.id, name: c.name, title: classTitle(c), who: describeRule(c.rule ?? ANYONE, e.date), boat: c.rule?.boat ?? null, limit: c.entryLimit,
        entered: entered.get(c.id)?.length ?? 0, list: e.hideNames ? null : entered.get(c.id) ?? [],
      })),
      you,
      startList: await this.startLists.publicStartList(e),
      timedOnLaptop: !!e.downloadedAt,
    };
  }

}
