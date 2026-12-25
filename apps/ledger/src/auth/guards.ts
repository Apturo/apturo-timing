import { type CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService, requestContext, sessionCookie, type User } from '@apturo-timing/auth';
import { and, eq, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import { RateLimiter, tooMany } from '../common/rate-limit.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { uploaderKeys } from '../db/schema.js';
import { type AppScope, OidcService } from '../oidc/oidc.service.js';
import { bearer, keyPrefix, sameHash, sameSecret, sha256 } from './keys.js';

export interface UploaderRequest extends Request {
  uploaderId: string;
}

/** Wrong keys or tokens from one address, per minute, before it gets 429s instead of 401s. */
const BAD_SECRETS_PER_MINUTE = 20;

/** Count a wrong key or token from this address; too many in a minute become 429. */
export async function badSecret(limiter: RateLimiter, config: LedgerConfig, req: Request, message: string): Promise<Error> {
  if (config.RATE_LIMITS === 'on') {
    const wait = await limiter.hit(`badsecret|ip:${req.ip}`, BAD_SECRETS_PER_MINUTE, 60_000);
    if (wait) return tooMany(wait, req.res);
  }
  return new UnauthorizedException(message);
}

/** Requires a live uploader key. Sets request.uploaderId to the key's uploader. */
@Injectable()
export class UploaderKeyGuard implements CanActivate {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly limiter: RateLimiter,
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<UploaderRequest>();
    const key = bearer(req.headers.authorization);
    const prefix = key && keyPrefix(key);
    if (!key || !prefix) throw new UnauthorizedException('A uploader key is required (Authorization: Bearer ldg_...)');
    const [row] = await this.db
      .select({ uploaderId: uploaderKeys.uploaderId, hash: uploaderKeys.hash })
      .from(uploaderKeys)
      .where(and(eq(uploaderKeys.prefix, prefix), isNull(uploaderKeys.revokedAt)));
    if (!row || !sameHash(row.hash, sha256(key))) throw await badSecret(this.limiter, this.config, req, 'Unknown or revoked uploader key');
    req.uploaderId = row.uploaderId;
    return true;
  }
}

/** A request after AccessGuard: who is asking, in network mode. */
export interface AuthedRequest extends Request {
  /** The signed-in person (network mode, session cookie). */
  user?: User;
  sessionId?: string;
  /** Came in with LEDGER_ADMIN_TOKEN (scripts), not a person's session. */
  viaToken?: boolean;
  /** A connected app is asking for this person (AppMay). */
  viaApp?: boolean;
}

const APP_MAY = Symbol('app-may');
/**
 * A route a connected app (the slalom app) may call for someone signed in to it, with the access
 * token it got when they signed in. It can do only what that person could do here themselves.
 * Every route without this refuses such tokens.
 */
export const AppMay = (scope: AppScope) => SetMetadata(APP_MAY, scope);

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Changes made with a session cookie must come from the console's own pages.
 * SameSite cookies already stop most cross-site posts; this closes the rest.
 */
export function checkOrigin(req: Request, auth: AuthService): void {
  if (!UNSAFE.has(req.method)) return;
  const origin = req.headers.origin;
  if (origin !== auth.origin) throw new ForbiddenException(`Requests must come from ${auth.origin}`);
}

/**
 * Who may use the ledger's own API and console. Local mode: anyone who can
 * reach it. Network mode: a signed-in person (session cookie), or a script with
 * LEDGER_ADMIN_TOKEN as a bearer token (or ?access_token= for event streams).
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    private readonly auth: AuthService,
    private readonly limiter: RateLimiter,
    private readonly oidc: OidcService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.config.LEDGER_MODE === 'local') return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    // ?access_token= only for event streams (EventSource can't send headers); elsewhere it would end up in logs.
    const q = req.method === 'GET' && req.path.endsWith('/stream') ? req.query['access_token'] : undefined;
    const token = bearer(req.headers.authorization) ?? (typeof q === 'string' ? q : null);
    if (token?.startsWith('ato_')) {
      // A connected app acting for someone. Wrong ones aren't counted against its address: everyone
      // using the app shares that, tokens run out as a matter of course, and they can't be guessed.
      const scope = this.reflector.get<AppScope | undefined>(APP_MAY, ctx.getHandler());
      if (!scope) throw new ForbiddenException('Apps can\'t do this for someone: open the ledger itself');
      const who = await this.oidc.personFor(token, scope);
      if (!who) throw new UnauthorizedException('This sign-in has ended. Sign in to the app again.');
      req.user = who.user;
      req.viaApp = true;
      const c = requestContext();
      if (c) c.actor = { id: who.user.id, name: who.user.displayName, via: who.app };
      return true;
    }
    if (token) {
      if (this.config.LEDGER_ADMIN_TOKEN && sameSecret(token, this.config.LEDGER_ADMIN_TOKEN)) {
        req.viaToken = true;
        const c = requestContext();
        if (c) c.actor = { id: null, name: 'admin token' };
        return true;
      }
      throw await badSecret(this.limiter, this.config, req, 'Unknown token');
    }
    const s = await this.auth.sessionUser(sessionCookie(req.headers.cookie));
    if (!s) throw new UnauthorizedException('Sign in first');
    checkOrigin(req, this.auth);
    req.user = s.user;
    req.sessionId = s.sessionId;
    const c = requestContext();
    if (c) c.actor = { id: s.user.id, name: s.user.displayName };
    return true;
  }
}

/** Operator-only things (people, the audit log, raw impulses): anyone in local mode; operators (or the admin token) in network mode. */
@Injectable()
export class SiteAdminGuard implements CanActivate {
  constructor(
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    private readonly access: AccessGuard,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (!(await this.access.canActivate(ctx))) return false;
    if (this.config.LEDGER_MODE === 'local') return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    if (req.viaToken || req.user?.role === 'admin') return true;
    throw new ForbiddenException('Only operators can do this');
  }
}
