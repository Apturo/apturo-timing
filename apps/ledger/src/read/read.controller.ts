import { Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { type ReadableUploader } from '@apturo-timing/ledger-client';
import { CreateReadKeyRequest, type NewReadKey, type ReadKey } from '@apturo-timing/race-sheet';
import { asc, inArray, max } from 'drizzle-orm';
import type { z } from 'zod';
import { type AuthedRequest, SiteAdminGuard } from '../auth/guards.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { DB, type Db } from '../db/db.module.js';
import { impulses, uploaders } from '../db/schema.js';
import { ReadKeysService } from './read-keys.service.js';
import { ReadGuard, type ReadRequest, readLimit } from './read.guard.js';

/** What an app with a read-only key can read besides impulses: the uploaders it may follow. */
@Controller('v1/read')
@UseGuards(ReadGuard)
export class ReadController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get('uploaders')
  async uploaders(@Req() req: ReadRequest): Promise<ReadableUploader[]> {
    const limit = readLimit(req);
    if (limit && !limit.length) return [];
    const rows = await this.db.select().from(uploaders)
      .where(limit ? inArray(uploaders.id, limit) : undefined).orderBy(asc(uploaders.name));
    if (!rows.length) return [];
    const last = await this.db.select({ uploaderId: impulses.uploaderId, at: max(impulses.receivedAt) })
      .from(impulses).where(inArray(impulses.uploaderId, rows.map((r) => r.id))).groupBy(impulses.uploaderId);
    return rows.map((u) => ({
      id: u.id, name: u.name, kind: u.kind, description: u.description, device: u.device,
      lastImpulseAt: last.find((l) => l.uploaderId === u.id)?.at?.toISOString() ?? null,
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
