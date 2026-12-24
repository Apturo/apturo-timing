import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { DownloadRequest } from '@apturo-timing/slalom-client';
import type { z } from 'zod';
import { LeadOnly, Public } from '../auth/access.js';
import { actorOf, type SlalomRequest } from '../common/actor.js';
import { LIMITS, RateLimit } from '../common/rate-limit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { Downloads } from './download.service.js';

/** Timing on a laptop: download links on the hosted app, downloading on the laptop. */
@Controller('v1')
export class DownloadController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly downloads: Downloads) {}

  /** Hosted: a new download link for the event (the old one stops working). */
  @Post('events/:id/download-link')
  @HttpCode(201)
  @LeadOnly('event', 'params.id')
  link(@Param('id', ParseUUIDPipe) id: string) { return this.downloads.makeLink(id); }

  /** Hosted: the event, for whoever has the link (the laptop's slalom app). */
  @Get('download/:token')
  @Public()
  @RateLimit(LIMITS.download)
  serve(@Param('token') token: string) { return this.downloads.serve(String(token).slice(0, 64)); }

  /** On a laptop: make a race from a download link. Whoever downloads it is its lead (network mode). */
  @Post('downloads')
  @HttpCode(201)
  download(@Req() req: SlalomRequest, @Body(new ZodPipe(DownloadRequest)) b: z.output<typeof DownloadRequest>) {
    return this.downloads.download(b.link, actorOf(this.config, req), req.person ?? null);
  }

  /** On a laptop: the latest entries from the hosted app. */
  @Post('events/:id/download-again')
  @HttpCode(200)
  @LeadOnly('event', 'params.id')
  again(@Req() req: SlalomRequest, @Param('id', ParseUUIDPipe) id: string) { return this.downloads.again(id, actorOf(this.config, req)); }
}
