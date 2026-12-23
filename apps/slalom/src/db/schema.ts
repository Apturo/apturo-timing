import { sql } from 'drizzle-orm';
import { bigint, bigserial, boolean, date, doublePrecision, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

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
  /**
   * The event's running clock (times past midnight carry on): the first impulse's time of day
   * and when it was received. Every later time takes the day that keeps it closest to its receive time.
   */
  clockRefTod: bigint('clock_ref_tod', { mode: 'bigint' }),
  clockRefMs: bigint('clock_ref_ms', { mode: 'number' }),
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
  /** One person's action, which can change several cells (a swap): what Undo takes back. Null: can't be undone. */
  action: uuid('action'),
  /** On an undo's rows: the action it took back. */
  undoes: uuid('undoes'),
  at: ts('at').notNull().defaultNow(),
}, (t) => [
  index('cell_history_event_idx').on(t.eventId, t.seq), index('cell_history_cell_idx').on(t.cell, t.seq),
  index('cell_history_actor_idx').on(t.eventId, t.actor, t.seq), index('cell_history_undoes_idx').on(t.undoes),
]);

/**
 * The app's own copy of the ledger's impulses for the channels its events use, so times, Recover
 * time and results don't depend on the ledger keeping impulses (three months) or being reachable
 * once a race is done.
 */
export const impulses = slalom.table('impulses', {
  seq: bigint('seq', { mode: 'bigint' }).primaryKey(),
  uploaderId: uuid('uploader_id').notNull(),
  channel: text('channel').notNull(),
  deviceTime: text('device_time').notNull(),
  flags: text('flags').array().notNull().default(sql`'{}'::text[]`),
  /** When the uploader received it (or the ledger stored it): gives the time of day its day. */
  receivedAt: ts('received_at').notNull(),
}, (t) => [index('impulses_channel_idx').on(t.uploaderId, t.channel)]);

/**
 * A crossing: impulses on one timing point's channels within 1 s (primary, backup, button), or a
 * time keyed in by hand. The cell takes the highest-priority channel that fired (`used_seq`).
 * `set_id` is the set that was live when it arrived (null: stopped, so it goes on no boat).
 */
export const crossings = slalom.table('crossings', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  pointId: uuid('point_id').notNull().references(() => timingPoints.id, { onDelete: 'cascade' }),
  setId: uuid('set_id').references(() => sets.id, { onDelete: 'set null' }),
  seqs: bigint('seqs', { mode: 'bigint' }).array().notNull().default(sql`'{}'::bigint[]`),
  usedSeq: bigint('used_seq', { mode: 'bigint' }),
  time: text('time').notNull(),
  at: bigint('at', { mode: 'bigint' }).notNull(),
  /** The first impulse's place on the running clock: later ones within 1 s of it join the crossing. */
  firstAt: bigint('first_at', { mode: 'bigint' }).notNull(),
  kind: text('kind', { enum: ['primary', 'backup', 'button', 'hand'] }).notNull(),
  /** Keyed in: what was typed, and by whom. */
  typed: text('typed'),
  keyedBy: text('keyed_by'),
  voided: boolean('voided').notNull().default(false),
  /** Covers voided: Undo of a False time puts it back only if nobody changed it since. */
  version: v('version'),
  /** Why it went on no boat when it arrived: paused, stopped, no boat waiting, cell taken, cleared on the device. */
  unplaced: text('unplaced'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('crossings_point_idx').on(t.eventId, t.pointId, t.firstAt)]);

/**
 * A run's time at a timing point: a cell with a version. It keeps a copy of the time, so results
 * never need the impulse again. `cleared`: someone pressed × (no automatic time lands in it).
 * `placer_version`: the version the placer last wrote, so it upgrades a button time to the beam's
 * only if nobody has changed the cell since.
 */
export const runTimes = slalom.table('run_times', {
  runId: uuid('run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  pointId: uuid('point_id').notNull().references(() => timingPoints.id, { onDelete: 'cascade' }),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  crossingId: uuid('crossing_id').references(() => crossings.id, { onDelete: 'set null' }),
  time: text('time'),
  at: bigint('at', { mode: 'bigint' }),
  kind: text('kind', { enum: ['primary', 'backup', 'button', 'hand'] }),
  /** How it got there: auto (the placer), moved, recovered or keyed. */
  how: text('how', { enum: ['auto', 'moved', 'recovered', 'keyed'] }),
  cleared: boolean('cleared').notNull().default(false),
  version: v('version'),
  placerVersion: integer('placer_version'),
}, (t) => [primaryKey({ columns: [t.runId, t.pointId] }), index('run_times_crossing_idx').on(t.crossingId), index('run_times_event_idx').on(t.eventId)]);

/**
 * A set's marker for one timing point: where a person moved the next time to (used once, by the
 * next time at that point), and whether the point is paused (its times go on no boat).
 */
export const markers = slalom.table('markers', {
  setId: uuid('set_id').notNull().references(() => sets.id, { onDelete: 'cascade' }),
  pointId: uuid('point_id').notNull().references(() => timingPoints.id, { onDelete: 'cascade' }),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  nextRunId: uuid('next_run_id').references(() => runs.id, { onDelete: 'set null' }),
  paused: boolean('paused').notNull().default(false),
  version: v('version'),
}, (t) => [primaryKey({ columns: [t.setId, t.pointId] })]);

/**
 * A judge's mark on a gate for a run: 0, 2 or 50 (null: they took it back). Each judge's mark is
 * their own cell, so judges never conflict with each other, however many mark the same gate; the
 * gate's penalty is the majority, worked out when read. `device`: where it was entered (`shed`
 * for the timing shed, `phone` for a judge's phone).
 */
export const penaltyMarks = slalom.table('penalty_marks', {
  runId: uuid('run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  gate: integer('gate').notNull(),
  judge: text('judge').notNull(),
  eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  value: integer('value'),
  device: text('device').notNull().default(''),
  version: v('version'),
  at: ts('at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.runId, t.gate, t.judge] }), index('penalty_marks_event_idx').on(t.eventId)]);
