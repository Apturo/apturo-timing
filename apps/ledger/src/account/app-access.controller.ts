import { BadRequestException, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Req, UseGuards } from '@nestjs/common';
import type { User } from '@apturo-timing/auth';
import type { AppAccess } from '@apturo-timing/race-sheet';
import { AccessGuard, type AuthedRequest } from '../auth/guards.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { OidcService } from '../oidc/oidc.service.js';

/** The connected apps you've signed in to that can look after your uploaders for you, and taking that back (network mode). */
@Controller('v1/console/app-access')
@UseGuards(AccessGuard)
export class AppAccessController {
  constructor(@Inject(LEDGER_CONFIG) private readonly config: LedgerConfig, private readonly oidc: OidcService) {}

  private me(req: AuthedRequest): User {
    if (this.config.LEDGER_MODE !== 'network') throw new NotFoundException('Apps only act for people in network mode');
    if (!req.user) throw new BadRequestException('Sign in with a passkey to see your apps');
    return req.user;
  }

  @Get()
  list(@Req() req: AuthedRequest): Promise<AppAccess[]> {
    return this.oidc.appsFor(this.me(req).id);
  }

  @Delete(':clientId')
  @HttpCode(204)
  async end(@Req() req: AuthedRequest, @Param('clientId') clientId: string): Promise<void> {
    await this.oidc.endAppFor(this.me(req).id, clientId);
  }
}
