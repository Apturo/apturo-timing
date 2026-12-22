import { sql } from 'drizzle-orm';
import { bigint, bigserial, date, doublePrecision, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/** Everything the slalom app stores lives in its own schema, in its own database. */
export const slalom = pgSchema('slalom');

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
/** A cell's version: the optimistic lock. Every change to the cell adds one. */
const v = (name: string) => integer(name).notNull().default(1);

/**
 * How far the app has read each ledger's impulses: the last seq it handled. On restart it asks
 * the ledger for everything after it, so nothing is missed or handled twice.
 */
export const ledgerCursors = slalom.table('ledger_cursors', {
  ledgerUrl: text('ledger_url').primaryKey(),
  lastSeq: bigint('last_seq', { mode: 'bigint' }).notNull().default(sql`0`),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** One race. `version` covers its details (name, date, time zone); `live_version` which set is live. */
export const events = slalom.table('events', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  date: date('date', { mode: 'string' }),
  timeZone: text('time_zone'),
  liveSetId: uuid('live_set_id'),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  version: v('version'),
  liveVersion: v('live_version'),
});

/**
 * A timing point (a column on the run sheet): start, a split or finish, fed by ledger channels
 * in priority order (primary, backup, button), as on the ledger console's race sheet.
 */
export const timingPoints = slalom.table('timing_points', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  role: text('role', { enum: ['start', 'split', 'finish'] }).notNull(),
  /** [{ uploaderId, channel }], highest priority first. */
  channels: jsonb('channels').$type<{ uploaderId: string; channel: string }[]>().notNull().default([]),
  position: doublePrecision('position').notNull(),
  version: v('version'),
}, (t) => [index('timing_points_event_idx').on(t.eventId)]);

/** A class in an event (K1 women, C1 men…). */
export const classes = slalom.table('classes', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  position: doublePrecision('position').notNull(),
  version: v('version'),
}, (t) => [uniqueIndex('classes_event_name_idx').on(t.eventId, sql`lower(${t.name})`)]);

/**
 * A person who races. For now typed in or pasted by an organiser (`event_id` is the event they
 * were typed in for, so the same name and club in one event is the same person: Ben Carter in
 * K1 men and C1 men). Accounts, dates of birth and entries come with phase 2.
 */
export const paddlers = slalom.table('paddlers', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').references(() => events.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  club: text('club').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
  version: v('version'),
}, (t) => [index('paddlers_event_idx').on(t.eventId)]);

/** A set of runs: one timed and judged run per competitor (Run 1, Semi-final, Final…). */
export const sets = slalom.table('sets', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  position: doublePrecision('position').notNull(),
  version: v('version'),
  /** The gates and sections, changed together. */
  courseVersion: v('course_version'),
}, (t) => [index('sets_event_idx').on(t.eventId)]);

/** A gate on a set's course. */
export const gates = slalom.table('gates', {
  setId: uuid('set_id').notNull().references(() => sets.id, { onDelete: 'cascade' }),
  number: integer('number').notNull(),
  kind: text('kind', { enum: ['down', 'up'] }).notNull().default('down'),
}, (t) => [primaryKey({ columns: [t.setId, t.number] })]);

/** A section: the gates one judge can see from one spot. */
export const sections = slalom.table('sections', {
  setId: uuid('set_id').notNull().references(() => sets.id, { onDelete: 'cascade' }),
  number: integer('number').notNull(),
  firstGate: integer('first_gate').notNull(),
  lastGate: integer('last_gate').notNull(),
}, (t) => [primaryKey({ columns: [t.setId, t.number] })]);

/**
 * A competitor's run in a set: one row per run, each editable field with its own version, so two
 * people changing different fields of the same run never conflict.
 */
export const runs = slalom.table('runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  setId: uuid('set_id').notNull().references(() => sets.id, { onDelete: 'cascade' }),
  position: doublePrecision('position').notNull(),
  positionVersion: v('position_version'),
  bib: text('bib').notNull(),
  bibVersion: v('bib_version'),
  paddlerId: uuid('paddler_id').notNull().references(() => paddlers.id),
  classId: uuid('class_id').references(() => classes.id),
  classVersion: v('class_version'),
  sched: text('sched').notNull().default(''),
  schedVersion: v('sched_version'),
  label: text('label').notNull().default(''),
  labelVersion: v('label_version'),
  status: text('status', { enum: ['', 'DNS', 'DNF', 'DSQ'] }).notNull().default(''),
  statusVersion: v('status_version'),
  note: text('note').notNull().default(''),
  noteVersion: v('note_version'),
}, (t) => [index('runs_set_idx').on(t.setId, t.position), index('runs_event_idx').on(t.eventId), index('runs_paddler_idx').on(t.paddlerId)]);

/**
 * Every change to every cell, never changed itself: who changed what, from what to what, and
 * when. Its seq goes up, so a screen that reconnects asks for "changes after N".
 */
export const cellHistory = slalom.table('cell_history', {
  seq: bigserial('seq', { mode: 'bigint' }).primaryKey(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  /** Which cell, e.g. `run:<id>:bib`, `paddler:<id>:name`, `set:<id>:course`, `run:<id>` (added or removed). */
  cell: text('cell').notNull(),
  old: jsonb('old'),
  new: jsonb('new'),
  version: integer('version'),
  actor: text('actor').notNull(),
  reason: text('reason'),
  at: ts('at').notNull().defaultNow(),
}, (t) => [index('cell_history_event_idx').on(t.eventId, t.seq), index('cell_history_cell_idx').on(t.cell, t.seq)]);
