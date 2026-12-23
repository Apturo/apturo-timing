import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { KeyInRequest, MarkerRequest, MoveTimeRequest, RecoverRequest, TimeCell } from '@apturo-timing/slalom-client';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { actorOf, whoOf } from '../common/actor.js';
import { EventOf, LeadOnly } from '../auth/access.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { historySeq } from '../race/cells.js';
import { DB, type Db } from '../db/db.module.js';
import { ChangeBus } from './bus.js';
import { TimesService } from './times.service.js';

/** How often an open change stream says it's still there, so proxies keep it open. */
const PING_MS = 25_000;

/** Times: markers, False time, ×, move and swap, Recover time, key in, undo, and live changes. */
@Controller('v1')
export class TimesController {
  constructor(
    @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig,
    @Inject(DB) private readonly db: Db,
    private readonly times: TimesService,
    private readonly bus: ChangeBus,
  ) {}

  private who(req: Request): string { return actorOf(this.config, req); }

  @Post('sets/:id/markers/:pointId')
  @EventOf('set', 'params.id')
  @HttpCode(200)
  marker(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Param('pointId', ParseUUIDPipe) pointId: string,
    @Body(new ZodPipe(MarkerRequest)) b: z.output<typeof MarkerRequest>) {
    return this.times.marker(id, pointId, this.who(req), b);
  }

  @Post('times/void')
  @EventOf('run', 'body.runId')
  @HttpCode(200)
  falseTime(@Req() req: Request, @Body(new ZodPipe(TimeCell)) b: TimeCell) { return this.times.falseTime(this.who(req), b); }

  @Post('times/clear')
  @EventOf('run', 'body.runId')
  @HttpCode(200)
  clear(@Req() req: Request, @Body(new ZodPipe(TimeCell)) b: TimeCell) { return this.times.clear(this.who(req), b); }

  @Post('times/move')
  @EventOf('run', 'body.from.runId')
  @HttpCode(200)
  move(@Req() req: Request, @Body(new ZodPipe(MoveTimeRequest)) b: z.output<typeof MoveTimeRequest>) { return this.times.move(this.who(req), b); }

  @Post('times/recover')
  @EventOf('run', 'body.runId')
  @HttpCode(200)
  recover(@Req() req: Request, @Body(new ZodPipe(RecoverRequest)) b: z.output<typeof RecoverRequest>) { return this.times.recover(this.who(req), b); }

  @Post('times/key-in')
  @EventOf('run', 'body.runId')
  @HttpCode(200)
  keyIn(@Req() req: Request, @Body(new ZodPipe(KeyInRequest)) b: z.output<typeof KeyInRequest>) { return this.times.keyIn(this.who(req), b); }

  @Get('runs/:id/times/:pointId/crossings')
  @EventOf('run', 'params.id')
  crossings(@Param('id', ParseUUIDPipe) id: string, @Param('pointId', ParseUUIDPipe) pointId: string) {
    return this.times.crossingsFor(id, pointId);
  }

  @Post('events/:id/undo')
  @EventOf('event', 'params.id')
  @HttpCode(200)
  undo(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string) { return this.times.undo(id, whoOf(this.config, req)); }

  /**
   * Server-sent events: `changed` with the event's newest history number whenever anything in it
   * changes (a time arrives, someone edits), so open screens fetch it again. Coalesced: at most
   * one message per 100 ms.
   */
  @Get('events/:id/changes')
  @EventOf('event', 'params.id')
  changes(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response): void {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(': open\n\n');
    let timer: NodeJS.Timeout | null = null;
    const send = () => {
      timer = null;
      void historySeq(this.db, id).then((seq) => res.write(`event: changed\ndata: ${JSON.stringify({ historySeq: seq })}\n\n`), () => undefined);
    };
    const off = this.bus.on(id, () => { timer ??= setTimeout(send, 100); });
    const ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
    req.on('close', () => { off(); clearInterval(ping); if (timer) clearTimeout(timer); });
  }
}
