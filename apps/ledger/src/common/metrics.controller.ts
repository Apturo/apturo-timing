import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Header, Inject, NotFoundException, Req, UnauthorizedException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Request } from 'express';
import { ONLINE_WITHIN_MS } from '@apturo-timing/ledger-client';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { ConsoleHub } from '../console/console-hub.js';
import { DB, type Db } from '../db/db.module.js';
import { ImpulseHub } from '../impulses/impulse-hub.js';
import { key, type Labels, Metrics } from './metrics.js';

const HELP: [string, string, string][] = [
  ['ledger_up', 'gauge', 'Always 1 while the process answers'],
  ['ledger_db_up', 'gauge', '1 if the database answered this scrape'],
  ['ledger_listen_connected', 'gauge', '1 while the Postgres LISTEN connection for live updates is up'],
  ['ledger_streams_open', 'gauge', 'Open live-update streams (console screens and stream API users)'],
  ['ledger_uploaders_online', 'gauge', 'Uploaders that checked in within the last 90 s'],
  ['ledger_uploaders_device_disconnected', 'gauge', "Online uploaders that can't reach their device"],
  ['ledger_uploader_queue_max', 'gauge', 'Most impulses waiting in any online uploader\'s queue'],
  ['ledger_events_live', 'gauge', 'Events with a live set'],
  ['ledger_users', 'gauge', 'Accounts that are not removed or deleted'],
  ['ledger_impulses_last_seq', 'counter', 'Ledger sequence number of the newest impulse'],
  ['ledger_impulses_received_total', 'counter', 'Impulses posted to this process, by outcome'],
  ['ledger_rate_limited_total', 'counter', 'Requests refused by a rate limit, by limit'],
  ['ledger_http_responses_total', 'counter', 'HTTP responses, by status class'],
  ['ledger_housekeeping_removed_total', 'counter', 'Rows removed by the hourly clean-up, by kind'],
  ['ledger_purge_events_archived_total', 'counter', 'Events archived by the purge (no activity for IMPULSE_KEEP_DAYS)'],
  ['ledger_purge_impulses_deleted_total', 'counter', 'Old impulses removed by the purge'],
  ['process_uptime_seconds', 'gauge', 'Seconds since this process started'],
  ['process_resident_memory_bytes', 'gauge', 'Resident memory'],
  ['nodejs_heap_used_bytes', 'gauge', 'V8 heap in use'],
];

/**
 * Prometheus text format. Off unless METRICS_TOKEN is set; scrapers send it
 * as `Authorization: Bearer <token>`. Shows counts only: no names, emails or
 * times.
 */
@Controller('metrics')
export class MetricsController {
  constructor(
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    @Inject(DB) private readonly db: Db,
    private readonly metrics: Metrics,
    private readonly impulseHub: ImpulseHub,
    private readonly consoleHub: ConsoleHub,
  ) {}

  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  async scrape(@Req() req: Request): Promise<string> {
    const token = this.config.METRICS_TOKEN;
    if (!token) throw new NotFoundException();
    const sent = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const a = Buffer.from(sent), b = Buffer.from(token);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Send METRICS_TOKEN as a bearer token');

    const lines: string[] = [];
    const g = (name: string, v: number, labels?: Labels) => lines.push(`${key(name, labels)} ${v}`);
    g('ledger_up', 1);
    try {
      const r = (await this.db.execute<{ online: number; nodevice: number; queue: number | null; live: number; users: number; seq: string | null }>(sql`
        select
          (select count(*)::int from ledger.uploader_status where checked_in_at > now() - ${`${ONLINE_WITHIN_MS} milliseconds`}::interval) as online,
          (select count(*)::int from ledger.uploader_status where checked_in_at > now() - ${`${ONLINE_WITHIN_MS} milliseconds`}::interval and device_connected = false) as nodevice,
          (select max(queued)::int from ledger.uploader_status where checked_in_at > now() - ${`${ONLINE_WITHIN_MS} milliseconds`}::interval) as queue,
          (select count(*)::int from console.events where live_set_id is not null) as live,
          (select count(*)::int from auth.users where disabled_at is null and deleted_at is null) as users,
          (select max(seq)::text from ledger.impulses) as seq`)).rows[0]!;
      g('ledger_db_up', 1);
      g('ledger_uploaders_online', r.online);
      g('ledger_uploaders_device_disconnected', r.nodevice);
      g('ledger_uploader_queue_max', r.queue ?? 0);
      g('ledger_events_live', r.live);
      g('ledger_users', r.users);
      g('ledger_impulses_last_seq', Number(r.seq ?? 0));
    } catch {
      g('ledger_db_up', 0);
    }
    g('ledger_listen_connected', this.impulseHub.connected ? 1 : 0, { hub: 'impulses' });
    g('ledger_listen_connected', this.consoleHub.connected ? 1 : 0, { hub: 'console' });
    g('ledger_streams_open', this.metrics.streamsOpen);
    g('process_uptime_seconds', Math.round((Date.now() - this.metrics.startedAt) / 1000));
    const mem = process.memoryUsage();
    g('process_resident_memory_bytes', mem.rss);
    g('nodejs_heap_used_bytes', mem.heapUsed);
    lines.push(...this.metrics.counterLines());
    const help = HELP.flatMap(([n, t, h]) => [`# HELP ${n} ${h}`, `# TYPE ${n} ${t}`]);
    return [...help, ...lines, ''].join('\n');
  }
}
