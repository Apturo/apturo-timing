import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type PublicResults, shownName } from '@apturo-timing/slalom-client';
import { eventResults } from '@apturo-timing/slalom-rules';
import { and, eq, isNotNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DB, type Db } from '../db/db.module.js';
import { entries, events, paddlers, runs } from '../db/schema.js';
import { RaceService } from '../race/race.service.js';

type EventRow = typeof events.$inferSelect;
const crewName = (a: string, b: string | null) => (b ? `${a} & ${b}` : a);
const partner = alias(paddlers, 'partner');
/** A whole course can be watching: everyone asking within this time gets the same answer. */
const SAME_FOR_MS = 2_000;

/** A published event's results, live, for anyone. */
@Injectable()
export class LiveResults {
  private readonly recent = new Map<string, Promise<PublicResults>>();
  constructor(@Inject(DB) private readonly db: Db, private readonly race: RaceService) {}

  async bySlug(slug: string): Promise<PublicResults> {
    const [e] = await this.db.select().from(events).where(and(eq(events.slug, slug.toLowerCase()), isNotNull(events.publishedAt)));
    if (!e) throw new NotFoundException('There\'s no event at this address.');
    // Hidden or shown names are part of the answer, so a change to the page isn't kept waiting.
    const key = `${e.id}|${e.version}`;
    let r = this.recent.get(key);
    if (!r) {
      r = this.workOut(e);
      this.recent.set(key, r);
      setTimeout(() => this.recent.delete(key), SAME_FOR_MS).unref();
    }
    return r;
  }

  private async workOut(e: EventRow): Promise<PublicResults> {
    // Timed on a laptop: the runs here aren't the race.
    if (e.downloadedAt) return { live: null, locked: false, views: [] };
    const d = await this.race.detail(e.id);
    const live = d.sets.find((s) => s.id === d.event.liveSetId)?.name ?? null;
    const locked = !!d.event.lockedAt;
    if (!d.runs.some((r) => r.status) && !d.results.some((r) => r.total !== null)) return { live, locked, views: [] };
    const names = e.hideNames ? null : await publicNames(this.db, e.id);
    const run = new Map(d.runs.map((r) => [r.id, r]));
    return {
      live, locked,
      views: eventResults(d).map((v) => ({
        ...v,
        classes: v.classes.map((c) => ({
          ...c,
          groups: c.groups.map((g) => ({
            ...g,
            rows: g.rows.map((x) => {
              const r = run.get(x.runId)!;
              return { ...x, bib: r.bib, name: names && (names.get(r.paddlerId) ?? ''), club: r.club };
            }),
          })),
        })),
      })),
    };
  }
}

/** Names as each paddler chose to show them: from their entry if they have one (both names, for a crew). */
export async function publicNames(db: Db, eventId: string): Promise<Map<string, string>> {
  const [own, entered] = await Promise.all([
    db.select({ id: paddlers.id, name: paddlers.name, showAs: paddlers.showAs }).from(paddlers).where(eq(paddlers.eventId, eventId)),
    db.select({ id: runs.paddlerId, p: paddlers, partner }).from(entries).innerJoin(runs, eq(runs.id, entries.runId))
      .innerJoin(paddlers, eq(paddlers.id, entries.paddlerId)).leftJoin(partner, eq(partner.id, entries.partnerId)).where(eq(entries.eventId, eventId)),
  ]);
  return new Map([
    ...own.map((p): [string, string] => [p.id, shownName(p.name, p.showAs)]),
    ...entered.map((x): [string, string] => [x.id, crewName(shownName(x.p.name, x.p.showAs), x.partner ? shownName(x.partner.name, x.partner.showAs) : null)]),
  ]);
}
