import {
  Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { AuthService } from '@apturo-timing/auth';
import {
  AddUploaderAdminRequest, ClaimPairingRequest, CreateUploaderRequest, type FiredResponse, SeqString, UpdateUploaderRequest,
} from '@apturo-timing/ledger-client';
import { z } from 'zod';
import { AccessGuard, AppMay, type AuthedRequest } from '../auth/guards.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { Limits } from '../common/limits.js';
import { LIMITS, RateLimit } from '../common/rate-limit.js';
import { hasWorkedWith } from '../common/worked-with.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { DB, type Db } from '../db/db.module.js';
import { PairingService } from './pairing.service.js';
import { UploadersService, type Viewer } from './uploaders.service.js';

/** Local mode has no accounts, so the console sends the name the person typed. */
const ClearMissedRequest = z.object({ actor: z.string().trim().min(1).max(60).optional() });

/**
 * Uploaders: one per device. Anyone signed in can register one (and becomes
 * its admin), see every uploader, and clone one. Only an uploader's admins
 * (and operators) change it, manage its admins or see its keys. A connected app may do most of
 * this for someone signed in to it (AppMay), but is never given a key: typing in a pairing code
 * starts the key the waiting uploader already holds. Such keys, and admins added this way, stay
 * after the app's access ends, like any other.
 */
@Controller('v1/uploaders')
@UseGuards(AccessGuard)
export class UploadersController {
  constructor(
    private readonly uploaders: UploadersService,
    private readonly auth: AuthService,
    private readonly limits: Limits,
    private readonly pairing: PairingService,
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    @Inject(DB) private readonly db: Db,
  ) {}

  /** Register an uploader. The response holds its first key, which is never shown again. */
  @Post()
  async create(@Req() req: AuthedRequest, @Body(new ZodPipe(CreateUploaderRequest)) body: z.output<typeof CreateUploaderRequest>) {
    await this.limits.check('uploaders', req.user);
    const r = await this.uploaders.create(body, req.user ?? null);
    await this.auth.audit.record({ kind: 'uploader.created', subject: r.uploader.name, detail: { uploaderId: r.uploader.id, keyPrefix: r.key.prefix } });
    return r;
  }

  /**
   * Type in the code an uploader is showing: a new uploader with you as its
   * admin, or (uploaderId) a new key for one you look after.
   */
  @Post('pair')
  @AppMay('uploaders')
  @HttpCode(200)
  @RateLimit(LIMITS.pairingClaim)
  async pair(@Req() req: AuthedRequest, @Body(new ZodPipe(ClaimPairingRequest)) body: z.output<typeof ClaimPairingRequest>) {
    const p = await this.pairing.waiting(body.code);
    if (body.uploaderId) await this.uploaders.mustManage(body.uploaderId, this.viewer(req));
    else await this.limits.check('uploaders', req.user);
    const r = await this.pairing.claim(p, req.user ?? null, body);
    const u = await this.uploaders.one(r.uploaderId, this.viewer(req));
    await this.auth.audit.record({ kind: r.created ? 'uploader.paired' : 'key.paired', subject: u.name, detail: { uploaderId: u.id, keyPrefix: r.keyPrefix } });
    return u;
  }

  /**
   * Fire to identify: which uploaders fired after afterSeq (channel and when,
   * never times), from the last two minutes. Without afterSeq, where to start.
   */
  @Get('fired')
  @AppMay('uploaders')
  fired(@Query('afterSeq') afterSeq?: string): Promise<FiredResponse> {
    return this.uploaders.fired(afterSeq && SeqString.safeParse(afterSeq).success ? BigInt(afterSeq) : null);
  }

  /**
   * This uploader's impulses (its admins and operators only, like its keys: times aren't
   * shown to everyone). Without afterSeq, the latest 50; then pass nextAfterSeq for newer ones.
   * beforeSeq: the 50 before that one, for looking further back.
   */
  @Get(':id/impulses')
  @AppMay('uploaders')
  async impulses(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query('afterSeq') afterSeq?: string, @Query('beforeSeq') beforeSeq?: string) {
    await this.uploaders.mustSee(id, this.viewer(req));
    const seq = (s?: string) => (s && SeqString.safeParse(s).success ? BigInt(s) : null);
    return this.uploaders.impulses(id, seq(afterSeq), seq(beforeSeq));
  }

  @Get()
  @AppMay('uploaders')
  list(@Req() req: AuthedRequest) {
    return this.uploaders.list(this.viewer(req));
  }

  @Get(':id')
  @AppMay('uploaders')
  one(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.uploaders.one(id, this.viewer(req));
  }

  @Patch(':id')
  @AppMay('uploaders')
  async update(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(UpdateUploaderRequest)) body: z.output<typeof UpdateUploaderRequest>) {
    await this.uploaders.mustManage(id, this.viewer(req));
    await this.uploaders.update(id, body);
    await this.auth.audit.record({ kind: 'uploader.updated', subject: id, detail: { uploaderId: id, ...body } });
    return this.uploaders.one(id, this.viewer(req));
  }

  /** Make your own copy (new key, you as admin). Anyone can clone any uploader. */
  /** Clear the missed-impulse warnings (old gaps nobody cares about any more). Its admins only. */
  @Post(':id/missed/clear')
  @AppMay('uploaders')
  @HttpCode(200)
  async clearMissed(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ClearMissedRequest)) body: z.output<typeof ClearMissedRequest>) {
    await this.uploaders.mustManage(id, this.viewer(req));
    const by = req.user?.displayName ?? body.actor ?? null;
    if (await this.uploaders.clearMissed(id, by)) {
      await this.auth.audit.record({ kind: 'uploader.missed.cleared', subject: id, detail: { uploaderId: id, by } });
    }
    return this.uploaders.one(id, this.viewer(req));
  }

  @Post(':id/clone')
  async clone(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    await this.limits.check('uploaders', req.user);
    const r = await this.uploaders.clone(id, req.user ?? null);
    await this.auth.audit.record({ kind: 'uploader.cloned', subject: r.uploader.name, detail: { uploaderId: r.uploader.id, from: id, keyPrefix: r.key.prefix } });
    return r;
  }

  /** Add an admin by the email of their account (network mode). */
  @Post(':id/admins')
  @AppMay('uploaders')
  async addAdmin(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(AddUploaderAdminRequest)) body: z.output<typeof AddUploaderAdminRequest>) {
    this.networkOnly();
    await this.uploaders.mustManage(id, this.viewer(req));
    const u = await this.auth.findByEmail(body.email);
    // Operators can add anyone. Others can add people they've worked with, and get the same
    // answer whether or not the email has an account, so it can't be used to find out.
    const me = req.user;
    const ok = !!u && !u.removed && (!me || me.role === 'admin' || this.config.LEDGER_MODE !== 'network' || await hasWorkedWith(this.db, me.id, u.id));
    if (!ok) {
      throw new NotFoundException(`You can add people you already work with (on one of your events or uploaders). Add ${body.email} to one of your events first; they'll be asked to accept.`);
    }
    await this.uploaders.addAdmin(id, u);
    await this.auth.audit.record({ kind: 'uploader.admin.added', subject: u.email, detail: { uploaderId: id } });
    return this.uploaders.one(id, this.viewer(req));
  }

  @Delete(':id/admins/:userId')
  @AppMay('uploaders')
  async removeAdmin(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string) {
    this.networkOnly();
    await this.uploaders.mustManage(id, this.viewer(req));
    await this.uploaders.removeAdmin(id, userId);
    await this.auth.audit.record({ kind: 'uploader.admin.removed', subject: userId, detail: { uploaderId: id } });
    return this.uploaders.one(id, this.viewer(req));
  }

  @Post(':id/keys')
  async createKey(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    await this.uploaders.mustManage(id, this.viewer(req));
    const k = await this.uploaders.createKey(id);
    await this.auth.audit.record({ kind: 'key.created', subject: id, detail: { uploaderId: id, keyPrefix: k.prefix } });
    return k;
  }

  @Delete(':id/keys/:keyId')
  @AppMay('uploaders')
  @HttpCode(204)
  async revokeKey(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('keyId', ParseUUIDPipe) keyId: string) {
    await this.uploaders.mustManage(id, this.viewer(req));
    await this.uploaders.revokeKey(id, keyId);
    await this.auth.audit.record({ kind: 'key.revoked', subject: id, detail: { uploaderId: id, keyId } });
  }

  private viewer(req: AuthedRequest): Viewer {
    if (this.config.LEDGER_MODE === 'local') return { kind: 'local' };
    if (req.viaToken || !req.user) return { kind: 'token' };
    return { kind: 'user', user: req.user };
  }

  private networkOnly(): void {
    if (this.config.LEDGER_MODE !== 'network') throw new NotFoundException('Uploader admins are only used in network mode');
  }
}
