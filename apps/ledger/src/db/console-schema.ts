import { sql } from 'drizzle-orm';
import { bigint, bigserial, index, integer, jsonb, smallint, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from '@apturo-timing/auth/schema';
import type { Action, Column, EventRole } from '@apturo-timing/race-sheet';
import { uploaders } from './schema.js';

/**
 * The ledger console's own tables. Kept in a separate schema so the ledger's
 * impulse table is never touched by race-sheet work.
 */
export const consoleSchema = pgSchema('console');

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const events = consoleSchema.table('events', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  /** Race date, YYYY-MM-DD. */
  date: text('date'),
  /** IANA time zone for "today" (from the site, or the creator's browser). */
  timeZone: text('time_zone'),
  /** Impulses at or before this ledger seq were already there when the event was created. */
  floorSeq: bigint('floor_seq', { mode: 'bigint' }).notNull(),
  copiedFrom: uuid('copied_from'),
  /** The site and configuration (and its version) the event's setup was copied from, if any. */
  siteId: uuid('site_id').references(() => sites.id),
  configId: uuid('config_id').references(() => siteConfigs.id),
  configVersion: integer('config_version'),
  /** Who made it (network mode), for the events-a-month limit. */
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** Kept in step with the action log, for listing and the one-live-event-per-uploader rule. */
  liveSetId: text('live_set_id'),
  uploaderIds: text('uploader_ids').array().notNull().default([]),
  /** Uploaders swapped out, and the last impulse seq of theirs the event still uses (from the action log). */
  swaps: jsonb('swaps').$type<{ from: string; upTo: string }[]>().notNull().default([]),
  finishedAt: ts('finished_at'),
  /** Its race sheets were saved to archived_rows; it's read-only for good and its impulses may go. */
  archivedAt: ts('archived_at'),
});

/** Every change an official makes, in order. Append-only (see the console_append_only migration). */
export const eventActions = consoleSchema.table(
  'event_actions',
  {
    seq: bigserial('seq', { mode: 'bigint' }).primaryKey(),
    eventId: uuid('event_id').notNull().references(() => events.id),
    actor: text('actor').notNull(),
    /** The signed-in person (network mode); actor is their name at the time. People are never deleted, only removed. */
    actorId: uuid('actor_id').references(() => users.id),
    at: ts('at').notNull().defaultNow(),
    action: jsonb('action').$type<Action>().notNull(),
  },
  (t) => [index('event_actions_event_seq_idx').on(t.eventId, t.seq)],
);

/** Who runs each event (network mode). Operators can open every event without being listed. */
export const eventMembers = consoleSchema.table(
  'event_members',
  {
    eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<EventRole>().notNull(),
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
    addedAt: ts('added_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] }), index('event_members_user_idx').on(t.userId)],
);

/**
 * People invited to an event by email who don't have an account yet. When an
 * account with that email exists (they accepted the site invite), they become
 * members and the row goes.
 */
export const eventInvites = consoleSchema.table(
  'event_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').$type<EventRole>().notNull(),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    /**
     * Set when the email already had an account (and the lead hadn't worked
     * with them): they see the invitation and must accept it. Unset: they're
     * added when they make an account from the invite.
     */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('event_invites_email_idx').on(t.eventId, sql`lower(${t.email})`)],
);

/** A place where events are held, e.g. Mangahao or a river's top course. Open to everyone. */
export const sites = consoleSchema.table(
  'sites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    location: text('location'),
    /** IANA time zone, e.g. Pacific/Auckland. */
    timeZone: text('time_zone'),
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('sites_name_idx').on(sql`lower(${t.name})`)],
);

/** Uploaders used at a site ("used at"). Set by the uploader's admins. */
export const siteUploaders = consoleSchema.table(
  'site_uploaders',
  {
    siteId: uuid('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
    uploaderId: uuid('uploader_id').notNull().references(() => uploaders.id, { onDelete: 'cascade' }),
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
    addedAt: ts('added_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.uploaderId] }), index('site_uploaders_uploader_idx').on(t.uploaderId)],
);

/** A saved setup for racing at a site: its uploaders and race-sheet columns. Each change is a new version. */
export const siteConfigs = consoleSchema.table(
  'site_configs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    siteId: uuid('site_id').notNull().references(() => sites.id),
    /** The current version (see site_config_versions). */
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [index('site_configs_site_idx').on(t.siteId)],
);

/** Every version of every configuration, never changed: the history. */
export const siteConfigVersions = consoleSchema.table(
  'site_config_versions',
  {
    configId: uuid('config_id').notNull().references(() => siteConfigs.id),
    version: integer('version').notNull(),
    name: text('name').notNull(),
    uploaderIds: text('uploader_ids').array().notNull(),
    columns: jsonb('columns').$type<Column[]>().notNull(),
    /** What happened, e.g. "Made from event Club champs" or "Restored version 2". */
    note: text('note'),
    createdBy: uuid('created_by').references(() => users.id),
    createdByName: text('created_by_name').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.configId, t.version] })],
);

/**
 * Organisations are tags for finding things (a club's uploaders, say), never
 * permissions: anyone can create one or tag themselves in. Only its creator
 * renames it; operators rename, merge and delete.
 */
export const organisations = consoleSchema.table(
  'organisations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('organisations_name_idx').on(sql`lower(${t.name})`)],
);

/** Who has tagged themselves into which organisation. */
export const organisationMembers = consoleSchema.table(
  'organisation_members',
  {
    organisationId: uuid('organisation_id').notNull().references(() => organisations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    joinedAt: ts('joined_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.userId] }), index('organisation_members_user_idx').on(t.userId)],
);

/**
 * What an archived event's race sheets showed: one row per boat (per run), in
 * each set, in sheet order. Fixed columns: start, finish and elapsed time only.
 * Written once, when the event is archived, and never changed.
 */
export const archivedRows = consoleSchema.table(
  'archived_rows',
  {
    eventId: uuid('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
    setId: text('set_id').notNull(),
    setName: text('set_name').notNull(),
    setPosition: integer('set_position').notNull(),
    rowId: text('row_id').notNull(),
    position: integer('position').notNull(),
    bib: text('bib').notNull(),
    name: text('name').notNull(),
    /** The run label as shown, e.g. "run 2" or "Rerun". */
    run: text('run').notNull(),
    sched: text('sched').notNull(),
    status: text('status').notNull(),
    /** Exactly as the device reported them. */
    startTime: text('start_time'),
    startDay: smallint('start_day'),
    startKind: text('start_kind'),
    finishTime: text('finish_time'),
    finishDay: smallint('finish_day'),
    finishKind: text('finish_kind'),
    /** Seconds as Copy gives them, and the exact value for sorting. */
    elapsed: text('elapsed'),
    elapsedMicros: bigint('elapsed_micros', { mode: 'bigint' }),
    note: text('note'),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.setId, t.rowId] })],
);

export type EventRow = typeof events.$inferSelect;
export type ArchivedRowRow = typeof archivedRows.$inferSelect;
export type EventActionRow = typeof eventActions.$inferSelect;
