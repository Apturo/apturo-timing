import {
  applyDecorators, type CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable, NotFoundException, SetMetadata, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { and, eq } from 'drizzle-orm';
import { type SlalomRequest, setRequestActor, typedName } from '../common/actor.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { classes, eventPeople, runs, sets, timingPoints } from '../db/schema.js';
import { SessionsService } from './sessions.service.js';

const PUBLIC = Symbol('public');
const SCOPE = Symbol('scope');
const LEAD = Symbol('lead');

/** Open to everyone in both modes (health, info, signing in). */
export const Public = () => SetMetadata(PUBLIC, true);

type Kind = 'event' | 'set' | 'point' | 'class' | 'run';
interface Scope { kind: Kind; from: string; optional?: boolean }

/**
 * Which event a route is about, found from one of its ids: `params.id`, `body.runId`,
 * `body.from.runId`… In network mode only people on that event (and operators) get in.
 */
export const EventOf = (kind: Kind, from: string, optional = false) => SetMetadata(SCOPE, { kind, from, optional } satisfies Scope);

/** Only the event's leads (and operators): its people and other things that are theirs to decide. */
export const LeadOnly = (kind: Kind, from: string) => applyDecorators(EventOf(kind, from), SetMetadata(LEAD, true));

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function pick(req: SlalomRequest, path: string): unknown {
  let v: unknown = { params: req.params, body: req.body, query: req.query };
  for (const k of path.split('.')) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
  return v;
}

/**
 * Who may use the API. Local mode: anyone who can reach the app, and changes need a typed name.
 * Network mode: people signed in with Apturo, only on events they're on, and changes only from
 * this app's own pages (the Origin header), on top of SameSite cookies.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig,
    @Inject(DB) private readonly db: Db,
    private readonly sessions: SessionsService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<SlalomRequest>();
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const scope = this.reflector.get<Scope | undefined>(SCOPE, ctx.getHandler());

    if (this.config.SLALOM_MODE === 'local') {
      const name = typedName(req);
      if (name) {
        req.actor = { id: name, name };
        setRequestActor(req.actor);
      }
      // Still find the event, so a wrong id is a 404 like in network mode.
      if (scope) req.eventId = (await this.eventOf(req, scope)) ?? undefined;
      return true;
    }

    const s = await this.sessions.fromRequest(req);
    if (!s) throw new UnauthorizedException('Sign in first');
    if (UNSAFE.has(req.method) && req.headers.origin !== new URL(this.config.SLALOM_PUBLIC_URL!).origin) {
      throw new ForbiddenException('Changes must come from this app\'s own pages');
    }
    req.person = s.person;
    req.sessionId = s.sessionId;
    req.actor = { id: s.person.id, name: s.person.name };
    setRequestActor(req.actor);
    if (!scope) return true;
    const eventId = await this.eventOf(req, scope);
    req.eventId = eventId ?? undefined;
    if (!eventId || s.person.operator) return true;
    const [m] = await this.db.select({ role: eventPeople.role }).from(eventPeople)
      .where(and(eq(eventPeople.eventId, eventId), eq(eventPeople.personId, s.person.id)));
    // Not on it: as if it didn't exist, so event ids don't leak.
    if (!m) throw new NotFoundException('No such event, or you\'re not on it. Ask its lead for the officials\' link.');
    if (this.reflector.get<boolean>(LEAD, ctx.getHandler()) && m.role !== 'lead') throw new ForbiddenException('Only the event\'s leads can do this');
    return true;
  }

  /** The event a route is about, or null when an optional id wasn't sent. */
  private async eventOf(req: SlalomRequest, scope: Scope): Promise<string | null> {
    const id = pick(req, scope.from);
    if (id === undefined || id === null) {
      if (scope.optional) return null;
      throw new NotFoundException('Not found');
    }
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new NotFoundException('Not found');
    if (scope.kind === 'event') return id;
    const table = { set: sets, point: timingPoints, class: classes, run: runs }[scope.kind];
    const [row] = await this.db.select({ eventId: table.eventId }).from(table).where(eq(table.id, id));
    if (!row) throw new NotFoundException(`No such ${scope.kind === 'point' ? 'timing point' : scope.kind}`);
    return row.eventId;
  }
}
