import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { type ReadableSite, type ReadableUploader } from '@apturo-timing/ledger-client';
import { CreateReadKeyRequest, type NewReadKey, type ReadKey } from '@apturo-timing/race-sheet';
import { and, asc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { type AuthedRequest, SiteAdminGuard } from '../auth/guards.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { DB, type Db } from '../db/db.module.js';
import { impulses, siteConfigs, siteConfigVersions, sites, siteUploaders, uploaderAdmins, uploaders } from '../db/schema.js';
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
  @Get('uploaders')
  async uploaders(@Req() req: ReadRequest, @Query('person') person?: string): Promise<ReadableUploader[]> {
    if (person !== undefined && !/^[0-9a-f-]{36}$/i.test(person)) throw new BadRequestException('person must be an account id');
    const limit = readLimit(req);
    if (limit && !limit.length) return [];
    const rows = await this.db.select().from(uploaders)
      .where(limit ? inArray(uploaders.id, limit) : undefined).orderBy(asc(uploaders.name));
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [last, linked, configs, kept] = await Promise.all([
      this.db.select({ uploaderId: impulses.uploaderId, at: max(impulses.receivedAt) })
        .from(impulses).where(inArray(impulses.uploaderId, ids)).groupBy(impulses.uploaderId),
      this.db.select().from(siteUploaders).where(inArray(siteUploaders.uploaderId, ids)),
      this.configs(),
      person
        ? this.db.select({ uploaderId: uploaderAdmins.uploaderId }).from(uploaderAdmins).where(eq(uploaderAdmins.userId, person))
        : Promise.resolve([] as { uploaderId: string }[]),
    ]);
    const sitesOf = (id: string) => [...new Set([
      ...linked.filter((l) => l.uploaderId === id).map((l) => l.siteId),
      ...configs.filter((c) => c.uploaderIds.includes(id)).map((c) => c.siteId),
    ])];
    return rows.map((u) => ({
      id: u.id, name: u.name, kind: u.kind, description: u.description, device: u.device,
      lastImpulseAt: last.find((l) => l.uploaderId === u.id)?.at?.toISOString() ?? null,
      siteIds: sitesOf(u.id),
      ...(person ? { yours: kept.some((k) => k.uploaderId === u.id) } : {}),
    }));
  }

  /** Sites and their setups. A key limited to some uploaders sees only setups using none but those. */
  @Get('sites')
  async sites(@Req() req: ReadRequest): Promise<ReadableSite[]> {
    const limit = readLimit(req);
    const [rows, configs] = await Promise.all([this.db.select().from(sites).orderBy(sql`lower(${sites.name})`), this.configs()]);
    const readable = (c: { uploaderIds: string[] }) => !limit || c.uploaderIds.every((id) => limit.includes(id));
    return rows.map((s) => ({
      id: s.id, name: s.name, location: s.location, timeZone: s.timeZone,
      configs: configs.filter((c) => c.siteId === s.id && readable(c)).map((c) => ({
        id: c.id, name: c.name, version: c.version, uploaderIds: c.uploaderIds,
        columns: c.columns.map((col) => ({ name: col.name, role: col.role, channels: col.channels.map((ch) => ({ uploaderId: ch.uploaderId, channel: ch.channel })) })),
      })),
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
