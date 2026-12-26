import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import {
  AddRunsRequest, CellChange, ConfigRef, CreateClassRequest, CreateEventRequest, CreatePointRequest, CopyCompetitors, CreateSetRequest, PromoteRequest, UndoPromotion, DelayRequest, HistorySeq,
  MoveRunRequest, LockRequest, RenumberRequest, SetCourseRequest, SetLiveRequest, StartTimesRequest,
} from '@apturo-timing/slalom-client';
import type { Request } from 'express';
import type { z } from 'zod';
import { actorOf, type SlalomRequest, whoOf } from '../common/actor.js';
import { EventOf, LeadOnly } from '../auth/access.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { RaceService } from './race.service.js';
import { PeopleService } from '../auth/people.service.js';

const version = (v: string | undefined): number => {
  if (!v || !/^\d{1,9}$/.test(v) || v === '0') throw new BadRequestException('Send the version you saw (?version=)');
  return Number(v);
};
const seenOf = (v: string | undefined): string => {
  if (!v || !HistorySeq.safeParse(v).success) throw new BadRequestException('Send the newest change your screen has (?seen=)');
  return v;
};

/** Events, timing points, classes, sets, courses and runs. Every change records who made it. */
@Controller('v1')
export class RaceController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly race: RaceService, private readonly people: PeopleService) {}

  private who(req: Request): string { return actorOf(this.config, req); }

  /** Every event in local mode; in network mode the ones you're on (operators: all, with your role where you have one). */
  @Get('events')
  async list(@Req() req: SlalomRequest) {
    if (!req.person) return this.race.list();
    const list = await this.race.list(await this.people.eventsOf(req.person));
    const roles = await this.people.rolesOn(req.person, list.map((e) => e.id));
    return list.map((e) => ({ ...e, myRole: roles.get(e.id) ?? null }));
  }

  @Post('events')
  @EventOf('event', 'body.copyFrom', true)
  async create(@Req() req: SlalomRequest, @Body(new ZodPipe(CreateEventRequest)) body: z.output<typeof CreateEventRequest>) {
    const d = await this.race.createEvent(this.who(req), body, whoOf(this.config, req).id);
    // Whoever makes an event is its lead.
    if (req.person) await this.people.addLead(d.event.id, req.person);
    return d;
  }

  @Get('events/:id')
  @EventOf('event', 'params.id')
  async detail(@Req() req: SlalomRequest, @Param('id', ParseUUIDPipe) id: string) {
    const d = await this.race.detail(id);
    if (!req.person) return d;
    // Your role on it, so the page shows only what you can open (the event page's settings are the leads').
    const roles = await this.people.rolesOn(req.person, [id]);
    return { ...d, event: { ...d.event, myRole: roles.get(id) ?? null } };
  }

  @Patch('events/:id')
  @LeadOnly('event', 'params.id')
  changeEvent(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CellChange)) c: CellChange) {
    return this.race.changeEvent(id, this.who(req), c);
  }

  @Delete('events/:id')
  @LeadOnly('event', 'params.id')
  @HttpCode(204)
  async removeEvent(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) {
    this.who(req);
    await this.race.removeEvent(id);
  }

  @Post('events/:id/live')
  @EventOf('event', 'params.id')
  @HttpCode(200)
  live(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SetLiveRequest)) b: z.output<typeof SetLiveRequest>) {
    return this.race.setLive(id, this.who(req), b.setId, b.version);
  }

  @Post('events/:id/points')
  @EventOf('event', 'params.id')
  addPoint(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CreatePointRequest)) b: z.output<typeof CreatePointRequest>) {
    return this.race.addPoint(id, this.who(req), b);
  }

  /** When each timing point channel last fired (last three hours), for the setup's check. */
  @Get('events/:id/points/fired')
  @EventOf('event', 'params.id')
  pointsFired(@Param('id', ParseUUIDPipe) id: string) {
    return this.race.pointsFired(id);
  }

  /** Timing points from a site's setup in the ledger, for a race with none yet. */
  @Post('events/:id/points/from-config')
  @EventOf('event', 'params.id')
  useConfig(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ConfigRef)) b: z.output<typeof ConfigRef>) {
    return this.race.useSiteSetup(id, this.who(req), b);
  }

  @Patch('points/:id')
  @EventOf('point', 'params.id')
  changePoint(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CellChange)) c: CellChange) {
    return this.race.changePoint(id, this.who(req), c);
  }

  @Delete('points/:id')
  @EventOf('point', 'params.id')
  @HttpCode(204)
  async removePoint(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query('version') v?: string) {
    await this.race.removePoint(id, this.who(req), version(v));
  }

  @Post('events/:id/classes')
  @EventOf('event', 'params.id')
  addClass(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CreateClassRequest)) b: z.output<typeof CreateClassRequest>) {
    return this.race.addClass(id, this.who(req), b);
  }

  @Patch('classes/:id')
  @EventOf('class', 'params.id')
  changeClass(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CellChange)) c: CellChange) {
    return this.race.changeClass(id, this.who(req), c);
  }

  @Delete('classes/:id')
  @EventOf('class', 'params.id')
  @HttpCode(204)
  async removeClass(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query('version') v?: string) {
    await this.race.removeClass(id, this.who(req), version(v));
  }

  @Post('events/:id/lock')
  @LeadOnly('event', 'params.id')
  @HttpCode(200)
  lockEvent(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(LockRequest)) b: z.output<typeof LockRequest>) {
    return this.race.lock(id, this.who(req), b);
  }

  @Post('events/:id/unlock')
  @LeadOnly('event', 'params.id')
  @HttpCode(204)
  async unlockEvent(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) { await this.race.unlock(id, this.who(req)); }

  @Post('sets/:id/lock')
  @LeadOnly('set', 'params.id')
  @HttpCode(200)
  lockSet(@Req() req: SlalomRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(LockRequest)) b: z.output<typeof LockRequest>) {
    return this.race.lock(req.eventId!, this.who(req), { ...b, setId: id });
  }

  @Post('sets/:id/unlock')
  @LeadOnly('set', 'params.id')
  @HttpCode(204)
  async unlockSet(@Req() req: SlalomRequest, @Param('id', ParseUUIDPipe) id: string) { await this.race.unlock(req.eventId!, this.who(req), id); }

  @Post('events/:id/sets')
  @EventOf('event', 'params.id')
  addSet(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CreateSetRequest)) b: z.output<typeof CreateSetRequest>) {
    return this.race.addSet(id, this.who(req), b);
  }

  @Patch('sets/:id')
  @EventOf('set', 'params.id')
  changeSet(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CellChange)) c: CellChange) {
    return this.race.changeSet(id, this.who(req), c);
  }

  @Put('sets/:id/course')
  @EventOf('set', 'params.id')
  setCourse(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SetCourseRequest)) b: z.output<typeof SetCourseRequest>) {
    return this.race.setCourse(id, this.who(req), b);
  }

  @Delete('sets/:id')
  @LeadOnly('set', 'params.id')
  @HttpCode(204)
  async removeSet(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query('version') v?: string) {
    await this.race.removeSet(id, this.who(req), version(v));
  }

  @Post('sets/:id/runs')
  @EventOf('set', 'params.id')
  addRuns(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(AddRunsRequest)) b: z.output<typeof AddRunsRequest>) {
    return this.race.addRuns(id, this.who(req), b);
  }

  @Post('sets/:id/copy')
  @EventOf('set', 'params.id')
  copyRuns(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CopyCompetitors)) b: z.output<typeof CopyCompetitors>) {
    return this.race.copyRuns(id, this.who(req), b);
  }

  @Post('sets/:id/promote')
  @EventOf('set', 'params.id')
  promote(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PromoteRequest)) b: z.output<typeof PromoteRequest>) {
    return this.race.promote(id, this.who(req), b);
  }

  @Post('sets/:id/promote/undo')
  @EventOf('set', 'params.id')
  @HttpCode(204)
  async undoPromotion(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(UndoPromotion)) b: z.output<typeof UndoPromotion>) {
    await this.race.undoPromotion(id, this.who(req), b.runIds);
  }

  @Post('sets/:id/bibs')
  @EventOf('set', 'params.id')
  @HttpCode(200)
  renumber(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RenumberRequest)) b: z.output<typeof RenumberRequest>) {
    return this.race.renumber(id, this.who(req), b);
  }

  @Post('sets/:id/start-times')
  @EventOf('set', 'params.id')
  @HttpCode(200)
  startTimes(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(StartTimesRequest)) b: z.output<typeof StartTimesRequest>) {
    return this.race.startTimes(id, this.who(req), b);
  }

  @Post('sets/:id/delay')
  @EventOf('set', 'params.id')
  @HttpCode(200)
  delay(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DelayRequest)) b: z.output<typeof DelayRequest>) {
    return this.race.delay(id, this.who(req), b);
  }

  @Patch('runs/:id')
  @EventOf('run', 'params.id')
  changeRun(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CellChange)) c: CellChange) {
    return this.race.changeRun(id, this.who(req), c);
  }

  @Post('runs/:id/move')
  @EventOf('run', 'params.id')
  @HttpCode(200)
  moveRun(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(MoveRunRequest)) b: z.output<typeof MoveRunRequest>) {
    return this.race.moveRun(id, this.who(req), b.to, b.version);
  }

  @Delete('runs/:id')
  @EventOf('run', 'params.id')
  @HttpCode(204)
  async removeRun(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query('seen') seen?: string) {
    await this.race.removeRun(id, this.who(req), seenOf(seen));
  }
}
