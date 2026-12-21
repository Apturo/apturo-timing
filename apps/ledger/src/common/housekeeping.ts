import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { Metrics } from './metrics.js';

const EVERY_MS = 60 * 60_000;
const DAY = 86_400_000;

/**
 * Hourly clean-up of things nobody needs any more, so personal data isn't
 * kept longer than the privacy page says: ended sessions, spent or expired
 * links, old pairing codes, rate-limit counts, and audit entries older than
 * AUDIT_KEEP_DAYS. Safe to run in every ledger process at once.
 */
@Injectable()
export class Housekeeping implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Housekeeping');
  private timer?: NodeJS.Timeout;

  constructor(@Inject(DB) private readonly db: Db, @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig, private readonly metrics: Metrics) {}

  onApplicationBootstrap(): void {
    // A minute after starting, then hourly.
    this.timer = setTimeout(() => {
      void this.run();
      this.timer = setInterval(() => void this.run(), EVERY_MS);
      this.timer.unref();
    }, 60_000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearTimeout(this.timer);
    clearInterval(this.timer);
  }

  /** Returns how many rows each step removed. */
  async run(now = new Date()): Promise<Record<string, number>> {
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const steps: [string, () => Promise<number>][] = [
      ['sessions', () => this.count(sql`delete from auth.sessions where expires_at < ${ago(DAY)} or revoked_at < ${ago(DAY)}`)],
      ['links', () => this.count(sql`delete from auth.links where expires_at < ${ago(30 * DAY)} or used_at < ${ago(30 * DAY)} or revoked_at < ${ago(30 * DAY)}`)],
      ['challenges', () => this.count(sql`delete from auth.challenges where expires_at < ${now}`)],
      ['pairings', () => this.count(sql`delete from ledger.pairings where claimed_at is null and expires_at < ${ago(DAY)}`)],
      ['rateLimits', () => this.count(sql`delete from ledger.rate_limits where reset_at < ${now}`)],
      ['audit', () => this.pruneAudit(ago(this.config.AUDIT_KEEP_DAYS * DAY))],
    ];
    const done: Record<string, number> = {};
    for (const [name, step] of steps) {
      try {
        done[name] = await step();
        if (done[name]) this.metrics.inc('ledger_housekeeping_removed_total', { kind: name }, done[name]);
      } catch (e) {
        this.log.error(`Clean-up of ${name} failed: ${(e as Error).message}`);
      }
    }
    return done;
  }

  private async count(q: ReturnType<typeof sql>): Promise<number> {
    return (await this.db.execute(q)).rowCount ?? 0;
  }

  /** The audit log is append-only; its trigger lets this one statement remove entries over 30 days old. */
  private pruneAudit(before: Date): Promise<number> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('auth.audit_prune', 'on', true)`);
      return (await tx.execute(sql`delete from auth.audit where at < ${before}`)).rowCount ?? 0;
    });
  }
}
