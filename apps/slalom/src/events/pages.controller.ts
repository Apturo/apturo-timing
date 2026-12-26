import { LIMITS, RateLimit } from '../common/rate-limit.js';
import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Req, Res } from '@nestjs/common';
import { EventPageRequest, PublishRequest } from '@apturo-timing/slalom-client';
import type { Response } from 'express';
import type { z } from 'zod';
import { EventOf, LeadOnly, Public } from '../auth/access.js';
import { SessionsService } from '../auth/sessions.service.js';
import { actorOf, type SlalomRequest } from '../common/actor.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { EventPages } from './pages.js';
import { LiveBoards } from './board.js';
import { LiveResults } from './results.js';

/** The event page's details and publishing them (the event's leads). */
@Controller('v1/events/:id')
export class EventPagesController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly pages: EventPages) {}

  @Put('page')
  @LeadOnly('event', 'params.id')
  setPage(@Req() req: SlalomRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(EventPageRequest)) b: z.output<typeof EventPageRequest>) {
    return this.pages.setPage(id, actorOf(this.config, req), b);
  }

  @Post('publish')
  @HttpCode(200)
  @LeadOnly('event', 'params.id')
  publish(@Req() req: SlalomRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PublishRequest)) b: z.output<typeof PublishRequest>) {
    return this.pages.publish(id, actorOf(this.config, req), b.published, b.version);
  }

  /** The page as the public will see it, even as a draft. */
  @Get('preview')
  @EventOf('event', 'params.id')
  preview(@Req() req: SlalomRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.pages.preview(id, req.person ?? null);
  }
}

/** The public events list and event pages: anyone, signed in or not. */
@Controller('v1/public')
@Public()
export class PublicController {
  constructor(private readonly pages: EventPages, private readonly results: LiveResults, private readonly boards: LiveBoards, private readonly sessions: SessionsService, @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig) {}

  @Get('events')
  @RateLimit(LIMITS.publicPages)
  list() { return this.pages.publicList(); }

  /** Results as they happen; a page left open asks every few seconds. */
  @Get('events/:slug/results')
  @RateLimit(LIMITS.publicResults)
  live(@Param('slug') slug: string) { return this.results.bySlug(String(slug).slice(0, 80)); }

  /** The live board, as server-sent events: `board` with what changed, `gone` if the event is taken off the web. */
  @Get('events/:slug/live/changes')
  @RateLimit(LIMITS.publicResults)
  board(@Param('slug') slug: string, @Res() res: Response) { return this.boards.watch(String(slug).slice(0, 80), res); }

  @Get('events/:slug')
  @RateLimit(LIMITS.publicPages)
  async event(@Req() req: SlalomRequest, @Param('slug') slug: string) {
    const viewer = this.config.SLALOM_MODE === 'network' ? (await this.sessions.fromRequest(req))?.person ?? null : null;
    return this.pages.publicEvent(String(slug).slice(0, 80), viewer);
  }
}
