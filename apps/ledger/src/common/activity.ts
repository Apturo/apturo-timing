import { Inject, Injectable } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { isNotNull, sql } from 'drizzle-orm';
import { DB, type Db } from '../db/db.module.js';
import { events } from '../db/console-schema.js';

/**
 * Whether a request is a person doing something (in the console, or through an
 * assistant), as opposed to a machine keeping in touch. Live streams, the console's
 * own polling, uploaders checking in and health checks don't count, so an open tab
 * or a desktop app left running doesn't look like someone at work.
 */
export function countsAsPerson(method: string, path: string, background = false): boolean {
  // The console marks refreshes nobody asked for (keeping statuses fresh on screen).
  if (background) return false;
  if (path === '/mcp' || path.startsWith('/mcp/')) return true;
  if (path.startsWith('/v1/console/')) return !path.endsWith('/stream');
  if (path.startsWith('/v1/auth/')) return true;
  // People manage uploaders here; the console's ready check polls it with GETs.
  if (path === '/v1/uploaders' || path.startsWith('/v1/uploaders/')) return method !== 'GET';
  return false;
}

/** Sent by the console on refreshes nobody asked for. */
export const BACKGROUND_HEADER = 'x-apturo-background';

export interface ActivityView {
  /** Seconds since this ledger process started. */
  upSeconds: number;
  /** Seconds since an impulse was last stored, or null if none since it started. */
  sinceImpulseSeconds: number | null;
  /** Seconds since a person last did something, or null if no one has since it started. */
  sincePersonSeconds: number | null;
  /** Events with a live set. */
  liveSets: number;
}

/**
 * How busy this ledger is, for hosting that stops a ledger when it's idle and
 * starts it again on demand. Kept in memory: a restarted ledger starts counting again.
 */
@Injectable()
export class Activity {
  readonly startedAt = Date.now();
  private lastImpulseAt: number | null = null;
  private lastPersonAt: number | null = null;

  constructor(@Inject(DB) private readonly db: Db) {}

  impulse(at = Date.now()): void {
    this.lastImpulseAt = at;
  }

  person(at = Date.now()): void {
    this.lastPersonAt = at;
  }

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

  /** Express middleware: notes a person's activity once the request has succeeded or been refused. */
  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      if (countsAsPerson(req.method, req.path, req.get(BACKGROUND_HEADER) === '1')) res.on('finish', () => this.person());
      next();
    };
  }
}
