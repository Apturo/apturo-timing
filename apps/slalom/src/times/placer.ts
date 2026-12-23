import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { type Impulse, isTestImpulse } from '@apturo-timing/ledger-client';
import { eq, sql } from 'drizzle-orm';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { impulses, ledgerCursors } from '../db/schema.js';
import { Activity } from '../common/activity.js';
import { LedgerLink } from '../ledger-link.js';
import { ChangeBus } from './bus.js';
import { TimesService } from './times.service.js';

/** How long a fired impulse is offered for "fire to identify". */
const FIRED_MS = 120_000;

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((ok) => {
  const t = setTimeout(ok, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true });
});

/**
 * Follows the ledger's impulses from the last one handled (kept in ledger_cursors, so a restart
 * misses nothing and handles nothing twice) and places each one, once, in every event with a
 * timing point on its channel. One placer per app, handling impulses one at a time in ledger
 * order: the only thing that makes automatic placements, so they never race each other.
 */
@Injectable()
export class Placer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Placer');
  private readonly stop = new AbortController();
  private running: Promise<void> | null = null;
  /** Seq of the last impulse handled; for tests and /v1/info. */
  lastSeq = 0n;
  /**
   * Impulses that arrived in the last two minutes, on any uploader this app reads, without their
   * times: for "fire to identify" (break a beam or press a button, and the app says which
   * uploader and channel it was). Kept in memory only.
   */
  private readonly recent: { seq: string; uploaderId: string; channel: string; receivedAt: string }[] = [];

  constructor(
    @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig,
    @Inject(DB) private readonly db: Db,
    private readonly link: LedgerLink,
    private readonly times: TimesService,
    private readonly bus: ChangeBus,
    private readonly activity: Activity,
  ) {}

  onApplicationBootstrap(): void {
    this.running = this.follow();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stop.abort();
    await this.running;
  }

  private async cursor(): Promise<bigint> {
    const [c] = await this.db.select().from(ledgerCursors).where(eq(ledgerCursors.ledgerUrl, this.config.LEDGER_URL));
    return c?.lastSeq ?? 0n;
  }

  /** Follow the ledger's stream, reconnecting (from the cursor) after any break, with backoff. */
  private async follow(): Promise<void> {
    let wait = 500, down = false;
    while (!this.stop.signal.aborted) {
      const conn = new AbortController();
      const abort = () => conn.abort();
      this.stop.signal.addEventListener('abort', abort, { once: true });
      let failed: unknown = null;
      let chain: Promise<void> = Promise.resolve();
      try {
        const after = await this.cursor();
        this.lastSeq = after;
        await this.link.client.stream((imp) => {
          chain = chain.then(() => this.handle(imp)).catch((e: unknown) => { failed ??= e; conn.abort(); });
        }, { afterSeq: String(after), signal: conn.signal });
        await chain;
        if (failed) throw failed;
        if (down) { this.log.log('Following the ledger again'); down = false; }
        wait = 500;
      } catch (e) {
        await chain.catch(() => undefined);
        if (this.stop.signal.aborted) break;
        if (!down) { this.log.warn(`Lost the ledger's impulses (${e instanceof Error ? e.message : String(e)}); retrying`); down = true; }
      } finally {
        this.stop.signal.removeEventListener('abort', abort);
      }
      await sleep(wait, this.stop.signal);
      wait = Math.min(wait * 2, 15_000);
    }
  }

  private remember(imp: Impulse): void {
    const cutoff = Date.now() - FIRED_MS;
    if (Date.parse(imp.receivedAt) < cutoff) return;
    this.recent.push({ seq: imp.seq, uploaderId: imp.uploaderId, channel: imp.channel, receivedAt: imp.receivedAt });
    while (this.recent.length > 500 || (this.recent[0] && Date.parse(this.recent[0].receivedAt) < cutoff)) this.recent.shift();
  }

  /** What fired after `afterSeq` in the last two minutes (just the newest seq without it: where to start). */
  fired(afterSeq?: string): { fired: { seq: string; uploaderId: string; channel: string; receivedAt: string }[]; lastSeq: string } {
    const cutoff = Date.now() - FIRED_MS;
    const live = this.recent.filter((f) => Date.parse(f.receivedAt) >= cutoff);
    const lastSeq = String(this.lastSeq);
    if (afterSeq === undefined) return { fired: [], lastSeq };
    const after = BigInt(afterSeq);
    return { fired: live.filter((f) => BigInt(f.seq) > after), lastSeq };
  }

  /** Keep one impulse (if an event uses its uploader) and place it in each event using its channel. */
  async handle(imp: Impulse): Promise<void> {
    const seq = BigInt(imp.seq);
    if (!isTestImpulse(imp)) this.remember(imp);
    const changed: string[] = [];
    await this.db.transaction(async (tx) => {
      if (!isTestImpulse(imp)) {
        const pts = await tx.execute<{ id: string; event_id: string; mine: boolean }>(sql`
          SELECT id, event_id, channels @> ${JSON.stringify([{ uploaderId: imp.uploaderId, channel: imp.channel }])}::jsonb AS mine
          FROM slalom.timing_points WHERE channels @> ${JSON.stringify([{ uploaderId: imp.uploaderId }])}::jsonb
          ORDER BY event_id, position`);
        if (pts.rows.length) {
          // A race is going on here: keeps a hosted app awake (impulses for nobody's events don't).
          this.activity.impulse();
          const recvMs = Date.parse(imp.deviceReceivedAt ?? imp.receivedAt);
          await tx.insert(impulses).values({
            seq, uploaderId: imp.uploaderId, channel: imp.channel, deviceTime: imp.deviceTime, flags: imp.flags, receivedAt: new Date(recvMs),
          }).onConflictDoNothing();
          for (const p of pts.rows) {
            if (!p.mine) continue;
            const placed = await this.times.place(tx, p.event_id, p.id, {
              seq, uploaderId: imp.uploaderId, channel: imp.channel, deviceTime: imp.deviceTime, flags: imp.flags, recvMs,
            });
            if (placed) changed.push(p.event_id);
          }
        }
      }
      await tx.insert(ledgerCursors).values({ ledgerUrl: this.config.LEDGER_URL, lastSeq: seq })
        .onConflictDoUpdate({ target: ledgerCursors.ledgerUrl, set: { lastSeq: seq, updatedAt: new Date() } });
    });
    this.lastSeq = seq;
    for (const id of new Set(changed)) this.bus.changed(id);
  }
}
