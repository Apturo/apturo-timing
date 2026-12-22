import { Metrics } from '../common/metrics.js';
import { RateLimiter, tooMany } from '../common/rate-limit.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import {
  BadRequestException, Inject, Body, Controller, ForbiddenException, Get, Headers, HttpCode, type MessageEvent, Post, Query, Req, Sse, UseGuards,
} from '@nestjs/common';
import {
  type Impulse, ListImpulsesQuery, type ListImpulsesResponse, PostImpulsesRequest, SeqString, STREAM_EVENTS,
} from '@apturo-timing/ledger-client';
import { interval, map, merge, Observable } from 'rxjs';
import { z } from 'zod';
import { UploaderKeyGuard, type UploaderRequest } from '../auth/guards.js';
import { mayRead, ReadGuard, type ReadRequest, readLimit } from '../read/read.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { ImpulseHub } from './impulse-hub.js';
import { ImpulsesService } from './impulses.service.js';

const StreamQuery = z.object({
  afterSeq: SeqString.optional(),
  uploaderId: z.uuid().optional(),
  access_token: z.string().optional(),
});
const PING_MS = 25_000;

const toEvent = (imp: Impulse): MessageEvent => ({ id: imp.seq, type: STREAM_EVENTS.impulse, data: imp });

/** Impulses one uploader can post in an hour, when rate limits are on. */
export const INGEST_PER_HOUR = 20_000;

@Controller('v1/impulses')
export class ImpulsesController {
  constructor(
    private readonly service: ImpulsesService,
    private readonly hub: ImpulseHub,
    private readonly limiter: RateLimiter,
    private readonly metrics: Metrics,
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
  ) {}

  /** Uploaders post impulses here with their uploader key. Safe to retry. */
  @Post()
  @HttpCode(200)
  @UseGuards(UploaderKeyGuard)
  async post(@Req() req: UploaderRequest, @Body(new ZodPipe(PostImpulsesRequest)) body: z.output<typeof PostImpulsesRequest>) {
    // Keyed-in times are only made by the race sheet itself; a Timy can't pass one off as one.
    if (body.impulses.some((i) => i.flags?.includes('keyed') || (i.meta as { raceSheet?: unknown } | undefined)?.raceSheet !== undefined)) {
      throw new BadRequestException('Uploaders can\'t post keyed-in times (flag "keyed" or meta.raceSheet)');
    }
    // A busy race day is a few thousand impulses. This stops one uploader flooding the shared ledger;
    // the uploader keeps them queued and tries again.
    if (this.config.RATE_LIMITS === 'on') {
      const wait = await this.limiter.hit(`ingest|uploader:${req.uploaderId}`, INGEST_PER_HOUR, 3600_000, Date.now(), body.impulses.length);
      if (wait) {
        this.metrics.inc('ledger_rate_limited_total', { limit: 'ingest' });
        throw tooMany(wait, req.res);
      }
    }
    return this.service.post(req.uploaderId, body.impulses);
  }

  @Get()
  @UseGuards(ReadGuard)
  async list(@Req() req: ReadRequest, @Query(new ZodPipe(ListImpulsesQuery)) q: z.output<typeof ListImpulsesQuery>): Promise<ListImpulsesResponse> {
    if (q.uploaderId && !mayRead(req, q.uploaderId)) throw new ForbiddenException('This key can\'t read that uploader');
    const list = await this.service.list({ ...q, uploaderIds: readLimit(req) });
    return { impulses: list, nextAfterSeq: list.at(-1)?.seq ?? null };
  }

  /**
   * Server-sent events. Sends every impulse after `afterSeq` (or the
   * Last-Event-ID header when a browser reconnects), then new ones live.
   * Event ids are sequence numbers.
   */
  @Sse('stream')
  @UseGuards(ReadGuard)
  stream(
    @Req() req: ReadRequest,
    @Query(new ZodPipe(StreamQuery)) q: z.output<typeof StreamQuery>,
    @Headers('last-event-id') lastEventId?: string,
  ): Observable<MessageEvent> {
    const start = q.afterSeq ?? (lastEventId && /^\d{1,19}$/.test(lastEventId) ? lastEventId : undefined);
    if (q.uploaderId && !mayRead(req, q.uploaderId)) throw new ForbiddenException('This key can\'t read that uploader');
    const limit = readLimit(req);
    const wanted = (imp: Impulse) => (!q.uploaderId || imp.uploaderId === q.uploaderId) && mayRead(req, imp.uploaderId);

    const impulses$ = new Observable<Impulse>((sub) => {
      let last = start === undefined ? null : BigInt(start);
      let caughtUp = false;
      const held: Impulse[] = [];
      const send = (imp: Impulse) => {
        const s = BigInt(imp.seq);
        if (last !== null && s <= last) return;
        last = s;
        if (wanted(imp)) sub.next(imp);
      };
      // Listen first, then read the backlog, so nothing falls between the two.
      const live = this.hub.impulses$.subscribe({
        next: (imp) => (caughtUp ? send(imp) : held.push(imp)),
        complete: () => sub.complete(),
      });
      (async () => {
        if (start !== undefined) {
          let after = start;
          for (;;) {
            const page = await this.service.list({ afterSeq: after, uploaderId: q.uploaderId, uploaderIds: limit, limit: 1000 });
            page.forEach(send);
            if (page.length < 1000) break;
            after = page.at(-1)!.seq;
          }
        }
        caughtUp = true;
        held.splice(0).forEach(send);
      })().catch((e) => sub.error(e));
      return () => live.unsubscribe();
    });

    const pings$ = interval(PING_MS).pipe(map((): MessageEvent => ({ type: STREAM_EVENTS.ping, data: '' })));
    return merge(impulses$.pipe(map(toEvent)), pings$);
  }
}
