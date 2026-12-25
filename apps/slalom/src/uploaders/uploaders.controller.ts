import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { AddUploaderAdminRequest, ClaimPairingRequest, SeqString, UpdateUploaderRequest } from '@apturo-timing/ledger-client';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe.js';
import { PersonLedger } from './person-ledger.js';

const Id = ParseUUIDPipe;
const seq = (s: unknown) => (typeof s === 'string' && SeqString.safeParse(s).success ? s : undefined);

/**
 * Looking after your uploaders without leaving the app: the ledger's own uploader routes, at the
 * same paths and with the same answers, asked as the person signed in. Each route is written out
 * here on purpose, so nothing else on the ledger can be reached through this app.
 */
@Controller('v1')
export class UploadersController {
  constructor(private readonly ledger: PersonLedger) {}

  @Get('uploaders')
  list(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.ledger.as(req, res, (l) => l.listUploaders());
  }

  /** Type in the code an uploader is showing. */
  @Post('uploaders/pair')
  @HttpCode(200)
  pair(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body(new ZodPipe(ClaimPairingRequest)) b: z.output<typeof ClaimPairingRequest>) {
    return this.ledger.as(req, res, (l) => l.claimPairing(b));
  }

  /** Fire to identify. */
  @Get('uploaders/fired')
  fired(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Query('afterSeq') afterSeq?: string) {
    return this.ledger.as(req, res, (l) => l.fired(seq(afterSeq)));
  }

  @Get('uploaders/:id')
  one(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string) {
    return this.ledger.as(req, res, (l) => l.getUploader(id));
  }

  @Get('uploaders/:id/impulses')
  impulses(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Query('afterSeq') after?: string, @Query('beforeSeq') before?: string) {
    return this.ledger.as(req, res, (l) => l.uploaderImpulses(id, seq(after), seq(before)));
  }

  @Patch('uploaders/:id')
  update(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Body(new ZodPipe(UpdateUploaderRequest)) b: z.output<typeof UpdateUploaderRequest>) {
    return this.ledger.as(req, res, (l) => l.updateUploader(id, b));
  }

  @Post('uploaders/:id/missed/clear')
  @HttpCode(200)
  clearMissed(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string) {
    return this.ledger.as(req, res, (l) => l.clearMissed(id));
  }

  @Post('uploaders/:id/admins')
  addAdmin(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Body(new ZodPipe(AddUploaderAdminRequest)) b: z.output<typeof AddUploaderAdminRequest>) {
    return this.ledger.as(req, res, (l) => l.addUploaderAdmin(id, b.email));
  }

  @Delete('uploaders/:id/admins/:userId')
  removeAdmin(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Param('userId', Id) userId: string) {
    return this.ledger.as(req, res, (l) => l.removeUploaderAdmin(id, userId));
  }

  @Delete('uploaders/:id/keys/:keyId')
  @HttpCode(204)
  revokeKey(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Param('keyId', Id) keyId: string) {
    return this.ledger.as(req, res, (l) => l.revokeKey(id, keyId));
  }

  /** Say an uploader is used at a site, or no longer is. */
  @Put('console/sites/:site/uploaders/:id')
  @HttpCode(204)
  usedAt(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('site', Id) site: string, @Param('id', Id) id: string) {
    return this.ledger.as(req, res, (l) => l.setUploaderSite(site, id, true));
  }

  @Delete('console/sites/:site/uploaders/:id')
  @HttpCode(204)
  notUsedAt(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('site', Id) site: string, @Param('id', Id) id: string) {
    return this.ledger.as(req, res, (l) => l.setUploaderSite(site, id, false));
  }
}
