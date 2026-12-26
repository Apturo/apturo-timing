import {
  applyDecorators, type CanActivate, type ExecutionContext, HttpException, HttpStatus, Inject, Injectable, SetMetadata, UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { lt, sql } from 'drizzle-orm';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { rateLimits } from '../db/schema.js';
import type { SlalomRequest } from './actor.js';

/**
 * Counts attempts per key in fixed windows, in `slalom.rate_limits`, so every process shares them
 * and a restart doesn't reset them.
 */
@Injectable()
export class RateLimiter {
  private sweptAt = Date.now();
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Count one attempt. Resolves to the seconds to wait if over the limit, else 0. */
  async hit(key: string, limit: number, windowMs: number, now = Date.now()): Promise<number> {
    if (now - this.sweptAt > 60_000) {
      this.sweptAt = now;
      void this.db.delete(rateLimits).where(lt(rateLimits.resetAt, new Date(now))).catch(() => { /* next time */ });
    }
    // One statement, so two processes counting the same key at once can't both miss a hit.
    const r = await this.db.execute<{ hits: number; reset_at: Date | string }>(sql`
      insert into ${rateLimits} (key, hits, reset_at) values (${key}, 1, now() + ${`${windowMs} milliseconds`}::interval)
      on conflict (key) do update set
        hits = case when ${rateLimits.resetAt} <= now() then 1 else ${rateLimits.hits} + 1 end,
        reset_at = case when ${rateLimits.resetAt} <= now() then excluded.reset_at else ${rateLimits.resetAt} end
      returning hits, reset_at`);
    const row = r.rows[0]!;
    return row.hits > limit ? Math.max(1, Math.ceil((new Date(row.reset_at).getTime() - now) / 1000)) : 0;
  }
}

interface Limit {
  name: string;
  limit: number;
  windowMs: number;
  /** ip: per client address. person: per signed-in person (falls back to the address). */
  per: 'ip' | 'person';
}
const LIMIT = Symbol('rate-limit');

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly limiter: RateLimiter, @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.config.RATE_LIMITS === 'off') return true;
    const req = ctx.switchToHttp().getRequest<SlalomRequest>();
    for (const l of this.reflector.get<Limit[]>(LIMIT, ctx.getHandler()) ?? []) {
      const who = l.per === 'person' && req.person ? `p:${req.person.id}` : `ip:${req.ip}`;
      const wait = await this.limiter.hit(`${l.name}|${who}`, l.limit, l.windowMs);
      if (wait) {
        ctx.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(wait));
        const text = wait > 90 ? `${Math.ceil(wait / 60)} minutes` : `${wait} seconds`;
        throw new HttpException({ statusCode: 429, message: `Too many tries. Try again in ${text}.` }, HttpStatus.TOO_MANY_REQUESTS);
      }
    }
    return true;
  }
}

/** Limit how often an endpoint can be called. Runs after the access guard, so `per: 'person'` knows who it is. */
export function RateLimit(...limits: Limit[]) {
  return applyDecorators(SetMetadata(LIMIT, limits), UseGuards(RateLimitGuard));
}

const MIN = 60_000;
export const LIMITS = {
  /** Public event pages and lists: a whole club may share one address at the course. */
  publicPages: { name: 'public', limit: 600, windowMs: 5 * MIN, per: 'ip' },
  /** Live results: hundreds of phones at the course on one address, each asking every few seconds. */
  publicResults: { name: 'results', limit: 15_000, windowMs: 5 * MIN, per: 'ip' },
  /** Entering and withdrawing. */
  entering: { name: 'enter', limit: 60, windowMs: 15 * MIN, per: 'ip' },
  /** Adding and changing your paddlers. */
  paddlers: { name: 'paddlers', limit: 60, windowMs: 60 * MIN, per: 'person' },
  /** Typing in a transfer code (a wrong code costs a try). */
  claim: { name: 'claim', limit: 10, windowMs: 15 * MIN, per: 'person' },
  /** Making keys for AI assistants. */
  assistantKeys: { name: 'aikeys', limit: 20, windowMs: 60 * MIN, per: 'person' },
  /** Going to sign in, and coming back: a whole course's judges may share one address. */
  signIn: { name: 'signin', limit: 240, windowMs: 5 * MIN, per: 'ip' },
  /** Judges' phones: a whole crowd on one address, each asking every few seconds. */
  judging: { name: 'judging', limit: 30_000, windowMs: 5 * MIN, per: 'ip' },
  /** Joining as a judge (looking the link up, then joining). */
  joinJudging: { name: 'judgejoin', limit: 1_000, windowMs: 15 * MIN, per: 'ip' },
  /** Laptops downloading a race (a wrong link costs a try). */
  download: { name: 'download', limit: 60, windowMs: 15 * MIN, per: 'ip' },
} as const satisfies Record<string, Limit>;
