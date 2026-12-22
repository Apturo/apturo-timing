import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNotNull, isNull, max, or, sql } from 'drizzle-orm';
import type pg from 'pg';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { ConsoleService } from '../console/console.service.js';
import { archiveDueAt } from '../console/retention.js';
import { DB, type Db, PG_POOL } from '../db/db.module.js';
import { eventActions, events, impulses, purgeRuns } from '../db/schema.js';
import { Metrics } from './metrics.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A set live and used this recently means a race is on (the same rule as the deploy check and the sleeper). */
const RACE_IDLE_MS = 2 * HOUR;
/** After skipping this long because races were on, run anyway (gently): purging is safe mid-race. */
const FORCE_AFTER_MS = 7 * DAY;
/** Any one ledger process holds this while purging, so two never run at once. */
const LOCK_KEY = 0x61707475; // "aptu"

export interface PurgeOptions {
  /** Count what would happen; change nothing. */
  dryRun?: boolean;
  now?: Date;
  /** Run even if a race is on. */
  force?: boolean;
}

export interface PurgeResult {
  outcome: 'done' | 'skipped' | 'failed' | 'busy';
  eventsArchived: number;
  impulsesDeleted: number;
  note: string | null;
}

/**
 * Keeps the ledger to IMPULSE_KEEP_DAYS (docs/retention-plan.md). First archives
 * events with no activity for that long (their race sheets' start, finish and
 * elapsed times are saved), then removes impulses that old which no open event
 * can use, oldest first in small batches. A race is never half removed: while
 * an event is open, every impulse it could use is kept, whatever its age.
 */
@Injectable()
export class Purge {
  private readonly log = new Logger('Purge');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    private readonly console: ConsoleService,
    private readonly metrics: Metrics,
  ) {}

  /** Whether a run is due: none has finished in the last day, and none was tried in the last hour. */
  async due(now = new Date()): Promise<boolean> {
    const [r] = await this.db.select({
      done: sql<Date | null>`max(${purgeRuns.startedAt}) filter (where ${purgeRuns.outcome} = 'done' and not ${purgeRuns.dryRun})`,
      tried: max(purgeRuns.startedAt),
    }).from(purgeRuns);
    const at = (v: Date | string | null | undefined) => (v ? new Date(v).getTime() : 0);
    return now.getTime() - at(r?.done) >= DAY && now.getTime() - at(r?.tried) >= HOUR;
  }

  async run(opts: PurgeOptions = {}): Promise<PurgeResult> {
    const now = opts.now ?? new Date();
    const dryRun = !!opts.dryRun;
    const cutoff = new Date(now.getTime() - this.config.IMPULSE_KEEP_DAYS * DAY);
    const lock = await this.pool.connect();
    try {
      const got = (await lock.query<{ ok: boolean }>('select pg_try_advisory_lock($1) as ok', [LOCK_KEY])).rows[0]?.ok;
      if (!got) return { outcome: 'busy', eventsArchived: 0, impulsesDeleted: 0, note: 'Another purge is running' };
      try {
        return await this.locked(now, cutoff, dryRun, !!opts.force);
      } finally {
        await lock.query('select pg_advisory_unlock($1)', [LOCK_KEY]);
      }
    } finally {
      lock.release();
    }
  }

  private async locked(now: Date, cutoff: Date, dryRun: boolean, force: boolean): Promise<PurgeResult> {
    const [run] = await this.db.insert(purgeRuns).values({ startedAt: now, outcome: 'running', dryRun, cutoff }).returning({ id: purgeRuns.id });
    const finish = async (r: PurgeResult) => {
      await this.db.update(purgeRuns).set({
        finishedAt: new Date(), outcome: r.outcome, eventsArchived: r.eventsArchived, impulsesDeleted: r.impulsesDeleted, note: r.note,
      }).where(eq(purgeRuns.id, run!.id));
      if (!dryRun && r.eventsArchived) this.metrics.inc('ledger_purge_events_archived_total', {}, r.eventsArchived);
      if (!dryRun && r.impulsesDeleted) this.metrics.inc('ledger_purge_impulses_deleted_total', {}, r.impulsesDeleted);
      this.log.log(`${dryRun ? 'Dry run: ' : ''}${r.outcome}: ${r.eventsArchived} events archived, ${r.impulsesDeleted} impulses removed${r.note ? ` (${r.note})` : ''}`);
      return r;
    };
    try {
      let note: string | null = null;
      let gentle = false;
      const race = await this.raceOn(now);
      if (race && !force) {
        if (!(await this.skippingSince(now, run!.id))) {
          return await finish({ outcome: 'skipped', eventsArchived: 0, impulsesDeleted: 0, note: `A race is on: ${race}` });
        }
        gentle = true;
        note = `Ran during a race (${race}) after a week of skipping`;
      }
      const archived = await this.archiveStale(now, dryRun);
      const deleted = await this.deleteImpulses(cutoff, dryRun, gentle);
      return await finish({ outcome: 'done', eventsArchived: archived, impulsesDeleted: deleted, note });
    } catch (e) {
      return finish({ outcome: 'failed', eventsArchived: 0, impulsesDeleted: 0, note: (e as Error).message.slice(0, 500) });
    }
  }

  /** The name of an event racing now (a live set, and a change or an impulse in the last 2 hours), or null. */
  private async raceOn(now: Date): Promise<string | null> {
    const since = new Date(now.getTime() - RACE_IDLE_MS);
    const live = await this.db.select({ id: events.id, name: events.name }).from(events)
      .where(and(isNotNull(events.liveSetId), isNull(events.archivedAt)));
    if (!live.length) return null;
    const [newest] = await this.db.select({ at: impulses.receivedAt }).from(impulses).orderBy(desc(impulses.seq)).limit(1);
    if (newest && newest.at >= since) return live[0]!.name;
    const [busy] = await this.db.select({ name: events.name }).from(eventActions)
      .innerJoin(events, eq(events.id, eventActions.eventId))
      .where(and(inArray(eventActions.eventId, live.map((e) => e.id)), gt(eventActions.at, since))).limit(1);
    return busy?.name ?? null;
  }

  /** Whether runs have been skipping (for races) for a week, with none done since. */
  private async skippingSince(now: Date, thisRun: bigint): Promise<boolean> {
    const [r] = await this.db.select({
      done: sql<string | null>`max(${purgeRuns.startedAt}) filter (where ${purgeRuns.outcome} = 'done' and not ${purgeRuns.dryRun})`,
    }).from(purgeRuns);
    const done = r?.done ? new Date(r.done) : new Date(0);
    const [s] = await this.db.select({ first: sql<string | null>`min(${purgeRuns.startedAt})` }).from(purgeRuns)
      .where(and(eq(purgeRuns.outcome, 'skipped'), eq(purgeRuns.dryRun, false), gt(purgeRuns.startedAt, done), sql`${purgeRuns.id} <> ${thisRun}`));
    return !!s?.first && now.getTime() - new Date(s.first).getTime() >= FORCE_AFTER_MS;
  }

  /** Archive every open event whose last activity is IMPULSE_KEEP_DAYS old. Returns how many (would be) archived. */
  private async archiveStale(now: Date, dryRun: boolean): Promise<number> {
    const open = await this.db.select({
      id: events.id, createdAt: events.createdAt, date: events.date,
      lastAt: sql<string | null>`(select max(a.at) from ${eventActions} a where a.event_id = ${events.id})`,
    }).from(events).where(isNull(events.archivedAt));
    const stale = open.filter((e) => archiveDueAt(e, e.lastAt ? new Date(e.lastAt) : null, this.config.IMPULSE_KEEP_DAYS) <= now);
    if (dryRun) return stale.length;
    let n = 0;
    for (const e of stale) {
      try {
        if ((await this.console.archiveEvent(e.id, now)) !== null) n++;
      } catch (x) {
        // One event that can't be archived mustn't stop the rest; its impulses stay (it's still open).
        this.log.error(`Couldn't archive event ${e.id}: ${(x as Error).message}`);
      }
    }
    return n;
  }

  /**
   * Remove impulses received before `cutoff` that no open event can use, oldest
   * first. Walks the table by seq (its primary key) in batches; each batch's
   * delete is its own short transaction.
   */
  private async deleteImpulses(cutoff: Date, dryRun: boolean, gentle: boolean): Promise<number> {
    const batch = gentle ? 1000 : 5000;
    const pause = gentle ? 1000 : 200;
    const open = await this.db.select().from(events).where(isNull(events.archivedAt));
    const usable = open.length ? or(...open.map((e) => this.console.usableBy(e)))! : sql`false`;
    let after = 0n;
    let total = 0;
    for (;;) {
      const rows = await this.db.select({ seq: impulses.seq, at: impulses.receivedAt }).from(impulses)
        .where(gt(impulses.seq, after)).orderBy(impulses.seq).limit(batch);
      if (!rows.length) break;
      after = rows.at(-1)!.seq;
      const old = rows.filter((r) => r.at < cutoff).map((r) => r.seq);
      if (old.length) {
        const kept = new Set((await this.db.select({ seq: impulses.seq }).from(impulses)
          .where(and(inArray(impulses.seq, old), usable))).map((r) => r.seq));
        const gone = old.filter((s) => !kept.has(s));
        if (gone.length && !dryRun) {
          total += await this.db.transaction(async (tx) => {
            await tx.execute(sql`select set_config('ledger.impulse_purge', 'on', true)`);
            return (await tx.delete(impulses).where(inArray(impulses.seq, gone))).rowCount ?? 0;
          });
        } else {
          total += gone.length;
        }
      }
      // Impulses arrive in seq order, so once a batch reaches recent ones, nothing later is old enough.
      if (rows.length < batch || rows.at(-1)!.at >= cutoff) break;
      if (!dryRun) await new Promise((r) => setTimeout(r, pause));
    }
    return total;
  }
}
