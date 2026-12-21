import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { AuthService, sessionCookie, type User } from '@apturo-timing/auth';
import { CreatePersonalKeyRequest, type NewPersonalKey } from '@apturo-timing/race-sheet';
import type { z } from 'zod';
import { AccessGuard, type AuthedRequest } from '../auth/guards.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { PersonalKeysService } from './personal-keys.service.js';

/**
 * Your keys for AI assistants (network mode). Only a signed-in person manages
 * their own keys; a key can't be used here. Making one needs a recent passkey
 * sign-in, so a stolen browser session can't quietly mint a lasting key.
 */
@Controller('v1/console/keys')
@UseGuards(AccessGuard)
export class PersonalKeysController {
  constructor(
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    private readonly keys: PersonalKeysService,
    private readonly auth: AuthService,
  ) {}

  private me(req: AuthedRequest): User {
    if (this.config.LEDGER_MODE !== 'network') throw new NotFoundException('Keys are only used in network mode. In local mode, MCP clients on this network need no key.');
    if (!req.user) throw new BadRequestException('Sign in with a passkey to manage your keys');
    return req.user;
  }

  @Get()
  list(@Req() req: AuthedRequest) {
    return this.keys.list(this.me(req).id);
  }

  @Post()
  async create(@Req() req: AuthedRequest, @Body(new ZodPipe(CreatePersonalKeyRequest)) body: z.output<typeof CreatePersonalKeyRequest>): Promise<NewPersonalKey> {
    const me = this.me(req);
    const s = await this.auth.sessionUser(sessionCookie(req.headers.cookie));
    if (!this.auth.freshSignIn(s?.signedInAt)) throw new ForbiddenException('Sign in again with your passkey before making a key.');
    return this.keys.create(me, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Req() req: AuthedRequest, @Param('id') id: string): Promise<void> {
    const me = this.me(req);
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new NotFoundException('No such key');
    await this.keys.revoke(me.id, id);
  }
}
