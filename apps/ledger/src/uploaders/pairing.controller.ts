import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { AuthService } from '@apturo-timing/auth';
import { CheckInRequest, StartPairingRequest } from '@apturo-timing/ledger-client';
import type { Request } from 'express';
import type { z } from 'zod';
import { UploaderKeyGuard, type UploaderRequest } from '../auth/guards.js';
import { bearer } from '../auth/keys.js';
import { LIMITS, RateLimit } from '../common/rate-limit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PairingService } from './pairing.service.js';

/**
 * What uploaders call by themselves: asking for a key (no sign-in; local mode
 * registers them straight away, network mode gives a code for a person to type
 * in) and checking in about every 30 seconds with their key.
 */
@Controller('v1')
export class PairingController {
  constructor(private readonly pairing: PairingService, private readonly auth: AuthService) {}

  @Post('pairing')
  @HttpCode(200)
  @RateLimit(LIMITS.pairing)
  async start(@Body(new ZodPipe(StartPairingRequest)) body: z.output<typeof StartPairingRequest>) {
    const { registered, ...r } = await this.pairing.start(body);
    if (registered) {
      await this.auth.audit.record({ kind: 'uploader.registered', subject: r.uploader!.name, detail: { uploaderId: r.uploader!.id } });
    }
    return r;
  }

  @Get('pairing')
  @RateLimit(LIMITS.pairingPoll)
  status(@Req() req: Request) {
    return this.pairing.status(bearer(req.headers.authorization));
  }

  @Post('checkin')
  @HttpCode(200)
  @UseGuards(UploaderKeyGuard)
  checkIn(@Req() req: UploaderRequest, @Body(new ZodPipe(CheckInRequest)) body: z.output<typeof CheckInRequest>) {
    return this.pairing.checkIn(req.uploaderId, body);
  }
}
