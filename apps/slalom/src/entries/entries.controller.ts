import { Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req, UnauthorizedException } from '@nestjs/common';
import { AddEntryRequest, ChangeEntryRequest, EnterRequest } from '@apturo-timing/slalom-client';
import type { z } from 'zod';
import { EventOf, LeadOnly, Public } from '../auth/access.js';
import { SessionsService } from '../auth/sessions.service.js';
import { actorOf, type SlalomRequest } from '../common/actor.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { EntriesService } from './entries.service.js';

/** Entering on an event's public page: signed in with an Apturo account (network mode). */
@Controller('v1/public/events/:slug')
@Public()
export class EnterController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly sessions: SessionsService, private readonly entries: EntriesService) {}

  private async who(req: SlalomRequest) {
    if (this.config.SLALOM_MODE !== 'network') throw new NotFoundException('Entering online is on an app in network mode, where paddlers have Apturo accounts');
    const s = await this.sessions.fromRequest(req);
    if (!s) throw new UnauthorizedException('Sign in with Apturo to enter');
    return s.person;
  }

  @Get('yours')
  async yours(@Req() req: SlalomRequest, @Param('slug') slug: string) { return this.entries.yours(String(slug).slice(0, 80), await this.who(req)); }

  @Post('entries')
  @HttpCode(200)
  async enter(@Req() req: SlalomRequest, @Param('slug') slug: string, @Body(new ZodPipe(EnterRequest)) b: z.output<typeof EnterRequest>) {
    return this.entries.enter(String(slug).slice(0, 80), await this.who(req), b);
  }

  @Delete('entries/:entry')
  async withdraw(@Req() req: SlalomRequest, @Param('slug') slug: string, @Param('entry') entry: string) {
    return this.entries.withdraw(String(slug).slice(0, 80), await this.who(req), entry);
  }
}

/** An event's entries, for its people; its leads add, move and withdraw them. */
@Controller('v1/events/:id/entries')
export class EntriesController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly entries: EntriesService) {}

  @Get()
  @EventOf('event', 'params.id')
  list(@Param('id', ParseUUIDPipe) id: string) { return this.entries.list(id); }

  @Post()
  @LeadOnly('event', 'params.id')
  add(@Req() req: SlalomRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(AddEntryRequest)) b: z.output<typeof AddEntryRequest>) {
    return this.entries.add(id, actorOf(this.config, req), req.person?.id ?? null, b);
  }

  @Patch(':entry')
  @LeadOnly('event', 'params.id')
  change(@Req() req: SlalomRequest, @Param('id', ParseUUIDPipe) id: string, @Param('entry') entry: string, @Body(new ZodPipe(ChangeEntryRequest)) b: z.output<typeof ChangeEntryRequest>) {
    return this.entries.change(id, actorOf(this.config, req), entry, b);
  }
}
