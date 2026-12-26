import { createHash, randomBytes } from 'node:crypto';
import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type DownloadLink, type DownloadResult, type DownloadState, EventDownload } from '@apturo-timing/slalom-client';
import { and, asc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Person } from '../common/actor.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { classes, entries, events, paddlers, runs, sets } from '../db/schema.js';
import { runFor } from '../entries/startlist.service.js';
import { PeopleService } from '../auth/people.service.js';
import { cellKey, record, type Tx, type Who } from '../race/cells.js';

type EventRow = typeof events.$inferSelect;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const partner = alias(paddlers, 'partner');
const LINK_PATH = /^\/v1\/download\/(sd_[A-Za-z0-9_-]{32})$/;
const MAX_BYTES = 5_000_000;
const crewName = (a: string, b: string | null | undefined) => (b ? `${a} & ${b}` : a);

/**
 * Timing on a laptop. The hosted app gives a lead a download link; the laptop's slalom app takes
 * it and makes the race (details, classes, entries, start list; never a date of birth, an email
 * or an account), and gets the latest entries again before the race. From then on the laptop is
 * the race.
 */
@Injectable()
export class Downloads {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, @Inject(DB) private readonly db: Db, private readonly people: PeopleService) {}

  // ---------- the hosted side ----------

  /** A new download link for the event, replacing the last. Shown once; only its hash is kept. */
  async makeLink(eventId: string): Promise<DownloadLink> {
    if (this.config.SLALOM_MODE !== 'network' || !this.config.SLALOM_PUBLIC_URL) throw new ConflictException({ message: 'Download links are made on the hosted app (network mode).' });
    const token = `sd_${randomBytes(24).toString('base64url')}`;
    const now = new Date();
    const [e] = await this.db.update(events).set({ downloadHash: sha256(token), downloadMadeAt: now }).where(eq(events.id, eventId)).returning({ id: events.id });
    if (!e) throw new NotFoundException('No such event');
    return { link: `${this.config.SLALOM_PUBLIC_URL}/v1/download/${token}`, madeAt: now.toISOString() };
  }

  /** The event, for a laptop with its download link. */
  async serve(token: string): Promise<EventDownload> {
    const [e] = /^sd_[A-Za-z0-9_-]{32}$/.test(token) ? await this.db.select().from(events).where(eq(events.downloadHash, sha256(token))) : [];
    if (!e) throw new NotFoundException('That download link doesn\'t work. It may have been replaced by a newer one: ask the race\'s lead for the latest.');
    const [cls, ens] = await Promise.all([
      this.db.select().from(classes).where(eq(classes.eventId, e.id)).orderBy(asc(classes.position)),
      this.db.select({ e: entries, p: paddlers, partner }).from(entries).innerJoin(paddlers, eq(paddlers.id, entries.paddlerId))
        .leftJoin(partner, eq(partner.id, entries.partnerId)).where(eq(entries.eventId, e.id)).orderBy(asc(entries.enteredAt), asc(entries.id)),
    ]);
    let startList: EventDownload['startList'] = null;
    if (e.entriesSetId) {
      const [s] = await this.db.select().from(sets).where(and(eq(sets.id, e.entriesSetId), eq(sets.eventId, e.id)));
      if (s) {
        const rs = await this.db.select({ r: runs, p: paddlers }).from(runs).innerJoin(paddlers, eq(paddlers.id, runs.paddlerId)).where(eq(runs.setId, s.id)).orderBy(asc(runs.position));
        startList = { setName: s.name, runs: rs.map(({ r, p }) => ({ id: r.id, bib: r.bib, sched: r.sched, classId: r.classId, name: p.name, club: p.club })) };
      }
    }
    const names = await this.db.select({ name: sets.name }).from(sets).where(eq(sets.eventId, e.id)).orderBy(asc(sets.position));
    await this.db.update(events).set({ downloadedAt: new Date() }).where(eq(events.id, e.id));
    return {
      format: 1,
      event: { name: e.name, date: e.date, endDate: e.endDate, timeZone: e.timeZone, venue: e.venue, hideNames: e.hideNames, raceType: e.raceType, runs: names.map((x) => x.name) },
      classes: cls.map((c) => ({ id: c.id, name: c.name, rule: c.rule ?? null, limit: c.entryLimit })),
      entries: ens.map(({ e: x, p, partner: q }) => ({
        id: x.id, classId: x.classId, paddler: { name: p.name, showAs: p.showAs }, club: p.club, partner: q ? { name: q.name, showAs: q.showAs } : null,
        late: x.late, byOrganiser: x.byOrganiser, enteredAt: x.enteredAt.toISOString(), enteredBy: x.enteredBy, withdrawn: !!x.withdrawnAt, runId: x.runId,
      })),
      startList,
    };
  }

  // ---------- the laptop's side ----------

  /** Fetch an event from a download link: only that shape of address, https (or http on this computer), small and quick. */
  private async fetchEvent(link: string): Promise<EventDownload> {
    let u: URL;
    try { u = new URL(link); } catch { throw new BadRequestException('That isn\'t a download link. Copy the whole link from the hosted race\'s Entries page.'); }
    const local = u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if ((u.protocol !== 'https:' && !local) || !LINK_PATH.test(u.pathname) || u.search || u.username || u.password) {
      throw new BadRequestException('That isn\'t a download link. It looks like https://slalom.apturo.app/v1/download/sd_…');
    }
    let res: Response;
    try { res = await fetch(u, { signal: AbortSignal.timeout(15_000), redirect: 'error', headers: { accept: 'application/json' } }); }
    catch { throw new BadGatewayException('Couldn\'t reach the hosted app. Is this laptop online?'); }
    if (res.status === 404) throw new NotFoundException('That download link doesn\'t work any more: ask the race\'s lead for the latest.');
    if (!res.ok) throw new BadGatewayException(`The hosted app answered ${res.status}. Try again in a minute (it may be starting up).`);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new BadGatewayException('That download is too big.');
    const parsed = EventDownload.safeParse(JSON.parse(text));
    if (!parsed.success) throw new BadGatewayException('The download wasn\'t an event this app can read. Is the laptop\'s slalom app out of date?');
    return parsed.data;
  }

  async download(link: string, actor: string, person: Person | null): Promise<DownloadResult> {
    const [dup] = await this.db.select({ id: events.id, name: events.name }).from(events).where(eq(events.sourceLink, link.trim()));
    if (dup) throw new ConflictException({ message: `${dup.name} was downloaded already. Open it and use Get latest entries.`, eventId: dup.id });
    const d = await this.fetchEvent(link.trim());
    const r = await this.db.transaction(async (tx) => {
      const [e] = await tx.insert(events).values({
        name: d.event.name, date: d.event.date, endDate: d.event.endDate, timeZone: d.event.timeZone, venue: d.event.venue, hideNames: d.event.hideNames, raceType: d.event.raceType,
        createdBy: actor, sourceLink: link.trim(), sourceDownloadedAt: new Date(),
      }).returning();
      const who: Who = { eventId: e!.id, actor, reason: 'downloaded' };
      await record(tx, who, cellKey('event', e!.id), null, { name: d.event.name }, 1);
      if (d.event.runs.length) await tx.insert(sets).values(d.event.runs.map((name, i) => ({ eventId: e!.id, name, position: i + 1 })));
      const classIds = new Map<string, string>();
      for (const [i, c] of d.classes.entries()) {
        const [x] = await tx.insert(classes).values({ eventId: e!.id, name: c.name, position: i + 1, rule: c.rule, entryLimit: c.limit }).returning({ id: classes.id });
        classIds.set(c.id, x!.id);
      }
      const counts = await this.apply(tx, e!, d, classIds, who);
      return { eventId: e!.id, ...counts };
    });
    if (person) await this.people.addLead(r.eventId, person);
    return r;
  }

  /** Get the latest entries again: new ones are added, withdrawn ones marked, and the start list made if it's new. Nothing on the run sheet moves. */
  async again(eventId: string, actor: string): Promise<DownloadResult> {
    const [e0] = await this.db.select().from(events).where(eq(events.id, eventId));
    if (!e0) throw new NotFoundException('No such event');
    if (!e0.sourceLink) throw new ConflictException({ message: 'This race wasn\'t downloaded from the hosted app.' });
    const d = await this.fetchEvent(e0.sourceLink);
    return this.db.transaction(async (tx) => {
      const [e] = await tx.select().from(events).where(eq(events.id, eventId)).for('update');
      const cls = await tx.select().from(classes).where(eq(classes.eventId, eventId)).orderBy(asc(classes.position));
      // Classes match by name; a class added on the hosted app since is added here too.
      const classIds = new Map<string, string>();
      let pos = Math.max(0, ...cls.map((c) => c.position));
      for (const c of d.classes) {
        const have = cls.find((x) => x.name.toLowerCase() === c.name.toLowerCase());
        if (have) classIds.set(c.id, have.id);
        else {
          const [x] = await tx.insert(classes).values({ eventId, name: c.name, position: ++pos, rule: c.rule, entryLimit: c.limit }).returning({ id: classes.id });
          classIds.set(c.id, x!.id);
        }
      }
      const counts = await this.apply(tx, e!, d, classIds, { eventId, actor, reason: 'downloaded again' });
      await tx.update(events).set({ sourceDownloadedAt: new Date() }).where(eq(events.id, eventId));
      return { eventId, ...counts };
    });
  }

  /** Bring the downloaded entries (and the start list, if there's none here yet) into the race. */
  private async apply(tx: Tx, e: EventRow, d: EventDownload, classIds: Map<string, string>, who: Who): Promise<Omit<DownloadResult, 'eventId'>> {
    const mine = await tx.select().from(entries).where(eq(entries.eventId, e.id));
    const byRemote = new Map(mine.filter((x) => x.remoteId).map((x) => [x.remoteId!, x]));
    const people = await tx.select().from(paddlers).where(eq(paddlers.eventId, e.id));
    const key = (name: string, club: string) => `${name.toLowerCase()}|${club.toLowerCase()}`;
    const byKey = new Map(people.map((p) => [key(p.name, p.club), p.id]));
    const paddler = async (name: string, club: string, showAs: 'full' | 'initial') => {
      const have = byKey.get(key(name, club));
      if (have) return have;
      const [p] = await tx.insert(paddlers).values({ eventId: e.id, name, club, showAs }).returning({ id: paddlers.id });
      byKey.set(key(name, club), p!.id);
      return p!.id;
    };
    let added = 0, withdrawn = 0;
    const localEntry = new Map<string, string>();
    for (const x of d.entries) {
      const classId = classIds.get(x.classId);
      if (!classId) continue;
      const have = byRemote.get(x.id);
      if (have) {
        localEntry.set(x.id, have.id);
        if (x.withdrawn && !have.withdrawnAt) {
          await tx.update(entries).set({ withdrawnAt: new Date(), withdrawnBy: 'Withdrawn online', version: have.version + 1 }).where(eq(entries.id, have.id));
          withdrawn++;
        }
        continue;
      }
      if (x.withdrawn) continue;
      const paddlerId = await paddler(x.paddler.name, x.club, x.paddler.showAs);
      const partnerId = x.partner ? await paddler(x.partner.name, x.club, x.partner.showAs) : null;
      const [n] = await tx.insert(entries).values({
        eventId: e.id, classId, paddlerId, partnerId, late: x.late, enteredAt: new Date(x.enteredAt),
        enteredBy: `${x.enteredBy || 'someone'} (online)`, byOrganiser: x.byOrganiser, remoteId: x.id,
      }).returning({ id: entries.id });
      localEntry.set(x.id, n!.id);
      added++;
    }
    // The start list, if the hosted race has one and this one doesn't yet.
    let startList = false;
    if (d.startList && d.startList.runs.length && !e.entriesSetId) {
      const s = await runFor(tx, e.id, d.startList.setName, who);
      const entryOfRun = new Map(d.entries.filter((x) => x.runId).map((x) => [x.runId!, x]));
      let pos = 0;
      for (const r of d.startList.runs) {
        const x = entryOfRun.get(r.id);
        // A crew's run is one paddler named for both, as on the hosted start list.
        const pid = x && !x.partner ? await paddler(x.paddler.name, x.club, x.paddler.showAs) : await paddler(r.name, r.club, 'full');
        const classId = r.classId ? classIds.get(r.classId) ?? null : null;
        const [run] = await tx.insert(runs).values({ eventId: e.id, setId: s.id, position: ++pos, bib: r.bib, paddlerId: pid, classId, sched: r.sched }).returning({ id: runs.id });
        await record(tx, who, cellKey('run', run!.id), null, { bib: r.bib, name: r.name, club: r.club, sched: r.sched, label: '' }, 1);
        const local = x ? localEntry.get(x.id) : undefined;
        if (local) await tx.update(entries).set({ runId: run!.id }).where(eq(entries.id, local));
      }
      await tx.update(events).set({ entriesSetId: s.id }).where(eq(events.id, e.id));
      startList = true;
    }
    return { added, withdrawn, startList };
  }

}

/** Download state for the Entries page: the hosted link's, or where a laptop's race came from. */
export function downloadState(e: EventRow): DownloadState | null {
  if (!e.downloadMadeAt && !e.sourceLink) return null;
  return {
    linkMadeAt: e.downloadMadeAt?.toISOString() ?? null, downloadedAt: e.downloadedAt?.toISOString() ?? null,
    from: e.sourceLink ? new URL(e.sourceLink).host : null, fromAt: e.sourceDownloadedAt?.toISOString() ?? null,
  };
}

