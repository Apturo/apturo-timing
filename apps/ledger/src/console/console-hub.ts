import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import pg from 'pg';
import { Subject } from 'rxjs';
import { PG_POOL } from '../db/db.module.js';

const CHANNEL = 'console_action';

/** Emits an event id whenever an action is added to that event (Postgres NOTIFY console_action). */
@Injectable()
export class ConsoleHub implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ConsoleHub.name);
  readonly changed$ = new Subject<string>();
  private client: pg.PoolClient | null = null;
  private stopped = false;

  /** Whether the LISTEN connection is up, for monitoring. */
  get connected(): boolean { return this.client !== null; }

  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onModuleInit(): Promise<void> {
    await this.listen();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    this.changed$.complete();
    const c = this.client;
    this.client = null;
    c?.release(true);
  }

  private async listen(): Promise<void> {
    if (this.stopped) return;
    try {
      const c = await this.pool.connect();
      this.client = c;
      c.on('notification', (n) => { if (n.channel === CHANNEL && n.payload) this.changed$.next(n.payload); });
      c.on('error', (e) => this.reconnect(e));
      await c.query(`LISTEN ${CHANNEL}`);
    } catch (e) {
      this.reconnect(e);
    }
  }

  private reconnect(e: unknown): void {
    if (this.stopped) return;
    this.log.warn(`Lost the console notification connection (${String(e)}); retrying`);
    this.client?.release(true);
    this.client = null;
    setTimeout(() => void this.listen(), 1000);
  }
}
