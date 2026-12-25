import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Req, UseGuards,
} from '@nestjs/common';
import { AuthService } from '@apturo-timing/auth';
import {
  ConfigContent, CreateConfigRequest, CreateSiteRequest, RestoreConfigRequest, UpdateSiteRequest,
} from '@apturo-timing/race-sheet';
import type { z } from 'zod';
import { AccessGuard, AppMay, type AuthedRequest } from '../auth/guards.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { UploadersService } from '../uploaders/uploaders.service.js';
import type { Actor } from './console.service.js';
import { EventPeopleService, type Who } from './event-people.service.js';
import { SitesService } from './sites.service.js';

/**
 * Sites and their configurations. Anyone can see and add sites and change
 * configurations, except during a race there (then only its people can).
 * A connected app may do the same for someone signed in to it (AppMay), but not from an event.
 * In local mode, the name typed in the console comes in the X-Actor header.
 */
@Controller('v1/console/sites')
@UseGuards(AccessGuard)
export class SitesController {
  constructor(
    private readonly sites: SitesService,
    private readonly people: EventPeopleService,
    private readonly uploaders: UploadersService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @AppMay('sites')
  list(@Req() req: AuthedRequest) {
    return this.sites.list(this.people.who(req));
  }

  @Post()
  @AppMay('sites')
  async create(@Req() req: AuthedRequest, @Body(new ZodPipe(CreateSiteRequest)) body: z.output<typeof CreateSiteRequest>) {
    const s = await this.sites.create(body, actor(req));
    await this.auth.audit.record({ kind: 'site.created', subject: s.name, detail: { siteId: s.id } });
    return s;
  }

  @Get(':id')
  @AppMay('sites')
  get(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.sites.get(id, this.people.who(req));
  }

  @Patch(':id')
  @AppMay('sites')
  async update(@Req() req: AuthedRequest, @Param('id') id: string, @Body(new ZodPipe(UpdateSiteRequest)) body: z.output<typeof UpdateSiteRequest>) {
    actor(req);
    const s = await this.sites.update(id, body);
    await this.auth.audit.record({ kind: 'site.updated', subject: s.name, detail: { siteId: id, ...body } });
    return s;
  }

  @Post(':id/configs')
  @AppMay('sites')
  async createConfig(@Req() req: AuthedRequest, @Param('id') id: string, @Body(new ZodPipe(CreateConfigRequest)) body: z.output<typeof CreateConfigRequest>) {
    const who = this.people.who(req);
    if ('fromEvent' in body) {
      // Events aren't open to apps, so neither is reading one's setup this way.
      if (req.viaApp) throw new ForbiddenException('Apps can\'t use an event\'s setup: open the ledger itself');
      await this.people.require(body.fromEvent, who, 'view');
    }
    const c = await this.sites.createConfig(id, body, who, actor(req));
    await this.audit(req, 'site.config.created', c.name, id, c.id, c.version);
    return c;
  }

  @Put(':id/configs/:configId')
  @AppMay('sites')
  async saveConfig(@Req() req: AuthedRequest, @Param('id') id: string, @Param('configId') cid: string, @Body(new ZodPipe(ConfigContent)) body: z.output<typeof ConfigContent>) {
    const c = await this.sites.saveConfig(id, cid, body, this.people.who(req), actor(req));
    await this.audit(req, 'site.config.changed', c.name, id, c.id, c.version);
    return c;
  }

  @Get(':id/configs/:configId/versions')
  @AppMay('sites')
  versions(@Param('id') id: string, @Param('configId') cid: string) {
    return this.sites.versions(id, cid);
  }

  @Post(':id/configs/:configId/restore')
  @AppMay('sites')
  async restore(@Req() req: AuthedRequest, @Param('id') id: string, @Param('configId') cid: string, @Body(new ZodPipe(RestoreConfigRequest)) body: z.output<typeof RestoreConfigRequest>) {
    const c = await this.sites.restore(id, cid, body.version, this.people.who(req), actor(req));
    await this.audit(req, 'site.config.restored', c.name, id, c.id, c.version);
    return c;
  }

  @Delete(':id/configs/:configId')
  @AppMay('sites')
  @HttpCode(204)
  async deleteConfig(@Req() req: AuthedRequest, @Param('id') id: string, @Param('configId') cid: string) {
    actor(req);
    const c = await this.sites.config(cid);
    await this.sites.deleteConfig(id, cid, this.people.who(req));
    await this.audit(req, 'site.config.deleted', c.name, id, cid, c.version);
  }

  /** "Used at": an uploader's admins say it's used at this site. */
  @Put(':id/uploaders/:uploaderId')
  @AppMay('uploaders')
  @HttpCode(204)
  async link(@Req() req: AuthedRequest, @Param('id') id: string, @Param('uploaderId', ParseUUIDPipe) uid: string) {
    await this.uploaders.mustManage(uid, this.viewer(req));
    await this.sites.linkUploader(id, uid, actor(req));
    await this.auth.audit.record({ kind: 'site.uploader.linked', subject: uid, detail: { siteId: id, uploaderId: uid } });
  }

  @Delete(':id/uploaders/:uploaderId')
  @AppMay('uploaders')
  @HttpCode(204)
  async unlink(@Req() req: AuthedRequest, @Param('id') id: string, @Param('uploaderId', ParseUUIDPipe) uid: string) {
    await this.uploaders.mustManage(uid, this.viewer(req));
    await this.sites.unlinkUploader(id, uid);
    await this.auth.audit.record({ kind: 'site.uploader.unlinked', subject: uid, detail: { siteId: id, uploaderId: uid } });
  }

  private viewer(req: AuthedRequest) {
    const who: Who = this.people.who(req);
    return who.kind === 'user' ? { kind: 'user' as const, user: who.user } : { kind: 'token' as const };
  }

  private async audit(req: AuthedRequest, kind: string, name: string, siteId: string, configId: string, version: number) {
    void req;
    await this.auth.audit.record({ kind, subject: name, detail: { siteId, configId, version } });
  }
}

/** Who made the change: the signed-in person, or the name typed in the console (local mode). */
function actor(req: AuthedRequest): Actor {
  if (req.user) return { name: req.user.displayName, id: req.user.id };
  const typed = req.headers['x-actor'];
  const name = typeof typed === 'string' ? decodeURIComponent(typed).trim().slice(0, 60) : '';
  if (name) return { name, id: null };
  if (req.viaToken) return { name: 'admin token', id: null };
  throw new BadRequestException('Enter your name first: every change is recorded against a name.');
}
