import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Impulse } from '@apturo-timing/ledger-client';
import { asc, gt, max } from 'drizzle-orm';
import pg from 'pg';
import { Subject } from 'rxjs';
import { DB, type Db, PG_POOL } from '../db/db.module.js';
import { impulses } from '../db/schema.js';
import { toImpulse } from './impulses.service.js';

export const NOTIFY_CHANNEL = 'ledger_impulse';
const RECONNECT_MS = 1000;
const PAGE = 500;

/**
 * Turns Postgres NOTIFY ledger_impulse into a stream of new impulses, in
 * sequence order, for every connected subscriber. A notification only says
 * "something new"; the hub reads everything after the last seq it delivered,
 * so missed or merged notifications (or a dropped connection) lose nothing.
 */
@Injectable()
export class ImpulseHub implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ImpulseHub.name);
  readonly impulses$ = new Subject<Impulse>();
  private client: pg.PoolClient | null = null;
  private lastSeq = 0n;
  private pumping = false;
  private again = false;
  private stopped = false;

  /** Whether the LISTEN connection is up, for monitoring. */
  get connected(): boolean { return this.client !== null; }

  constructor(@Inject(DB) private readonly db: Db, @Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onModuleInit(): Promise<void> {
    const [row] = await this.db.select({ m: max(impulses.seq) }).from(impulses);
    this.lastSeq = row?.m ?? 0n;
    await this.listen();
  }

  /** Runs before the pool is closed, so the LISTEN connection is back in the pool first. */
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    this.impulses$.complete();
    const c = this.client;
    this.client = null;
    c?.release(true);
  }

  private async listen(): Promise<void> {
    if (this.stopped) return;
    try {
      const c = await this.pool.connect();
      this.client = c;
      c.on('notification', (n) => { if (n.channel === NOTIFY_CHANNEL) void this.pump(); });
      c.on('error', (e) => this.reconnect(e));
      await c.query(`LISTEN ${NOTIFY_CHANNEL}`);
      void this.pump(); // catch up on anything that arrived while not listening
    } catch (e) {
      this.reconnect(e);
    }
  }

  private reconnect(e: unknown): void {
    if (this.stopped) return;
    this.log.warn(`Lost the notification connection (${String(e)}); retrying`);
    this.client?.release(true);
    this.client = null;
    setTimeout(() => void this.listen(), RECONNECT_MS);
  }

  private async pump(): Promise<void> {
    if (this.pumping) { this.again = true; return; }
    this.pumping = true;
    try {
      do {
        this.again = false;
        for (;;) {
          const rows = await this.db
            .select().from(impulses).where(gt(impulses.seq, this.lastSeq)).orderBy(asc(impulses.seq)).limit(PAGE);
          for (const r of rows) {
            this.lastSeq = r.seq;
            this.impulses$.next(toImpulse(r));
          }
          if (rows.length < PAGE) break;
        }
      } while (this.again && !this.stopped);
    } catch (e) {
      if (!this.stopped) this.log.error(`Reading new impulses failed: ${String(e)}`);
    } finally {
      this.pumping = false;
    }
  }
}
