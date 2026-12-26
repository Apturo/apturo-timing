import { Inject, Injectable } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { isNotNull, sql } from 'drizzle-orm';
import { DB, type Db } from '../db/db.module.js';
import { events } from '../db/schema.js';

/** Sent by the run sheet on refreshes nobody asked for (a change arrived, so it fetches again). */
export const BACKGROUND_HEADER = 'x-apturo-background';

/**
 * Whether a request is a person doing something, as opposed to a screen keeping itself up to
 * date. Live streams, refreshes marked as background, /v1/info and health checks don't count,
 * so a run sheet left open on a laptop doesn't look like someone at work.
 */
export function countsAsPerson(method: string, path: string, background = false): boolean {
  if (background) return false;
  if (path.startsWith('/auth/') || path === '/mcp') return true;
  if (!path.startsWith('/v1/')) return false;
  if (path === '/v1/info' || path === '/v1/wake') return false;
  return !path.endsWith('/changes');
}

/** The same shape as the ledger's, so the same sleep rules and deploy checks read both. */
export interface ActivityView {
  /** Seconds since this process started. */
  upSeconds: number;
  /** Seconds since an impulse one of the app's events uses arrived, or null if none since it started. */
  sinceImpulseSeconds: number | null;
  /** Seconds since a person last did something, or null if no one has since it started. */
  sincePersonSeconds: number | null;
  /** Events with a live set. */
  liveSets: number;
}

/**
 * How busy the app is, for hosting that stops it when it's idle and starts it again on demand
 * (as Apturo does with its ledger). Kept in memory: a restarted app starts counting again.
 */
@Injectable()
export class Activity {
  readonly startedAt = Date.now();
  private lastImpulseAt: number | null = null;
  private lastPersonAt: number | null = null;

  constructor(@Inject(DB) private readonly db: Db) {}

  impulse(at = Date.now()): void { this.lastImpulseAt = at; }
  person(at = Date.now()): void { this.lastPersonAt = at; }

  async view(now = Date.now()): Promise<ActivityView> {
    const since = (t: number | null) => (t === null ? null : Math.max(0, Math.floor((now - t) / 1000)));
    const [row] = await this.db.select({ n: sql<number>`count(*)::int` }).from(events).where(isNotNull(events.liveSetId));
    return {
      upSeconds: since(this.startedAt)!,
      sinceImpulseSeconds: since(this.lastImpulseAt),
      sincePersonSeconds: since(this.lastPersonAt),
      liveSets: row?.n ?? 0,
    };
  }

  /** Express middleware: notes a person's activity once the request has been answered. */
  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      if (countsAsPerson(req.method, req.path, req.get(BACKGROUND_HEADER) === '1')) res.on('finish', () => this.person());
      next();
    };
  }
}
