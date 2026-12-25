import { sql } from 'drizzle-orm';
import {
  bigint, bigserial, boolean, check, doublePrecision, index, integer, jsonb, pgSchema, primaryKey, smallint, text, timestamp, uuid,
} from 'drizzle-orm/pg-core';
import { users } from '@apturo-timing/auth/schema';
import type { MissedImpulses } from '@apturo-timing/ledger-client';

/** Everything the ledger owns lives in the `ledger` schema. Apps built on it use their own schemas. */
export const ledger = pgSchema('ledger');

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * What sends impulses to the ledger: one uploader per device (a Timy, a
 * button, a camera), or people keying times in. The device itself is only a note.
 */
export const uploaders = ledger.table('uploaders', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  description: text('description'),
  device: text('device'),
  /** Set when made by cloning another uploader. */
  clonedFrom: uuid('cloned_from'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Who looks after an uploader (network mode): only they can change it or see its keys. */
export const uploaderAdmins = ledger.table(
  'uploader_admins',
  {
    uploaderId: uuid('uploader_id').notNull().references(() => uploaders.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    addedAt: ts('added_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.uploaderId, t.userId] }), index('uploader_admins_user_idx').on(t.userId)],
);

/** API keys for uploaders. Only a hash of each key is stored. */
export const uploaderKeys = ledger.table('uploader_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  uploaderId: uuid('uploader_id').notNull().references(() => uploaders.id),
  prefix: text('prefix').notNull().unique(),
  hash: text('hash').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  revokedAt: ts('revoked_at'),
});

/**
 * A person's keys for AI assistants and other MCP clients (network mode):
 * `apt_<prefix>_<secret>`, shown once. Only a hash is stored. A key acts as
 * its person, through the MCP tools only; read-only keys get only the
 * reading tools.
 */
export const personalKeys = ledger.table('personal_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  prefix: text('prefix').notNull().unique(),
  hash: text('hash').notNull(),
  readOnly: boolean('read_only').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastUsedAt: ts('last_used_at'),
  revokedAt: ts('revoked_at'),
}, (t) => [index('personal_keys_user_idx').on(t.userId)]);

/**
 * Read-only keys for apps that follow the ledger, such as the slalom app (`ldr_<prefix>_<secret>`).
 * A key reads impulses and uploaders and nothing else: every uploader, or only those listed in
 * read_key_uploaders. Operators make them in the console ("Connect a slalom app"). Only a hash is stored.
 */
export const readKeys = ledger.table('read_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  prefix: text('prefix').notNull().unique(),
  hash: text('hash').notNull(),
  allUploaders: boolean('all_uploaders').notNull().default(false),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastUsedAt: ts('last_used_at'),
  revokedAt: ts('revoked_at'),
  /**
   * The app's address, when it may also sign people in with this ledger ("Sign in with Apturo").
   * Its sign-in client id is `ldr_<prefix>`, its secret the whole key, and people come back to
   * `<app_url>/auth/callback`.
   */
  appUrl: text('app_url'),
  /** With an app address: the app may also look after uploaders for the people signed in to it. */
  manageUploaders: boolean('manage_uploaders').notNull().default(false),
});

/** The uploaders a read key may read, when it isn't for every uploader. */
export const readKeyUploaders = ledger.table(
  'read_key_uploaders',
  {
    keyId: uuid('key_id').notNull().references(() => readKeys.id, { onDelete: 'cascade' }),
    uploaderId: uuid('uploader_id').notNull().references(() => uploaders.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.keyId, t.uploaderId] }), index('read_key_uploaders_uploader_idx').on(t.uploaderId)],
);

/**
 * An uploader asking for a key (network mode): it holds the key already, but
 * the key only works once a signed-in person types the code into the console.
 * Only a hash of the key is stored. Codes last 15 minutes.
 */
export const pairings = ledger.table(
  'pairings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    keyPrefix: text('key_prefix').notNull().unique(),
    keyHash: text('key_hash').notNull(),
    name: text('name'),
    device: text('device'),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    claimedAt: ts('claimed_at'),
    claimedBy: uuid('claimed_by').references(() => users.id, { onDelete: 'set null' }),
    uploaderId: uuid('uploader_id').references(() => uploaders.id, { onDelete: 'set null' }),
  },
);

/** What each uploader said when it last checked in (one row per uploader, replaced each time). */
export const uploaderStatus = ledger.table('uploader_status', {
  uploaderId: uuid('uploader_id').primaryKey().references(() => uploaders.id, { onDelete: 'cascade' }),
  checkedInAt: ts('checked_in_at').notNull(),
  deviceConnected: boolean('device_connected'),
  /** Device clock minus the uploader computer's clock, ms. */
  clockOffsetMs: doublePrecision('clock_offset_ms'),
  /** Uploader computer's clock minus the ledger's, ms. */
  computerOffsetMs: doublePrecision('computer_offset_ms'),
  queued: integer('queued'),
  software: text('software'),
  /** Gaps in the device's impulse numbers the uploader noticed (MissedImpulses[]). */
  missed: jsonb('missed').$type<MissedImpulses[]>(),
  /** Someone cleared the missed-impulse warnings: gaps noticed up to then aren't shown. */
  missedClearedAt: ts('missed_cleared_at'),
  missedClearedBy: text('missed_cleared_by'),
});

/** Rate-limit counts per key (e.g. "signin|ip:1.2.3.4") in fixed windows. Expired rows are swept. */
export const rateLimits = ledger.table('rate_limits', {
  key: text('key').primaryKey(),
  hits: integer('hits').notNull(),
  resetAt: ts('reset_at').notNull(),
});

/**
 * Each run of the nightly purge (archive stale events, remove old impulses):
 * when it ran and what it did, or why it skipped or failed. The once-a-day
 * check and the "run anyway after a week of skips" rule read it.
 */
export const purgeRuns = ledger.table('purge_runs', {
  id: bigserial('id', { mode: 'bigint' }).primaryKey(),
  startedAt: ts('started_at').notNull(),
  finishedAt: ts('finished_at'),
  /** running, done, skipped or failed. */
  outcome: text('outcome').notNull(),
  dryRun: boolean('dry_run').notNull().default(false),
  /** Impulses received before this were old enough to remove. */
  cutoff: ts('cutoff').notNull(),
  eventsArchived: integer('events_archived').notNull().default(0),
  impulsesDeleted: integer('impulses_deleted').notNull().default(0),
  /** Why it skipped or failed, or that it ran despite a race after a week of skips. */
  note: text('note'),
}, (t) => [index('purge_runs_started_idx').on(t.startedAt)]);

/**
 * Append-only. A trigger (see the append_only and impulse_purge migrations)
 * rejects UPDATE and TRUNCATE, and DELETE except by the nightly purge, and
 * another sends NOTIFY ledger_impulse on insert.
 */
export const impulses = ledger.table(
  'impulses',
  {
    seq: bigserial('seq', { mode: 'bigint' }).primaryKey(),
    id: uuid('id').notNull().unique(),
    uploaderId: uuid('uploader_id').notNull().references(() => uploaders.id),
    channel: text('channel').notNull(),
    /** Exactly as the device reported it. */
    deviceTime: text('device_time').notNull(),
    /** Microseconds since midnight: exact for up to 6 decimals. */
    timeMicros: bigint('time_micros', { mode: 'bigint' }).notNull(),
    decimals: smallint('decimals').notNull(),
    deviceNumber: integer('device_number'),
    flags: text('flags').array().notNull().default(sql`'{}'::text[]`),
    raw: text('raw'),
    deviceReceivedAt: ts('device_received_at'),
    receivedAt: ts('received_at').notNull().defaultNow(),
    /** Who crossed, when the device knows (a bib from a camera, a chip). Optional. */
    identifier: text('identifier'),
    meta: jsonb('meta').$type<Record<string, unknown>>(),
  },
  (t) => [
    index('impulses_uploader_seq_idx').on(t.uploaderId, t.seq),
    check('impulses_time_micros_range', sql`${t.timeMicros} >= 0 AND ${t.timeMicros} < 86400000000`),
    check('impulses_decimals_range', sql`${t.decimals} BETWEEN 0 AND 6`),
  ],
);

export type ImpulseRow = typeof impulses.$inferSelect;
export type NewImpulseRow = typeof impulses.$inferInsert;

export * from './console-schema.js';
export * from '@apturo-timing/auth/schema';

// ---------- Sign in with Apturo (the ledger as OpenID Connect provider) ----------

/**
 * Someone signing in to a connected app: the app's request, checked and kept while they sign in
 * on the console (10 minutes), then the one-time code the app swaps for who they are (2 minutes).
 * Only a hash of the code is kept.
 */
export const signInRequests = ledger.table('sign_in_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  clientId: text('client_id').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  scope: text('scope').notNull(),
  state: text('state'),
  nonce: text('nonce'),
  codeChallenge: text('code_challenge').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  codeHash: text('code_hash').unique(),
  approvedAt: ts('approved_at'),
  usedAt: ts('used_at'),
});

/** Access tokens a connected app got with a code: they only read who the person is (userinfo). Hashed; an hour each. */
export const signInTokens = ledger.table('sign_in_tokens', {
  hash: text('hash').primaryKey(),
  clientId: text('client_id').notNull(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  scope: text('scope').notNull(),
  /** Which secret the app had when it got this: a token ends when the app's secret changes. */
  clientSecretHash: text('client_secret_hash').notNull().default(''),
  expiresAt: ts('expires_at').notNull(),
}, (t) => [index('sign_in_tokens_expires_idx').on(t.expiresAt)]);

/** The key the ledger signs ID tokens with (ES256), made the first time it's needed. */
export const signingKeys = ledger.table('signing_keys', {
  kid: text('kid').primaryKey(),
  privateJwk: jsonb('private_jwk').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
