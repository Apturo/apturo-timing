import {
  applyDecorators, type CanActivate, type ExecutionContext, HttpException, HttpStatus, Inject, Injectable, SetMetadata, UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { lt, sql } from 'drizzle-orm';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { rateLimits } from '../db/schema.js';
import { Metrics } from './metrics.js';

/**
 * Counts attempts per key in fixed windows. With RATE_LIMIT_STORE=postgres
 * (the default) the counts live in `ledger.rate_limits`, so every ledger
 * process behind a load balancer shares them and a restart doesn't reset
 * them. `memory` keeps them in this process only (one process, or tests).
 */
@Injectable()
export class RateLimiter {
  private readonly hits = new Map<string, { n: number; resetAt: number }>();
  private sweptAt = Date.now();

  constructor(@Inject(DB) private readonly db: Db, @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig) {}

  /** Count one attempt. Resolves to the seconds to wait if over the limit, else 0. */
  async hit(key: string, limit: number, windowMs: number, now = Date.now(), by = 1): Promise<number> {
    if (this.config.RATE_LIMIT_STORE === 'memory') return this.hitMemory(key, limit, windowMs, now, by);
    if (now - this.sweptAt > 60_000) {
      this.sweptAt = now;
      void this.db.delete(rateLimits).where(lt(rateLimits.resetAt, new Date(now))).catch(() => { /* next time */ });
    }
    // One statement, so two processes counting the same key at once can't both miss a hit.
    const r = await this.db.execute<{ hits: number; reset_at: Date | string }>(sql`
      insert into ${rateLimits} (key, hits, reset_at) values (${key}, ${by}, now() + ${`${windowMs} milliseconds`}::interval)
      on conflict (key) do update set
        hits = case when ${rateLimits.resetAt} <= now() then excluded.hits else ${rateLimits.hits} + excluded.hits end,
        reset_at = case when ${rateLimits.resetAt} <= now() then excluded.reset_at else ${rateLimits.resetAt} end
      returning hits, reset_at`);
    const row = r.rows[0]!;
    return row.hits > limit ? Math.max(1, Math.ceil((new Date(row.reset_at).getTime() - now) / 1000)) : 0;
  }

  private hitMemory(key: string, limit: number, windowMs: number, now: number, by: number): number {
    if (now - this.sweptAt > 60_000) {
      this.sweptAt = now;
      for (const [k, h] of this.hits) if (h.resetAt <= now) this.hits.delete(k);
    }
    let h = this.hits.get(key);
    if (!h || h.resetAt <= now) {
      h = { n: 0, resetAt: now + windowMs };
      this.hits.set(key, h);
    }
    h.n += by;
    return h.n > limit ? Math.ceil((h.resetAt - now) / 1000) : 0;
  }
}

export function tooMany(retryAfter: number, res?: Response): HttpException {
  res?.setHeader('Retry-After', String(retryAfter));
  const wait = retryAfter > 90 ? `${Math.ceil(retryAfter / 60)} minutes` : `${retryAfter} seconds`;
  return new HttpException({ statusCode: 429, message: `Too many attempts. Try again in ${wait}.` }, HttpStatus.TOO_MANY_REQUESTS);
}

interface Limit {
  name: string;
  limit: number;
  windowMs: number;
  /** ip: per client address. user: per signed-in person (falls back to the address). */
  per: 'ip' | 'user';
}
const LIMIT = Symbol('rate-limit');

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: RateLimiter,
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    private readonly metrics: Metrics,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.config.RATE_LIMITS === 'off') return true;
    const limits = this.reflector.get<Limit[]>(LIMIT, ctx.getHandler()) ?? [];
    const req = ctx.switchToHttp().getRequest<Request & { user?: { id: string } }>();
    for (const l of limits) {
      const who = l.per === 'user' && req.user ? `u:${req.user.id}` : `ip:${req.ip}`;
      const wait = await this.limiter.hit(`${l.name}|${who}`, l.limit, l.windowMs);
      if (wait) this.metrics.inc('ledger_rate_limited_total', { limit: l.name });
      if (wait) throw tooMany(wait, ctx.switchToHttp().getResponse<Response>());
    }
    return true;
  }
}

/**
 * Limit how often an endpoint can be called. Put it after any guard that signs
 * the person in, so `per: 'user'` can see who they are.
 */
export function RateLimit(...limits: Limit[]) {
  return applyDecorators(SetMetadata(LIMIT, limits), UseGuards(RateLimitGuard));
}

const MIN = 60_000;
/** The limits used on the sign-in, link, recovery and invite endpoints. */
export const LIMITS = {
  signIn: { name: 'signin', limit: 30, windowMs: 5 * MIN, per: 'ip' },
  links: { name: 'links', limit: 30, windowMs: 5 * MIN, per: 'ip' },
  recovery: { name: 'recovery', limit: 5, windowMs: 15 * MIN, per: 'ip' },
  signup: { name: 'signup', limit: 5, windowMs: 15 * MIN, per: 'ip' },
  invites: { name: 'invites', limit: 50, windowMs: 60 * MIN, per: 'user' },
  /** Uploaders asking for a key: a club may start several boxes behind one address. */
  pairing: { name: 'pairing', limit: 20, windowMs: 15 * MIN, per: 'ip' },
  /** Uploaders asking every few seconds whether their code has been typed in. */
  pairingPoll: { name: 'pairingpoll', limit: 120, windowMs: 5 * MIN, per: 'ip' },
  /** People typing pairing codes in (a wrong code costs a try). */
  pairingClaim: { name: 'pairingclaim', limit: 10, windowMs: 5 * MIN, per: 'user' },
  /** People sent to sign in by a connected app: a whole course's judges may share one address. */
  appSignIn: { name: 'appsignin', limit: 120, windowMs: 5 * MIN, per: 'ip' },
  /** A connected app's server swapping codes: every sign-in to that app comes from its one address. */
  appToken: { name: 'apptoken', limit: 600, windowMs: 5 * MIN, per: 'ip' },
  /** The same server giving tokens up as people sign out, counted apart so sign-ins can't use it up. */
  appRevoke: { name: 'apprevoke', limit: 600, windowMs: 5 * MIN, per: 'ip' },
} as const satisfies Record<string, Limit>;
