import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { EventRoleRequest, JoinRequest } from '@apturo-timing/slalom-client';
import type { z } from 'zod';
import type { SlalomRequest } from '../common/actor.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { EventOf, LeadOnly } from './access.js';
import { PeopleService } from './people.service.js';

/** An event's people and its officials' link (network mode only: in local mode everyone on the network can use every event). */
@Controller('v1')
export class PeopleController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly people: PeopleService) {}

  private networkOnly(): void {
    if (this.config.SLALOM_MODE !== 'network') throw new NotFoundException('Events have no people list in local mode: anyone on the network can use them');
  }

  @Get('events/:id/people')
  @EventOf('event', 'params.id')
  list(@Param('id', ParseUUIDPipe) id: string, @Req() req: SlalomRequest) {
    this.networkOnly();
    return this.people.list(id, req.person!);
  }

  @Post('events/:id/link')
  @HttpCode(200)
  @LeadOnly('event', 'params.id')
  newLink(@Param('id', ParseUUIDPipe) id: string, @Req() req: SlalomRequest) {
    this.networkOnly();
    return this.people.newLink(id, req.actor!);
  }

  @Delete('events/:id/link')
  @HttpCode(204)
  @LeadOnly('event', 'params.id')
  async removeLink(@Param('id', ParseUUIDPipe) id: string) {
    this.networkOnly();
    await this.people.removeLink(id);
  }

  @Patch('events/:id/people/:personId')
  @HttpCode(204)
  @LeadOnly('event', 'params.id')
  async setRole(@Param('id', ParseUUIDPipe) id: string, @Param('personId', ParseUUIDPipe) personId: string,
    @Body(new ZodPipe(EventRoleRequest)) b: z.output<typeof EventRoleRequest>) {
    this.networkOnly();
    await this.people.setRole(id, personId, b.role);
  }

  /** A lead takes someone off; anyone can take themselves off. */
  @Delete('events/:id/people/:personId')
  @HttpCode(204)
  @EventOf('event', 'params.id')
  async remove(@Param('id', ParseUUIDPipe) id: string, @Param('personId', ParseUUIDPipe) personId: string, @Req() req: SlalomRequest) {
    this.networkOnly();
    if (personId !== req.person!.id && !req.person!.operator && (await this.people.list(id, req.person!)).myRole !== 'lead') {
      throw new ForbiddenException('Only the event\'s leads can take other people off it');
    }
    await this.people.remove(id, personId);
  }

  /** Open an officials' link. */
  @Post('join')
  @HttpCode(200)
  join(@Req() req: SlalomRequest, @Body(new ZodPipe(JoinRequest)) b: z.output<typeof JoinRequest>) {
    this.networkOnly();
    return this.people.join(b.token, req.person!);
  }
}
