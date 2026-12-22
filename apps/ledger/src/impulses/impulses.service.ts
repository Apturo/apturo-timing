import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { Activity } from '../common/activity.js';
import { Metrics } from '../common/metrics.js';
import { parseTimeOfDay } from '@apturo-timing/exact-time';
import type { Impulse, ImpulseInput, ListImpulsesQuery, PostImpulsesResponse } from '@apturo-timing/ledger-client';
import { and, asc, eq, gt, inArray, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { DB, type Db } from '../db/db.module.js';
import { type ImpulseRow, impulses, type NewImpulseRow } from '../db/schema.js';

type Input = z.output<typeof ImpulseInput>;
/** uploaderIds: only these uploaders (a read key's limit). */
type Query = z.output<typeof ListImpulsesQuery> & { uploaderIds?: readonly string[] };

const MAX_META_BYTES = 4096;

export function toImpulse(r: ImpulseRow): Impulse {
  return {
    seq: r.seq.toString(),
    id: r.id,
    uploaderId: r.uploaderId,
    channel: r.channel,
    deviceTime: r.deviceTime,
    timeMicros: r.timeMicros.toString(),
    decimals: r.decimals,
    deviceNumber: r.deviceNumber,
    flags: r.flags,
    raw: r.raw,
    deviceReceivedAt: r.deviceReceivedAt?.toISOString() ?? null,
    receivedAt: r.receivedAt.toISOString(),
    identifier: r.identifier ?? null,
    meta: r.meta ?? null,
  };
}

/** The fields that identify an impulse. A retry must match these to count as the same impulse. */
function sameImpulse(a: ImpulseRow, b: NewImpulseRow): boolean {
  return (
    a.uploaderId === b.uploaderId &&
    a.channel === b.channel &&
    a.deviceTime === b.deviceTime &&
    (a.deviceNumber ?? null) === (b.deviceNumber ?? null) &&
    (a.raw ?? null) === (b.raw ?? null) &&
    (a.identifier ?? null) === (b.identifier ?? null) &&
    a.flags.join(',') === (b.flags ?? []).join(',')
  );
}

@Injectable()
export class ImpulsesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Optional() private readonly metrics?: Metrics,
    @Optional() private readonly activity?: Activity,
  ) {}

  /**
   * Store a batch in order, in one transaction. Each impulse gets the next
   * ledger sequence number. An id already stored is reported as duplicate
   * (same impulse) or conflict (different impulse) and nothing changes.
   */
  async post(uploaderId: string, inputs: Input[]): Promise<PostImpulsesResponse> {
    const rows = inputs.map((inp, i): NewImpulseRow => {
      if (inp.meta && Buffer.byteLength(JSON.stringify(inp.meta)) > MAX_META_BYTES) {
        throw new BadRequestException({
          message: 'Invalid request',
          issues: [{ path: `impulses.${i}.meta`, message: `meta is limited to ${MAX_META_BYTES} bytes` }],
        });
      }
      const t = parseTimeOfDay(inp.deviceTime);
      return {
        id: inp.id,
        uploaderId,
        channel: inp.channel,
        deviceTime: t.text,
        timeMicros: t.micros,
        decimals: t.decimals,
        deviceNumber: inp.deviceNumber ?? null,
        flags: inp.flags,
        raw: inp.raw ?? null,
        identifier: inp.identifier ?? null,
        deviceReceivedAt: inp.deviceReceivedAt ? new Date(inp.deviceReceivedAt) : null,
        meta: inp.meta ?? null,
      };
    });

    const results = await this.db.transaction(async (tx) => {
      const out: PostImpulsesResponse['results'] = [];
      for (const row of rows) {
        const [ins] = await tx
          .insert(impulses)
          .values(row)
          .onConflictDoNothing({ target: impulses.id })
          .returning({ seq: impulses.seq });
        if (ins) {
          out.push({ id: row.id!, seq: ins.seq.toString(), status: 'created' });
          continue;
        }
        const [existing] = await tx.select().from(impulses).where(eq(impulses.id, row.id!));
        const same = !!existing && sameImpulse(existing, row);
        out.push({ id: row.id!, seq: same ? existing.seq.toString() : null, status: same ? 'duplicate' : 'conflict' });
      }
      return out;
    });
    for (const r of results) this.metrics?.inc('ledger_impulses_received_total', { status: r.status });
    if (results.some((r) => r.status === 'created')) this.activity?.impulse();
    return { results };
  }

  async list(q: Query): Promise<Impulse[]> {
    const where: SQL[] = [];
    if (q.afterSeq) where.push(gt(impulses.seq, BigInt(q.afterSeq)));
    if (q.uploaderId) where.push(eq(impulses.uploaderId, q.uploaderId));
    if (q.uploaderIds) where.push(inArray(impulses.uploaderId, [...q.uploaderIds]));
    const rows = await this.db
      .select()
      .from(impulses)
      .where(where.length ? and(...where) : undefined)
      .orderBy(asc(impulses.seq))
      .limit(q.limit);
    return rows.map(toImpulse);
  }
}
