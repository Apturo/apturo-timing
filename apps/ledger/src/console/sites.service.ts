import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  type ConfigContent, ConfigContent as ConfigContentSchema, type ConfigVersion, type CreateConfigRequest, type CreateSiteRequest, foldLog,
  type LogEntry, type Site, type SiteBusy, type SiteConfig, type SiteDetail, type SiteSummary, type UpdateSiteRequest,
} from '@apturo-timing/race-sheet';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { DB, type Db } from '../db/db.module.js';
import {
  eventActions, eventMembers, events, siteConfigs, siteConfigVersions, sites, siteUploaders, uploaders, users,
} from '../db/schema.js';
import type { Actor } from './console.service.js';
import type { Who } from './event-people.service.js';

type SiteRow = typeof sites.$inferSelect;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** How long after its last "make live" an unfinished event still counts as in progress (lunch, a long gap between sets). */
const IN_PROGRESS_MS = 12 * 3600_000;

const toSite = (s: SiteRow): Site => ({
  id: s.id, name: s.name, location: s.location, timeZone: s.timeZone, notes: s.notes, createdAt: s.createdAt.toISOString(),
});
const uuidish = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

/**
 * Sites (places where events are held) and their configurations (saved
 * uploaders and race-sheet columns). Anyone can see and add sites and change
 * configurations, except while an event at the site is in progress: then only
 * that event's people can. Events copy a configuration, so a change never
 * reaches an event that already exists.
 */
@Injectable()
export class SitesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async list(who: Who): Promise<SiteSummary[]> {
    const rows = await this.db.select().from(sites).orderBy(sql`lower(${sites.name})`);
    if (!rows.length) return [];
    const [configs, links, raced] = await Promise.all([
      this.db.select({ id: siteConfigs.id, name: siteConfigVersions.name, siteId: siteConfigs.siteId, uploaderIds: siteConfigVersions.uploaderIds })
        .from(siteConfigs)
        .innerJoin(siteConfigVersions, and(eq(siteConfigVersions.configId, siteConfigs.id), eq(siteConfigVersions.version, siteConfigs.version)))
        .where(isNull(siteConfigs.deletedAt))
        .orderBy(asc(siteConfigs.createdAt)),
      this.db.select().from(siteUploaders),
      who.kind === 'user'
        ? this.db.selectDistinct({ siteId: events.siteId }).from(events)
          .innerJoin(eventMembers, eq(eventMembers.eventId, events.id))
          .where(eq(eventMembers.userId, who.user.id))
        : Promise.resolve([] as { siteId: string | null }[]),
    ]);
    return rows.map((s) => {
      const mine = configs.filter((c) => c.siteId === s.id);
      const linked = links.filter((l) => l.siteId === s.id).map((l) => l.uploaderId);
      const ups = [...new Set([...linked, ...mine.flatMap((c) => c.uploaderIds)])];
      return {
        ...toSite(s), configCount: mine.length, configs: mine.map((c) => ({ id: c.id, name: c.name })), uploaderCount: ups.length,
        uploaderIds: ups, linkedUploaderIds: linked, youRaced: raced.some((r) => r.siteId === s.id),
      };
    });
  }

  async create(req: z.output<typeof CreateSiteRequest>, by: Actor): Promise<Site> {
    await this.nameFree(req.name);
    const [s] = await this.db.insert(sites).values({ ...req, createdBy: by.id }).returning();
    return toSite(s!);
  }

  async update(id: string, patch: z.output<typeof UpdateSiteRequest>): Promise<Site> {
    await this.site(id);
    if (patch.name) await this.nameFree(patch.name, id);
    const [s] = Object.keys(patch).length
      ? await this.db.update(sites).set(patch).where(eq(sites.id, id)).returning()
      : await this.db.select().from(sites).where(eq(sites.id, id));
    return toSite(s!);
  }

  async get(id: string, who: Who): Promise<SiteDetail> {
    const site = await this.site(id);
    const [configs, links, busy] = await Promise.all([this.configs(id), this.db.select().from(siteUploaders).where(eq(siteUploaders.siteId, id)), this.busy(id)]);
    const uploaderIds = [...new Set([...links.map((l) => l.uploaderId), ...configs.flatMap((c) => c.uploaderIds)])];
    return { site: toSite(site), configs, uploaderIds, busy, canEditConfigs: await this.canEdit(id, busy, who) };
  }

  /**
   * Races on at the site, newest first: unfinished events there with
   * uploaders that are live now, or went live in the last 12 hours. (An event
   * with no uploaders isn't timing anything, so it doesn't count.)
   */
  private async racesOn(siteId: string): Promise<{ id: string; name: string }[]> {
    const since = new Date(Date.now() - IN_PROGRESS_MS);
    return this.db
      .select({ id: events.id, name: events.name })
      .from(events)
      .where(and(
        eq(events.siteId, siteId), isNull(events.finishedAt), sql`cardinality(${events.uploaderIds}) > 0`,
        sql`(${events.liveSetId} is not null or exists (select 1 from ${eventActions} a where a.event_id = ${events.id} and a.action->>'type' = 'live' and a.at > ${since}))`,
      ))
      .orderBy(desc(events.createdAt));
  }

  /** The newest race on at the site, if any. */
  async busy(siteId: string): Promise<SiteBusy | null> {
    const e = (await this.racesOn(siteId))[0];
    if (!e) return null;
    const [lead] = await this.db.select({ name: users.displayName }).from(eventMembers)
      .innerJoin(users, eq(users.id, eventMembers.userId))
      .where(and(eq(eventMembers.eventId, e.id), eq(eventMembers.role, 'lead')))
      .orderBy(asc(eventMembers.addedAt)).limit(1);
    return { eventId: e.id, name: e.name, lead: lead?.name ?? null };
  }

  /** Throws unless the configurations can be changed by this person now. */
  async mustEditConfigs(siteId: string, who: Who): Promise<void> {
    await this.site(siteId);
    const busy = await this.busy(siteId);
    if (await this.canEdit(siteId, busy, who)) return;
    throw new ForbiddenException(
      `This site has a race on (${busy!.name}${busy!.lead ? `, run by ${busy!.lead}` : ''}). Its configurations can be changed again when it finishes, or by the people running it.`,
    );
  }

  async createConfig(siteId: string, req: z.output<typeof CreateConfigRequest>, who: Who, by: Actor): Promise<SiteConfig> {
    await this.mustEditConfigs(siteId, who);
    let content: z.output<typeof ConfigContentSchema>;
    let note: string | null = null;
    if ('fromEvent' in req) {
      const [e] = await this.db.select().from(events).where(eq(events.id, req.fromEvent));
      if (!e) throw new NotFoundException('No event with that id');
      const rows = await this.db.select().from(eventActions).where(eq(eventActions.eventId, e.id)).orderBy(asc(eventActions.seq));
      const st = foldLog(rows.map((r): LogEntry => ({ seq: r.seq.toString(), actor: r.actor, at: r.at.toISOString(), action: r.action })));
      if (!st.columns?.length) throw new ConflictException(`${e.name} has no columns set up yet`);
      content = { name: req.name, uploaderIds: st.uploaders, columns: st.columns };
      note = `Made from the event ${e.name}`;
    } else if ('copyFrom' in req) {
      const from = await this.config(req.copyFrom);
      const [fromSite] = await this.db.select({ name: sites.name }).from(sites).where(eq(sites.id, from.siteId));
      content = { name: req.name ?? from.name, uploaderIds: from.uploaderIds, columns: from.columns };
      note = `Copied from ${fromSite?.name ?? 'another site'} › ${from.name}`;
    } else {
      content = req;
    }
    await this.uploadersExist(content.uploaderIds);
    const id = await this.db.transaction(async (tx) => {
      const [c] = await tx.insert(siteConfigs).values({ siteId, version: 1 }).returning();
      await this.addVersion(tx, c!.id, 1, content, note, by);
      return c!.id;
    });
    return this.config(id);
  }

  /** Save a change as a new version. */
  async saveConfig(siteId: string, configId: string, content: z.output<typeof ConfigContentSchema>, who: Who, by: Actor, note: string | null = null): Promise<SiteConfig> {
    await this.mustEditConfigs(siteId, who);
    const cur = await this.config(configId);
    if (cur.siteId !== siteId) throw new NotFoundException('No configuration with that id at this site');
    await this.uploadersExist(content.uploaderIds);
    await this.db.transaction(async (tx) => {
      const [c] = await tx.select().from(siteConfigs).where(eq(siteConfigs.id, configId)).for('update');
      const next = c!.version + 1;
      await this.addVersion(tx, configId, next, content, note, by);
      await tx.update(siteConfigs).set({ version: next }).where(eq(siteConfigs.id, configId));
    });
    return this.config(configId);
  }

  async versions(siteId: string, configId: string): Promise<ConfigVersion[]> {
    const cur = await this.config(configId);
    if (cur.siteId !== siteId) throw new NotFoundException('No configuration with that id at this site');
    const rows = await this.db.select().from(siteConfigVersions).where(eq(siteConfigVersions.configId, configId)).orderBy(desc(siteConfigVersions.version));
    return rows.map((v) => ({
      version: v.version, name: v.name, uploaderIds: v.uploaderIds, columns: v.columns, note: v.note, createdBy: v.createdByName, createdAt: v.createdAt.toISOString(),
    }));
  }

  /** Bring back an older version, as a new version (history is never rewritten). */
  async restore(siteId: string, configId: string, version: number, who: Who, by: Actor): Promise<SiteConfig> {
    const old = (await this.versions(siteId, configId)).find((v) => v.version === version);
    if (!old) throw new NotFoundException('No such version');
    return this.saveConfig(siteId, configId, { name: old.name, uploaderIds: old.uploaderIds, columns: old.columns }, who, by, `Restored version ${version}`);
  }

  async deleteConfig(siteId: string, configId: string, who: Who): Promise<void> {
    await this.mustEditConfigs(siteId, who);
    const done = await this.db.update(siteConfigs).set({ deletedAt: new Date() })
      .where(and(eq(siteConfigs.id, configId), eq(siteConfigs.siteId, siteId), isNull(siteConfigs.deletedAt))).returning({ id: siteConfigs.id });
    if (!done.length) throw new NotFoundException('No configuration with that id at this site');
  }

  /** Mark an uploader as used at a site (its admins decide; the caller checks). */
  async linkUploader(siteId: string, uploaderId: string, by: Actor): Promise<void> {
    await this.site(siteId);
    await this.db.insert(siteUploaders).values({ siteId, uploaderId, addedBy: by.id }).onConflictDoNothing();
  }

  async unlinkUploader(siteId: string, uploaderId: string): Promise<void> {
    await this.db.delete(siteUploaders).where(and(eq(siteUploaders.siteId, siteId), eq(siteUploaders.uploaderId, uploaderId)));
  }

  /** The current version of a configuration (not deleted). */
  async config(id: string): Promise<SiteConfig> {
    if (!uuidish(id)) throw new NotFoundException('No configuration with that id');
    const [r] = await this.db
      .select({ c: siteConfigs, v: siteConfigVersions })
      .from(siteConfigs)
      .innerJoin(siteConfigVersions, and(eq(siteConfigVersions.configId, siteConfigs.id), eq(siteConfigVersions.version, siteConfigs.version)))
      .where(and(eq(siteConfigs.id, id), isNull(siteConfigs.deletedAt)));
    if (!r) throw new NotFoundException('No configuration with that id');
    return {
      id: r.c.id, siteId: r.c.siteId, version: r.c.version, name: r.v.name, uploaderIds: r.v.uploaderIds, columns: r.v.columns,
      updatedAt: r.v.createdAt.toISOString(), updatedBy: r.v.createdByName,
    };
  }

  async site(id: string): Promise<SiteRow> {
    if (!uuidish(id)) throw new NotFoundException('No site with that id');
    const [s] = await this.db.select().from(sites).where(eq(sites.id, id));
    if (!s) throw new NotFoundException('No site with that id');
    return s;
  }

  private async configs(siteId: string): Promise<SiteConfig[]> {
    const rows = await this.db.select({ id: siteConfigs.id }).from(siteConfigs)
      .where(and(eq(siteConfigs.siteId, siteId), isNull(siteConfigs.deletedAt))).orderBy(asc(siteConfigs.createdAt));
    return Promise.all(rows.map((r) => this.config(r.id)));
  }

  /** No race on, or you're on one of the races on there (so one event can't lock out another's people). */
  private async canEdit(siteId: string, busy: SiteBusy | null, who: Who): Promise<boolean> {
    if (!busy || who.kind === 'everyone' || who.user.role === 'admin') return true;
    const ids = (await this.racesOn(siteId)).map((e) => e.id);
    if (!ids.length) return true;
    const [m] = await this.db.select().from(eventMembers)
      .where(and(inArray(eventMembers.eventId, ids), eq(eventMembers.userId, who.user.id))).limit(1);
    return !!m;
  }

  private async addVersion(tx: Tx, configId: string, version: number, c: ConfigContent & { columns: unknown[] }, note: string | null, by: Actor) {
    await tx.insert(siteConfigVersions).values({
      configId, version, name: c.name, uploaderIds: c.uploaderIds, columns: c.columns as never, note, createdBy: by.id, createdByName: by.name,
    });
  }

  private async uploadersExist(ids: string[]): Promise<void> {
    if (!ids.length) return;
    const found = await this.db.select({ id: uploaders.id }).from(uploaders).where(inArray(uploaders.id, ids));
    if (found.length !== new Set(ids).size) throw new NotFoundException('One of those uploaders does not exist');
  }

  private async nameFree(name: string, except?: string): Promise<void> {
    const [s] = await this.db.select({ id: sites.id }).from(sites).where(sql`lower(${sites.name}) = lower(${name.trim()})`);
    if (s && s.id !== except) throw new ConflictException(`There's already a site called ${name.trim()}. Use that one, or give this one a more specific name (e.g. "${name.trim()} top course").`);
  }
}
