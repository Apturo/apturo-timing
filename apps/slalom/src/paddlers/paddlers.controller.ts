import { Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Req } from '@nestjs/common';
import { ClaimRequest, PaddlerRequest, UpdatePaddlerRequest } from '@apturo-timing/slalom-client';
import type { z } from 'zod';
import type { SlalomRequest } from '../common/actor.js';
import { LIMITS, RateLimit } from '../common/rate-limit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { PaddlersService } from './paddlers.service.js';

/** Your paddlers: you and the children you enter (network mode: they belong to an Apturo account). */
@Controller('v1/me/paddlers')
export class PaddlersController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly paddlers: PaddlersService) {}

  private who(req: SlalomRequest) {
    if (this.config.SLALOM_MODE !== 'network' || !req.person) throw new NotFoundException('Paddlers register with an Apturo account, on an app in network mode');
    return req.person;
  }

  @Get()
  list(@Req() req: SlalomRequest) { return this.paddlers.mine(this.who(req)); }

  @Post()
  @RateLimit(LIMITS.paddlers)
  add(@Req() req: SlalomRequest, @Body(new ZodPipe(PaddlerRequest)) b: z.output<typeof PaddlerRequest>) { return this.paddlers.add(this.who(req), b); }

  @Post('claim')
  @HttpCode(200)
  @RateLimit(LIMITS.claim)
  claim(@Req() req: SlalomRequest, @Body(new ZodPipe(ClaimRequest)) b: z.output<typeof ClaimRequest>) { return this.paddlers.claim(this.who(req), b.code); }

  @Put(':id')
  @RateLimit(LIMITS.paddlers)
  update(@Req() req: SlalomRequest, @Param('id') id: string, @Body(new ZodPipe(UpdatePaddlerRequest)) b: z.output<typeof UpdatePaddlerRequest>) {
    return this.paddlers.update(this.who(req), id, b);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: SlalomRequest, @Param('id') id: string) { await this.paddlers.remove(this.who(req), id); }

  @Post(':id/transfer')
  @HttpCode(200)
  @RateLimit(LIMITS.paddlers)
  transfer(@Req() req: SlalomRequest, @Param('id') id: string) { return this.paddlers.transferCode(this.who(req), id); }
}
