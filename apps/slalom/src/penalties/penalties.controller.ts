import { Body, Controller, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { MarkRequest, RulingRequest } from '@apturo-timing/slalom-client';
import type { Request } from 'express';
import type { z } from 'zod';
import { whoOf } from '../common/actor.js';
import { EventOf } from '../auth/access.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { PenaltiesService } from './penalties.service.js';

@Controller('v1')
export class PenaltiesController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly penalties: PenaltiesService) {}

  /** Enter a gate's penalty for a run: 0, 2 or 50, or null to empty it (crowd judging: your own mark, or null to take it back). */
  @Post('marks')
  @EventOf('run', 'body.runId')
  @HttpCode(200)
  mark(@Req() req: Request, @Body(new ZodPipe(MarkRequest)) b: z.output<typeof MarkRequest>) {
    return this.penalties.mark(whoOf(this.config, req), b);
  }

  /** The rest of a run was clear: 0 on every gate with nothing entered. */
  @Post('runs/:id/rest-clear')
  @EventOf('run', 'params.id')
  @HttpCode(200)
  restClear(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    return this.penalties.restClear(whoOf(this.config, req), id);
  }

  /** Crowd judging: rule on a gate, whatever the marks say, or hand it back to the vote (null). */
  @Post('rulings')
  @EventOf('run', 'body.runId')
  @HttpCode(200)
  rule(@Req() req: Request, @Body(new ZodPipe(RulingRequest)) b: z.output<typeof RulingRequest>) {
    return this.penalties.mark(whoOf(this.config, req), { ...b, device: 'shed' }, { ruling: true });
  }
}
