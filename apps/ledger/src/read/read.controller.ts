import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { users } from '@apturo-timing/auth/schema';
import { type DeletedAccounts, type ReadableSite, type ReadableUploader, type UploaderChannels } from '@apturo-timing/ledger-client';
import { CreateReadKeyRequest, type NewReadKey, type ReadKey } from '@apturo-timing/race-sheet';
import { and, asc, eq, gt, inArray, isNotNull, isNull, max, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { type AuthedRequest, SiteAdminGuard } from '../auth/guards.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { DB, type Db } from '../db/db.module.js';
import { impulses, siteConfigs, siteConfigVersions, sites, siteUploaders, uploaderAdmins, uploaders, uploaderStatus } from '../db/schema.js';
import { toStatus } from '../uploaders/uploaders.service.js';
import { ReadKeysService } from './read-keys.service.js';
import { ReadGuard, type ReadRequest, readLimit } from './read.guard.js';

/**
 * What an app with a read-only key can read besides impulses: the uploaders it may follow, and
 * sites with their saved setups, so a race can be set up from a site instead of by hand. Sites
 * and uploaders are visible to anyone signed in to the console too.
 */
@Controller('v1/read')
@UseGuards(ReadGuard)
export class ReadController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The current version of every configuration that isn't deleted. */
  private configs() {
    return this.db.select({
      id: siteConfigs.id, siteId: siteConfigs.siteId, version: siteConfigs.version, createdAt: siteConfigs.createdAt,
      name: siteConfigVersions.name, uploaderIds: siteConfigVersions.uploaderIds, columns: siteConfigVersions.columns,
    }).from(siteConfigs)
      .innerJoin(siteConfigVersions, and(eq(siteConfigVersions.configId, siteConfigs.id), eq(siteConfigVersions.version, siteConfigs.version)))
      .where(isNull(siteConfigs.deletedAt))
      .orderBy(asc(siteConfigs.createdAt));
  }

  /**
   * ?person= (a ledger account's id, as Sign in with Apturo's `sub`) marks the uploaders that person
   * keeps, so an app can list them first.
   */
  /**
   * The channels an uploader has sent on lately (its newest 5,000 impulses, test impulses left
   * out), newest first. The ledger doesn't know what channels a device has, whatever it is, so an
   * app offers these when setting up timing.
   */
  @Get('uploaders/:id/channels')
  async channels(@Req() req: ReadRequest, @Param('id') id: string): Promise<UploaderChannels> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Not an uploader id');
    const limit = readLimit(req);
    if (limit && !limit.includes(id)) throw new NotFoundException('No such uploader');
    const [u] = await this.db.select({ id: uploaders.id }).from(uploaders).where(eq(uploaders.id, id));
    if (!u) throw new NotFoundException('No such uploader');
    const rows = await this.db.execute<{ channel: string; at: Date | string }>(sql`
      select channel, max(received_at) as at from (
        select channel, received_at from ledger.impulses where uploader_id = ${id} order by seq desc limit 5000
      ) recent where channel <> 'TEST' group by channel order by max(received_at) desc limit 64`);
    return { channels: rows.rows.map((r) => ({ channel: r.channel, lastAt: new Date(r.at).toISOString() })) };
  }

  /**
   * Accounts deleted after `since`, oldest first (at most 1,000 at a time): an app that signs
   * people in with the ledger (the slalom app) deletes what it keeps about them too, such as a
   * paddler's date of birth. Only ids, never names or emails.
   */
  @Get('deleted-accounts')
  async deletedAccounts(@Query('since') since?: string): Promise<DeletedAccounts> {
    const from = since ? new Date(since) : null;
    if (!from || Number.isNaN(from.getTime())) throw new BadRequestException('since must be a time, e.g. 2027-01-01T00:00:00Z');
    const rows = await this.db.select({ id: users.id, at: users.deletedAt }).from(users)
      .where(and(isNotNull(users.deletedAt), gt(users.deletedAt, from))).orderBy(asc(users.deletedAt)).limit(1000);
    return { accounts: rows.map((r) => r.id), until: (rows.at(-1)?.at ?? from).toISOString() };
  }

  @Get('uploaders')
  async uploaders(@Req() req: ReadRequest, @Query('person') person?: string): Promise<ReadableUploader[]> {
    if (person !== undefined && !/^[0-9a-f-]{36}$/i.test(person)) throw new BadRequestException('person must be an account id');
    const limit = readLimit(req);
    if (limit && !limit.length) return [];
    const rows = await this.db.select().from(uploaders)
      .where(limit ? inArray(uploaders.id, limit) : undefined).orderBy(asc(uploaders.name));
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [last, linked, configs, kept, status] = await Promise.all([
      this.db.select({ uploaderId: impulses.uploaderId, at: max(impulses.receivedAt) })
        .from(impulses).where(inArray(impulses.uploaderId, ids)).groupBy(impulses.uploaderId),
      this.db.select().from(siteUploaders).where(inArray(siteUploaders.uploaderId, ids)),
      this.configs(),
      person
        ? this.db.select({ uploaderId: uploaderAdmins.uploaderId }).from(uploaderAdmins).where(eq(uploaderAdmins.userId, person))
        : Promise.resolve([] as { uploaderId: string }[]),
      this.db.select().from(uploaderStatus).where(inArray(uploaderStatus.uploaderId, ids)),
    ]);
    const now = Date.now();
    const sitesOf = (id: string) => [...new Set([
      ...linked.filter((l) => l.uploaderId === id).map((l) => l.siteId),
      ...configs.filter((c) => c.uploaderIds.includes(id)).map((c) => c.siteId),
    ])];
    const statusOf = new Map(status.map((s) => [s.uploaderId, toStatus(s, now)]));
    return rows.map((u) => ({
      id: u.id, name: u.name, kind: u.kind, description: u.description, device: u.device,
      lastImpulseAt: last.find((l) => l.uploaderId === u.id)?.at?.toISOString() ?? null,
      siteIds: sitesOf(u.id),
      online: statusOf.get(u.id)?.online ?? false,
      checkedInAt: statusOf.get(u.id)?.checkedInAt ?? null,
      deviceConnected: statusOf.get(u.id)?.deviceConnected ?? null,
      clockOffsetMs: statusOf.get(u.id)?.clockOffsetMs ?? null,
      ...(person ? { yours: kept.some((k) => k.uploaderId === u.id) } : {}),
    }));
  }

  /** Sites and their setups. A key limited to some uploaders sees only setups using none but those. */
  @Get('sites')
  async sites(@Req() req: ReadRequest): Promise<ReadableSite[]> {
    const limit = readLimit(req);
    const [rows, configs, linked] = await Promise.all([this.db.select().from(sites).orderBy(sql`lower(${sites.name})`), this.configs(), this.db.select().from(siteUploaders)]);
    const readable = (c: { uploaderIds: string[] }) => !limit || c.uploaderIds.every((id) => limit.includes(id));
    return rows.map((s) => ({
      id: s.id, name: s.name, location: s.location, timeZone: s.timeZone,
      configs: configs.filter((c) => c.siteId === s.id && readable(c)).map((c) => ({
        id: c.id, name: c.name, version: c.version, uploaderIds: c.uploaderIds,
        columns: c.columns.map((col) => ({ name: col.name, role: col.role, channels: col.channels.map((ch) => ({ uploaderId: ch.uploaderId, channel: ch.channel })) })),
      })),
      linkedUploaderIds: linked.filter((l) => l.siteId === s.id && (!limit || limit.includes(l.uploaderId))).map((l) => l.uploaderId),
    }));
  }
}

/** "Connect a slalom app": operators make and revoke read-only keys. */
@Controller('v1/console/read-keys')
@UseGuards(SiteAdminGuard)
export class ReadKeysController {
  constructor(private readonly keys: ReadKeysService) {}

  @Get()
  list(): Promise<ReadKey[]> {
    return this.keys.list();
  }

  @Post()
  create(@Req() req: AuthedRequest, @Body(new ZodPipe(CreateReadKeyRequest)) body: z.output<typeof CreateReadKeyRequest>): Promise<NewReadKey> {
    return this.keys.create(req.user, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Param('id') id: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new NotFoundException('No such key');
    await this.keys.revoke(id);
  }
}
