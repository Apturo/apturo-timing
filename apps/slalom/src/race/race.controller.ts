import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import {
  AddRunsRequest, CellChange, CreateClassRequest, CreateEventRequest, CreatePointRequest, CreateSetRequest, DelayRequest, HistorySeq,
  MoveRunRequest, RenumberRequest, SetCourseRequest, SetLiveRequest, StartTimesRequest,
} from '@apturo-timing/slalom-client';
import type { Request } from 'express';
import type { z } from 'zod';
import { actorOf, mayRead } from '../common/actor.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { RaceService } from './race.service.js';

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
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly race: RaceService) {}

  private who(req: Request): string { return actorOf(this.config, req); }

  @Get('events')
  list() { mayRead(this.config); return this.race.list(); }

  @Post('events')
  create(@Req() req: Request, @Body(new ZodPipe(CreateEventRequest)) body: z.output<typeof CreateEventRequest>) {
    return this.race.createEvent(this.who(req), body);
  }

  @Get('events/:id')
  detail(@Param('id', ParseUUIDPipe) id: string) { mayRead(this.config); return this.race.detail(id); }

  @Patch('events/:id')
  changeEvent(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CellChange)) c: CellChange) {
    return this.race.changeEvent(id, this.who(req), c);
  }

  @Post('events/:id/live')
  @HttpCode(200)
  live(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SetLiveRequest)) b: z.output<typeof SetLiveRequest>) {
    return this.race.setLive(id, this.who(req), b.setId, b.version);
  }

  @Post('events/:id/points')
  addPoint(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CreatePointRequest)) b: z.output<typeof CreatePointRequest>) {
    return this.race.addPoint(id, this.who(req), b);
  }

  @Patch('points/:id')
  changePoint(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CellChange)) c: CellChange) {
    return this.race.changePoint(id, this.who(req), c);
  }

  @Delete('points/:id')
  @HttpCode(204)
  async removePoint(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query('version') v?: string) {
    await this.race.removePoint(id, this.who(req), version(v));
  }

  @Post('events/:id/classes')
  addClass(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CreateClassRequest)) b: z.output<typeof CreateClassRequest>) {
    return this.race.addClass(id, this.who(req), b.name);
  }

  @Patch('classes/:id')
  changeClass(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CellChange)) c: CellChange) {
    return this.race.changeClass(id, this.who(req), c);
  }

  @Delete('classes/:id')
  @HttpCode(204)
  async removeClass(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query('version') v?: string) {
    await this.race.removeClass(id, this.who(req), version(v));
  }

  @Post('events/:id/sets')
  addSet(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CreateSetRequest)) b: z.output<typeof CreateSetRequest>) {
    return this.race.addSet(id, this.who(req), b);
  }

  @Patch('sets/:id')
  changeSet(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CellChange)) c: CellChange) {
    return this.race.changeSet(id, this.who(req), c);
  }

  @Put('sets/:id/course')
  setCourse(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SetCourseRequest)) b: z.output<typeof SetCourseRequest>) {
    return this.race.setCourse(id, this.who(req), b);
  }

  @Delete('sets/:id')
  @HttpCode(204)
  async removeSet(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query('version') v?: string) {
    await this.race.removeSet(id, this.who(req), version(v));
  }

  @Post('sets/:id/runs')
  addRuns(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(AddRunsRequest)) b: z.output<typeof AddRunsRequest>) {
    return this.race.addRuns(id, this.who(req), b);
  }

  @Post('sets/:id/bibs')
  @HttpCode(200)
  renumber(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(RenumberRequest)) b: z.output<typeof RenumberRequest>) {
    return this.race.renumber(id, this.who(req), b);
  }

  @Post('sets/:id/start-times')
  @HttpCode(200)
  startTimes(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(StartTimesRequest)) b: z.output<typeof StartTimesRequest>) {
    return this.race.startTimes(id, this.who(req), b);
  }

  @Post('sets/:id/delay')
  @HttpCode(200)
  delay(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(DelayRequest)) b: z.output<typeof DelayRequest>) {
    return this.race.delay(id, this.who(req), b);
  }

  @Patch('runs/:id')
  changeRun(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CellChange)) c: CellChange) {
    return this.race.changeRun(id, this.who(req), c);
  }

  @Post('runs/:id/move')
  @HttpCode(200)
  moveRun(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(MoveRunRequest)) b: z.output<typeof MoveRunRequest>) {
    return this.race.moveRun(id, this.who(req), b.to, b.version);
  }

  @Delete('runs/:id')
  @HttpCode(204)
  async removeRun(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Query('seen') seen?: string) {
    await this.race.removeRun(id, this.who(req), seenOf(seen));
  }
}
