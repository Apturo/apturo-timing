import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { ConfigContent, CreateSiteRequest, RestoreConfigRequest, UpdateSiteRequest } from '@apturo-timing/race-sheet';
import type { Response } from 'express';
import { z } from 'zod';
import type { SlalomRequest } from '../common/actor.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PersonLedger } from './person-ledger.js';

const Id = ParseUUIDPipe;
/** As the ledger's, without making one from a ledger event: races here send their timing points in full. */
const CreateConfig = z.union([ConfigContent, z.object({ copyFrom: z.uuid(), name: z.string().trim().min(1).max(80).optional() })]);

/**
 * Sites and their saved setups (the ledger calls them configurations) without leaving the app: the
 * ledger's own routes, at the same paths and with the same answers, asked as the person signed in
 * (see UploadersController). The ledger decides who may change what.
 */
@Controller('v1/console/sites')
export class SitesController {
  constructor(private readonly ledger: PersonLedger) {}

  @Get()
  list(@Req() req: SlalomRequest, @Res({ passthrough: true }) res: Response) {
    return this.ledger.look(req, res, (_, c) => c.sites(), () => this.ledger.readableSites(), 'sites');
  }

  @Post()
  create(@Req() req: SlalomRequest, @Res({ passthrough: true }) res: Response, @Body(new ZodPipe(CreateSiteRequest)) b: z.output<typeof CreateSiteRequest>) {
    return this.ledger.as(req, res, (_, c) => c.createSite(b), 'sites');
  }

  @Get(':id')
  one(@Req() req: SlalomRequest, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string) {
    return this.ledger.look(req, res, (_, c) => c.site(id), () => this.ledger.readableSite(id), 'sites');
  }

  @Patch(':id')
  update(@Req() req: SlalomRequest, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Body(new ZodPipe(UpdateSiteRequest)) b: z.output<typeof UpdateSiteRequest>) {
    return this.ledger.as(req, res, (_, c) => c.updateSite(id, b), 'sites');
  }

  @Post(':id/configs')
  createConfig(@Req() req: SlalomRequest, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Body(new ZodPipe(CreateConfig)) b: z.output<typeof CreateConfig>) {
    return this.ledger.as(req, res, (_, c) => c.createConfig(id, b), 'sites');
  }

  @Put(':id/configs/:configId')
  saveConfig(@Req() req: SlalomRequest, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Param('configId', Id) cid: string, @Body(new ZodPipe(ConfigContent)) b: z.output<typeof ConfigContent>) {
    return this.ledger.as(req, res, (_, c) => c.saveConfig(id, cid, b), 'sites');
  }

  @Get(':id/configs/:configId/versions')
  versions(@Req() req: SlalomRequest, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Param('configId', Id) cid: string) {
    return this.ledger.as(req, res, (_, c) => c.configVersions(id, cid), 'sites');
  }

  @Post(':id/configs/:configId/restore')
  restore(@Req() req: SlalomRequest, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Param('configId', Id) cid: string, @Body(new ZodPipe(RestoreConfigRequest)) b: z.output<typeof RestoreConfigRequest>) {
    return this.ledger.as(req, res, (_, c) => c.restoreConfig(id, cid, b.version), 'sites');
  }

  @Delete(':id/configs/:configId')
  @HttpCode(204)
  deleteConfig(@Req() req: SlalomRequest, @Res({ passthrough: true }) res: Response, @Param('id', Id) id: string, @Param('configId', Id) cid: string) {
    return this.ledger.as(req, res, (_, c) => c.deleteConfig(id, cid), 'sites');
  }
}
