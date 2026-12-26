import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { JoinJudgingRequest, JudgeMarksRequest } from '@apturo-timing/slalom-client';
import type { z } from 'zod';
import { EventOf, LeadOnly, Public } from '../auth/access.js';
import { SessionsService } from '../auth/sessions.service.js';
import { actorOf, type Person, type SlalomRequest } from '../common/actor.js';
import { LIMITS, RateLimit } from '../common/rate-limit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { JudgingService } from './judging.service.js';

/** A race's judging link, for its officials. Any of them can show the code; leads make and stop it. */
@Controller('v1/events/:id/judging')
export class JudgingController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly judging: JudgingService) {}

  @Get()
  @EventOf('event', 'params.id')
  view(@Param('id', ParseUUIDPipe) id: string) { return this.judging.view(id); }

  @Post('link')
  @HttpCode(200)
  @LeadOnly('event', 'params.id')
  newLink(@Param('id', ParseUUIDPipe) id: string, @Req() req: SlalomRequest) { return this.judging.newLink(id, actorOf(this.config, req)); }

  @Delete('link')
  @HttpCode(204)
  @LeadOnly('event', 'params.id')
  async stop(@Param('id', ParseUUIDPipe) id: string) { await this.judging.stop(id); }
}

/** Judges' phones: open to anyone with the race's link, then only with the pass it gave them. */
@Controller('v1/judging')
@Public()
export class JudgePhonesController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly judging: JudgingService, private readonly sessions: SessionsService) {}

  private async person(req: SlalomRequest): Promise<Person | null> {
    return this.config.SLALOM_MODE === 'network' ? (await this.sessions.fromRequest(req))?.person ?? null : null;
  }

  @Get('links/:token')
  @RateLimit(LIMITS.joinJudging)
  async link(@Param('token') token: string, @Req() req: SlalomRequest) { return this.judging.link(token, await this.person(req)); }

  @Post('join')
  @HttpCode(200)
  @RateLimit(LIMITS.joinJudging)
  async join(@Req() req: SlalomRequest, @Body(new ZodPipe(JoinJudgingRequest)) b: z.output<typeof JoinJudgingRequest>) {
    if (this.config.SLALOM_MODE === 'network' && req.headers.origin !== new URL(this.config.SLALOM_PUBLIC_URL!).origin) {
      throw new ForbiddenException('Changes must come from this app\'s own pages');
    }
    return this.judging.join(b.token, await this.person(req), b.name);
  }

  @Get('race')
  @RateLimit(LIMITS.judging)
  async race(@Req() req: SlalomRequest, @Query('rev') rev?: string, @Query('gates') gates?: string) {
    const j = await this.judging.judge(req.headers['x-judge-pass']);
    if (typeof gates === 'string') await this.judging.seen(j, [...new Set(gates.split(',').map(Number))].filter((g) => Number.isInteger(g) && g > 0 && g < 100).sort((a, b) => a - b));
    return { race: await this.judging.raceFor(j, typeof rev === 'string' ? rev : undefined) };
  }

  @Post('marks')
  @HttpCode(200)
  @RateLimit(LIMITS.judging)
  async marks(@Req() req: SlalomRequest, @Body(new ZodPipe(JudgeMarksRequest)) b: z.output<typeof JudgeMarksRequest>) {
    return this.judging.mark(await this.judging.judge(req.headers['x-judge-pass']), b.marks);
  }
}
