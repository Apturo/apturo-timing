import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { User } from '@apturo-timing/auth';
import { CreateOrganisationRequest, MergeOrganisationRequest, RenameOrganisationRequest } from '@apturo-timing/race-sheet';
import type { z } from 'zod';
import { AccessGuard, type AuthedRequest } from '../auth/guards.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { OrganisationsService } from './organisations.service.js';

/** Organisations as tags (network mode only: they're about people). */
@Controller('v1/console/organisations')
@UseGuards(AccessGuard)
export class OrganisationsController {
  constructor(@Inject(LEDGER_CONFIG) private readonly config: LedgerConfig, private readonly service: OrganisationsService) {}

  private me(req: AuthedRequest): User {
    if (this.config.LEDGER_MODE !== 'network') throw new NotFoundException('Organisations are only used in network mode');
    if (!req.user) throw new BadRequestException('Sign in with a passkey to use organisations');
    return req.user;
  }

  @Get()
  list(@Req() req: AuthedRequest) {
    return this.service.list(this.me(req));
  }

  @Post()
  create(@Req() req: AuthedRequest, @Body(new ZodPipe(CreateOrganisationRequest)) body: z.output<typeof CreateOrganisationRequest>) {
    return this.service.create(body.name, this.me(req));
  }

  @Get(':id')
  get(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.service.detail(id, this.me(req));
  }

  @Patch(':id')
  rename(@Req() req: AuthedRequest, @Param('id') id: string, @Body(new ZodPipe(RenameOrganisationRequest)) body: z.output<typeof RenameOrganisationRequest>) {
    return this.service.rename(id, body.name, this.me(req));
  }

  /** Tag yourself in. */
  @Put(':id/me')
  async join(@Req() req: AuthedRequest, @Param('id') id: string) {
    await this.service.join(id, this.me(req));
    return { ok: true };
  }

  @Delete(':id/me')
  async leave(@Req() req: AuthedRequest, @Param('id') id: string) {
    await this.service.leave(id, this.me(req));
    return { ok: true };
  }

  @Post(':id/merge')
  @HttpCode(200)
  async merge(@Req() req: AuthedRequest, @Param('id') id: string, @Body(new ZodPipe(MergeOrganisationRequest)) body: z.output<typeof MergeOrganisationRequest>) {
    await this.service.merge(id, body.into, this.me(req));
    return { ok: true };
  }

  @Delete(':id')
  async remove(@Req() req: AuthedRequest, @Param('id') id: string) {
    await this.service.remove(id, this.me(req));
    return { ok: true };
  }
}
