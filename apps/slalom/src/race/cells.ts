import { ConflictException, NotFoundException } from '@nestjs/common';
import type { CellConflict } from '@apturo-timing/slalom-client';
import { sql } from 'drizzle-orm';
import { actorIdFor } from '../common/actor.js';
import type { Db } from '../db/db.module.js';
import { cellHistory } from '../db/schema.js';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Every editable cell: its table, column and version column. Names and clubs belong to the
 * paddler (shared by all their runs); an event's details share one version, which set is live
 * has its own.
 */
const CELLS = {
  event: { table: 'events', fields: { name: ['name', 'version'], date: ['date', 'version'], timeZone: ['time_zone', 'version'], live: ['live_set_id', 'live_version'], crowdJudging: ['crowd_judging', 'crowd_version'] } },
  point: { table: 'timing_points', fields: { name: ['name', 'version'], role: ['role', 'version'], channels: ['channels', 'version'], position: ['position', 'version'] } },
  class: { table: 'classes', fields: { name: ['name', 'version'], position: ['position', 'version'], rule: ['rule', 'version'], limit: ['entry_limit', 'version'] } },
  set: { table: 'sets', fields: { name: ['name', 'version'], position: ['position', 'version'] } },
  run: {
    table: 'runs',
    fields: {
      bib: ['bib', 'bib_version'], class: ['class_id', 'class_version'], sched: ['sched', 'sched_version'], label: ['label', 'label_version'],
      status: ['status', 'status_version'], note: ['note', 'note_version'], order: ['position', 'position_version'],
    },
  },
  paddler: { table: 'paddlers', fields: { name: ['name', 'version'], club: ['club', 'version'] } },
} as const;

export type CellKind = keyof typeof CELLS;
export const cellKey = (kind: CellKind, id: string, field?: string) => (field ? `${kind}:${id}:${field}` : `${kind}:${id}`);
export function fieldsOf(kind: CellKind): string[] { return Object.keys(CELLS[kind].fields); }

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Fields stored as JSON (a point's channels, a class's rule). */
const JSON_FIELDS = new Set(['channels', 'rule']);
const sqlValue = (field: string, value: unknown) => (JSON_FIELDS.has(field)
  ? (value === null || value === undefined ? sql`NULL` : sql`${JSON.stringify(value)}::jsonb`)
  : sql`${value as string | number | boolean | null}`);

/**
 * Who is changing something. `action` groups the cells one person's change touched (a swap
 * changes two), which is what Undo takes back; without it the change can't be undone.
 */
export interface Who { eventId: string; actor: string; actorId?: string; reason?: string; action?: string; undoes?: string }

/** Record a change in cell_history. */
export async function record(tx: Tx, who: Who, cell: string, old: unknown, value: unknown, version: number | null): Promise<void> {
  await tx.insert(cellHistory).values({
    eventId: who.eventId, cell, old: old ?? null, new: value ?? null, version, actor: who.actor, actorId: who.actorId ?? actorIdFor(who.actor), reason: who.reason ?? null,
    action: who.action ?? null, undoes: who.undoes ?? null,
  });
}

/** Who last changed a cell, and when. */
export async function lastChange(tx: Tx, cell: string): Promise<{ by: string; at: Date } | null> {
  const r = await tx.execute<{ actor: string; at: Date }>(sql`SELECT actor, at FROM slalom.cell_history WHERE cell = ${cell} ORDER BY seq DESC LIMIT 1`);
  const row = r.rows[0];
  return row ? { by: row.actor, at: new Date(row.at) } : null;
}

/** "Sam set bib 12's start time to 10:14:00 a moment ago." */
export function conflictMessage(label: string, value: unknown, last: { by: string; at: Date } | null): string {
  const shown = value === null || value === '' ? 'blank' : typeof value === 'boolean' ? (value ? 'on' : 'off') : typeof value === 'object' ? 'something else' : String(value);
  const when = !last ? '' : Date.now() - last.at.getTime() < 120_000 ? ' a moment ago' : ` at ${last.at.toISOString().slice(11, 16)} UTC`;
  return `${last?.by ?? 'Someone'} set ${label} to ${shown}${when}. It's showing now: check it and try again if you still want to change it.`;
}

/**
 * Change one cell, if it's still at the version the person saw (the optimistic lock). The row
 * is locked for the moment the change takes, so no two changes to it interleave; other cells,
 * on the same run or not, are other columns or rows and never wait for this one.
 *
 * - The same value as now is a success, not a conflict (a resend, or two people making the same fix).
 * - A different version: 409 with the cell's current value, who set it and when.
 */
export async function writeCell(
  tx: Tx, who: Who, kind: CellKind, id: string, field: string, value: unknown, seen: number, label: string,
): Promise<{ version: number; changed: boolean }> {
  const spec = CELLS[kind];
  const cols = (spec.fields as Record<string, readonly [string, string]>)[field];
  if (!cols) throw new NotFoundException(`No field ${field}`);
  const [col, ver] = cols;
  const table = sql`${sql.identifier('slalom')}.${sql.identifier(spec.table)}`;
  const r = await tx.execute<{ value: unknown; version: number }>(
    sql`SELECT ${sql.identifier(col)} AS value, ${sql.identifier(ver)} AS version FROM ${table} WHERE id = ${id} FOR UPDATE`,
  );
  const row = r.rows[0];
  if (!row) throw new NotFoundException('It has been removed');
  if (same(row.value, value)) return { version: row.version, changed: false };
  const cell = cellKey(kind, id, field);
  if (row.version !== seen) {
    const last = await lastChange(tx, cell);
    const body: CellConflict = { message: conflictMessage(label, row.value, last), current: { value: row.value, version: row.version, by: last?.by ?? null, at: last?.at.toISOString() ?? null } };
    throw new ConflictException(body);
  }
  const v = sqlValue(field, value);
  const u = await tx.execute<{ version: number }>(
    sql`UPDATE ${table} SET ${sql.identifier(col)} = ${v}, ${sql.identifier(ver)} = ${sql.identifier(ver)} + 1 WHERE id = ${id} RETURNING ${sql.identifier(ver)} AS version`,
  );
  const version = u.rows[0]!.version;
  await record(tx, who, cell, row.value, value, version);
  return { version, changed: true };
}

/**
 * Change a cell as part of a change to many (Bibs…, Start times…): no version check here, as the
 * caller has locked the rows and checked `seen` with refuseStale first.
 */
export async function forceCell(tx: Tx, who: Who, kind: CellKind, id: string, field: string, value: unknown): Promise<void> {
  const spec = CELLS[kind];
  const [col, ver] = (spec.fields as Record<string, readonly [string, string]>)[field]!;
  const table = sql`${sql.identifier('slalom')}.${sql.identifier(spec.table)}`;
  const old = await tx.execute<{ value: unknown }>(sql`SELECT ${sql.identifier(col)} AS value FROM ${table} WHERE id = ${id}`);
  if (same(old.rows[0]?.value, value)) return;
  const u = await tx.execute<{ version: number }>(
    sql`UPDATE ${table} SET ${sql.identifier(col)} = ${value as string | number | null}, ${sql.identifier(ver)} = ${sql.identifier(ver)} + 1 WHERE id = ${id} RETURNING ${sql.identifier(ver)} AS version`,
  );
  await record(tx, who, cellKey(kind, id, field), old.rows[0]?.value, value, u.rows[0]!.version);
}

/**
 * Refuse a change to many cells if anyone else changed any of them after `seen` (the newest
 * change the person's screen had). Call with the rows already locked.
 */
export async function refuseStale(tx: Tx, who: Who, cells: readonly string[], seen: string): Promise<void> {
  if (!cells.length) return;
  const r = await tx.execute<{ actor: string; seq: string }>(sql`
    SELECT actor, seq::text AS seq FROM slalom.cell_history
    WHERE event_id = ${who.eventId} AND seq > ${seen} AND actor <> ${who.actor} AND cell = ANY(${sql.param([...cells])}::text[])
    ORDER BY seq`);
  if (!r.rows.length) return;
  const by = [...new Set(r.rows.map((x) => x.actor))];
  throw new ConflictException({
    message: `${by.join(' and ')} changed some of these a moment ago. They're showing now: check them and try again.`,
    by, historySeq: r.rows.at(-1)!.seq,
  });
}

/** The newest change in an event: what a screen has seen once it has loaded. */
export async function historySeq(db: Db | Tx, eventId: string): Promise<string> {
  const r = await db.execute<{ seq: string | null }>(sql`SELECT max(seq)::text AS seq FROM slalom.cell_history WHERE event_id = ${eventId}`);
  return r.rows[0]?.seq ?? '0';
}

/**
 * Put a field back to `value` (Undo), if it's still at `version` (what the change being undone
 * left it at). Returns false if someone has changed it since.
 */
export async function restoreField(tx: Tx, who: Who, kind: CellKind, id: string, field: string, value: unknown, version: number): Promise<boolean> {
  const spec = CELLS[kind];
  const cols = (spec.fields as Record<string, readonly [string, string]>)[field];
  if (!cols) return false;
  const [col, ver] = cols;
  const table = sql`${sql.identifier('slalom')}.${sql.identifier(spec.table)}`;
  const r = await tx.execute<{ value: unknown; version: number }>(
    sql`SELECT ${sql.identifier(col)} AS value, ${sql.identifier(ver)} AS version FROM ${table} WHERE id = ${id} FOR UPDATE`,
  );
  const row = r.rows[0];
  if (!row || row.version !== version) return false;
  const v = sqlValue(field, value);
  const u = await tx.execute<{ version: number }>(
    sql`UPDATE ${table} SET ${sql.identifier(col)} = ${v}, ${sql.identifier(ver)} = ${sql.identifier(ver)} + 1 WHERE id = ${id} RETURNING ${sql.identifier(ver)} AS version`,
  );
  await record(tx, who, cellKey(kind, id, field), row.value, value, u.rows[0]!.version);
  return true;
}

export const isCellKind = (k: string): k is CellKind => k in CELLS;
