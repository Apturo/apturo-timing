import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, NotFoundException, Get, HttpCode, type MessageEvent, Param, Patch, Post, Query, Req, Sse, UseGuards,
} from '@nestjs/common';
import { SeqString } from '@apturo-timing/ledger-client';
import {
  type ActionEntry, AddPersonRequest, CONSOLE_EVENTS, CreateEventRequest, type EventDetail, KeyedTimeRequest, PostActionRequest,
  type PostActionResponse, UpdateEventRequest, UpdatePersonRequest,
} from '@apturo-timing/race-sheet';
import { AuthService, sessionCookie } from '@apturo-timing/auth';
import { concatMap, EMPTY, filter, from, interval, map, merge, Observable } from 'rxjs';
import { z } from 'zod';
import { AccessGuard, type AuthedRequest } from '../auth/guards.js';
import { Limits } from '../common/limits.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { ImpulseHub } from '../impulses/impulse-hub.js';
import { ConsoleHub } from './console-hub.js';
import { type Actor, ConsoleService } from './console.service.js';
import { EventPeopleService, type Who } from './event-people.service.js';

/** How often an open event stream checks that its viewer is still signed in and on the event. */
const STREAM_CHECK_MS = 15_000;

const ImpulsesQuery = z.object({
  afterSeq: SeqString.optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(5000),
});
const StreamQuery = z.object({
  impulseAfter: SeqString.optional(),
  actionAfter: SeqString.optional(),
  access_token: z.string().optional(),
});
/**
 * Every change is recorded against a person. Signed in (network mode): their
 * name from the session; otherwise the name the console sends, which is required.
 */
const actorOf = (req: AuthedRequest, a?: string): Actor => {
  if (req.user) return { name: req.user.displayName, id: req.user.id };
  if (!a) throw new BadRequestException('Enter your name first: every change is recorded against a name.');
  return { name: a, id: null };
};
const userId = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new NotFoundException("That person isn't on this event");
  return r.data;
};

/**
 * The race sheet's API. Local mode: anyone. Network mode: each event's leads
 * and officials (and site admins); finishing, reopening and managing people
 * need a lead.
 */
/** Invitations to events that are waiting for you to accept (network mode). */
@Controller('v1/console/invitations')
@UseGuards(AccessGuard)
export class InvitationsController {
  constructor(private readonly people: EventPeopleService) {}

  private me(req: AuthedRequest) {
    this.people.networkOnly();
    if (!req.user) throw new NotFoundException('Invitations are for people who are signed in');
    return req.user;
  }

  @Get()
  list(@Req() req: AuthedRequest) {
    return this.people.invitations(this.me(req));
  }

  @Post(':id/accept')
  @HttpCode(200)
  accept(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.people.answer(this.me(req), id, true);
  }

  @Post(':id/decline')
  @HttpCode(200)
  decline(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.people.answer(this.me(req), id, false);
  }
}

@Controller('v1/console/events')
@UseGuards(AccessGuard)
export class ConsoleController {
  constructor(
    private readonly service: ConsoleService,
    private readonly impulseHub: ImpulseHub,
    private readonly hub: ConsoleHub,
    private readonly people: EventPeopleService,
    private readonly auth: AuthService,
    private readonly limits: Limits,
  ) {}

  /** Your part in the event as a member (not as a site admin looking in). */
  private async memberRole(id: string, who: Who) {
    return who.kind === 'user' ? (await this.people.memberships(who.user.id)).get(id) ?? null : null;
  }

  /** Events you're on. Operators see only theirs too unless they ask for all (`?all=1`). */
  @Get()
  list(@Req() req: AuthedRequest, @Query('all') all?: string) {
    return this.service.list(this.people.who(req), all === '1' || all === 'true');
  }

  /** Anyone can create an event, and leads it. Copying another event's setup needs access to that event. */
  @Post()
  async create(@Req() req: AuthedRequest, @Body(new ZodPipe(CreateEventRequest)) body: z.output<typeof CreateEventRequest>): Promise<EventDetail> {
    const who = this.people.who(req);
    const actor = actorOf(req, body.actor);
    if (body.copyFrom) await this.people.require(body.copyFrom, who, 'view');
    await this.limits.check('events', req.user);
    return this.service.create(body, actor, who);
  }

  /** Which uploaders are live on which events (names and leads only), so people can see a box is in use elsewhere. */
  @Get('live-uploaders')
  liveUploaders() {
    return this.service.liveUploaders();
  }

  @Get(':id')
  async get(@Req() req: AuthedRequest, @Param('id') id: string): Promise<EventDetail> {
    const who = this.people.who(req);
    await this.people.require(id, who, 'view');
    return this.service.get(id, await this.memberRole(id, who));
  }

  /** Rename an event, or change its date or time zone. */
  @Patch(':id')
  async update(@Req() req: AuthedRequest, @Param('id') id: string, @Body(new ZodPipe(UpdateEventRequest)) body: z.output<typeof UpdateEventRequest>) {
    const who = this.people.who(req);
    await this.people.require(id, who, 'lead');
    const changed = await this.service.update(id, body);
    if (Object.keys(changed).length) await this.auth.audit.record({ kind: 'event.updated', subject: id, detail: { eventId: id, ...changed } });
    return (await this.service.get(id, await this.memberRole(id, who))).event;
  }

  @Post(':id/actions')
  @HttpCode(200)
  async act(@Req() req: AuthedRequest, @Param('id') id: string, @Body(new ZodPipe(PostActionRequest)) body: z.output<typeof PostActionRequest>): Promise<PostActionResponse> {
    await this.people.require(id, this.people.who(req), body.action.type === 'status' ? 'lead' : 'run');
    const who = this.people.who(req);
    return this.service.act(id, actorOf(req, body.actor), body.action, who, body.seenSeq);
  }

  /**
   * Archive an event now (operators only, network mode): save each boat's
   * start, finish and elapsed time and make it read-only for good. Events are
   * archived automatically three months after their last activity; this is
   * for trying it out, and for tidying up.
   */
  @Post(':id/archive')
  @HttpCode(200)
  async archive(@Req() req: AuthedRequest, @Param('id') id: string): Promise<EventDetail> {
    this.people.networkOnly();
    const who = this.people.who(req);
    if (who.kind !== 'user' || who.user.role !== 'admin') throw new ForbiddenException('Only operators can archive an event.');
    await this.people.require(id, who, 'view');
    const rows = await this.service.archiveEvent(id);
    if (rows === null) throw new ConflictException('This event is already archived.');
    await this.auth.audit.record({ kind: 'event.archived', subject: id, detail: { eventId: id, rows } });
    return this.service.get(id, await this.memberRole(id, who));
  }

  @Post(':id/keyed')
  async keyIn(@Req() req: AuthedRequest, @Param('id') id: string, @Body(new ZodPipe(KeyedTimeRequest)) body: z.output<typeof KeyedTimeRequest>) {
    await this.people.require(id, this.people.who(req), 'run');
    return this.service.keyIn(id, actorOf(req, body.actor), body);
  }

  // ----- people on the event -----

  @Get(':id/people')
  async listPeople(@Req() req: AuthedRequest, @Param('id') id: string) {
    this.people.networkOnly();
    const role = await this.people.require(id, this.people.who(req), 'view');
    return this.people.people(id, role, this.people.who(req));
  }

  @Post(':id/people')
  @HttpCode(200)
  async addPerson(@Req() req: AuthedRequest, @Param('id') id: string, @Body(new ZodPipe(AddPersonRequest)) body: z.output<typeof AddPersonRequest>) {
    this.people.networkOnly();
    const who = this.people.who(req);
    await this.people.require(id, who, 'lead');
    await this.limits.check('invites', req.user);
    return this.people.add(id, body, who);
  }

  @Patch(':id/people/:userId')
  async setRole(@Req() req: AuthedRequest, @Param('id') id: string, @Param('userId') uid: string, @Body(new ZodPipe(UpdatePersonRequest)) body: z.output<typeof UpdatePersonRequest>) {
    this.people.networkOnly();
    await this.people.require(id, this.people.who(req), 'lead');
    return this.people.setRole(id, userId(uid), body.role);
  }

  @Delete(':id/people/:userId')
  async removePerson(@Req() req: AuthedRequest, @Param('id') id: string, @Param('userId') uid: string) {
    this.people.networkOnly();
    await this.people.require(id, this.people.who(req), 'lead');
    await this.people.remove(id, userId(uid));
    return { ok: true };
  }

  @Delete(':id/invites/:inviteId')
  async cancelInvite(@Req() req: AuthedRequest, @Param('id') id: string, @Param('inviteId') inviteId: string) {
    this.people.networkOnly();
    await this.people.require(id, this.people.who(req), 'lead');
    await this.people.cancelInvite(id, inviteId);
    return { ok: true };
  }

  @Get(':id/impulses')
  async impulses(@Req() req: AuthedRequest, @Param('id') id: string, @Query(new ZodPipe(ImpulsesQuery)) q: z.output<typeof ImpulsesQuery>) {
    await this.people.require(id, this.people.who(req), 'view');
    const list = await this.service.impulses(id, BigInt(q.afterSeq ?? 0), q.limit);
    return { impulses: list, nextAfterSeq: list.at(-1)?.seq ?? null };
  }

  /**
   * One stream per screen: the event's impulses after impulseAfter and its
   * actions after actionAfter, then both live. Impulse event ids are not set,
   * so a reconnecting client passes both cursors itself.
   */
  @Sse(':id/stream')
  async stream(@Req() req: AuthedRequest, @Param('id') id: string, @Query(new ZodPipe(StreamQuery)) q: z.output<typeof StreamQuery>): Promise<Observable<MessageEvent>> {
    const who = this.people.who(req);
    await this.people.require(id, who, 'view');
    // A signed-in person's stream ends when they sign out, are removed, or are taken off the event.
    const cookie = sessionCookie(req.headers.cookie);
    const stillAllowed = async () => {
      if (who.kind !== 'user') return true;
      const s = await this.auth.sessionUser(cookie);
      return !!s && (await this.people.role(id, { kind: 'user', user: s.user })) !== null;
    };
    let event = await this.service.eventRow(id);
    let manual = await this.service.manualUploaderId();
    let lastImpulse = BigInt(q.impulseAfter ?? 0);
    let lastAction = BigInt(q.actionAfter ?? 0);

    // The race sheet's own uploader is made with the first keyed-in time; look it up again until it exists.
    const refreshManual = async () => { if (!manual) manual = await this.service.manualUploaderId(); };
    const impulses$ = new Observable<MessageEvent>((sub) => {
      let caughtUp = false;
      const held: Parameters<typeof this.service.wants>[1][] = [];
      const send = (imp: (typeof held)[number]) => {
        const s = BigInt(imp.seq);
        if (s <= lastImpulse) return;
        lastImpulse = s;
        if (imp.flags.includes('keyed') && !manual) {
          void refreshManual().then(() => { if (this.service.wants(event, imp, manual)) sub.next({ type: CONSOLE_EVENTS.impulse, data: imp }); });
          return;
        }
        if (this.service.wants(event, imp, manual)) sub.next({ type: CONSOLE_EVENTS.impulse, data: imp });
      };
      const live = this.impulseHub.impulses$.subscribe({ next: (i) => (caughtUp ? send(i) : held.push(i)), complete: () => sub.complete() });
      (async () => {
        for (;;) {
          const page = await this.service.impulses(id, lastImpulse, 1000);
          page.forEach(send);
          if (page.length < 1000) break;
        }
        caughtUp = true;
        held.splice(0).forEach(send);
      })().catch((e) => sub.error(e));
      return () => live.unsubscribe();
    });

    const fetchActions = async (): Promise<ActionEntry[]> => {
      // Taken off the event (or the site) since the stream opened: stop.
      if (!(await stillAllowed())) throw new Error('No longer on this event');
      const list = await this.service.actionsAfter(id, lastAction);
      if (list.length) {
        lastAction = BigInt(list.at(-1)!.seq);
        event = await this.service.eventRow(id); // uploaders may have changed
      }
      return list;
    };
    const actions$ = merge(from([id]), this.hub.changed$).pipe(
      concatMap((changed) => (changed === id ? from(fetchActions()) : from([[] as ActionEntry[]]))),
      concatMap((list) => from(list)),
      map((entry): MessageEvent => ({ type: CONSOLE_EVENTS.action, data: entry })),
    );
    const pings$ = interval(25_000).pipe(map((): MessageEvent => ({ type: CONSOLE_EVENTS.ping, data: '' })));
    const checks$ = who.kind === 'user'
      ? interval(STREAM_CHECK_MS).pipe(
        concatMap(async () => { if (!(await stillAllowed())) throw new Error('No longer allowed'); return null; }),
        filter((): boolean => false),
        map((): MessageEvent => ({ data: '' })),
      )
      : EMPTY;
    return merge(actions$, impulses$, pings$, checks$);
  }
}
