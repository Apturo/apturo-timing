import { sql } from 'drizzle-orm';
import { bigint, bigserial, boolean, customType, index, jsonb, pgSchema, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/** People and their sign-in, for network mode. */
export const auth = pgSchema('auth');

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (v) => Buffer.from(v),
  fromDriver: (v) => new Uint8Array(v),
});

export const ROLES = ['admin', 'user'] as const;
type Role = (typeof ROLES)[number];

export const users = auth.table('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  displayName: text('display_name').notNull(),
  email: text('email').notNull(),
  /** admin (an operator): manages people, can open and change everything. user: runs the events they lead or are invited to. */
  role: text('role').$type<Role>().notNull().default('user'),
  createdAt: ts('created_at').notNull().defaultNow(),
  disabledAt: ts('disabled_at'),
  /**
   * Set when someone deleted their account: their email and passkeys are gone
   * and it can't be restored. The name stays on the changes they made.
   */
  deletedAt: ts('deleted_at'),
}, (t) => [uniqueIndex('users_email_idx').on(sql`lower(${t.email})`)]);

/** WebAuthn credentials. A user can have several (phone, laptop, security key). */
export const passkeys = auth.table('passkeys', {
  /** Credential id, base64url. */
  id: text('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  publicKey: bytea('public_key').notNull(),
  counter: bigint('counter', { mode: 'number' }).notNull().default(0),
  transports: text('transports').array().notNull().default(sql`'{}'::text[]`),
  /** singleDevice or multiDevice (synced, e.g. iCloud Keychain or Google Password Manager). */
  deviceType: text('device_type').notNull(),
  backedUp: boolean('backed_up').notNull().default(false),
  /** A name the user gives it, e.g. "Phone". */
  name: text('name').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastUsedAt: ts('last_used_at'),
}, (t) => [index('passkeys_user_idx').on(t.userId)]);

/** Signed-in browsers. Only a hash of each session token is stored. */
export const sessions = auth.table('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  userAgent: text('user_agent'),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
}, (t) => [index('sessions_user_idx').on(t.userId)]);

export const LINK_KINDS = ['setup', 'invite', 'recovery', 'signup'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/**
 * One-time links: the first-start setup link, invites and sign-ups (a new
 * account for `email`) and recovery (a new passkey for `userId`). Only a hash of each
 * link's token is stored.
 */
export const links = auth.table('links', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').$type<LinkKind>().notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  /** The account it's for (recovery), if any. */
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  email: text('email'),
  /** Sign-up: the name the person gave. */
  displayName: text('display_name'),
  /** The role a new account gets. */
  role: text('role').$type<Role>(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  /** The connected app they were signing in to when they asked for it (its client id), so they end up back there. */
  appClientId: text('app_client_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  revokedAt: ts('revoked_at'),
});

/** WebAuthn challenges waiting for the browser's answer. Deleted when used; they expire after 5 minutes. */
export const challenges = auth.table('challenges', {
  id: uuid('id').primaryKey().defaultRandom(),
  challenge: text('challenge').notNull(),
  purpose: text('purpose').$type<'register' | 'login'>().notNull(),
  /** For registration: who the passkey is for, and how the account is made. */
  data: jsonb('data').$type<Record<string, unknown>>(),
  expiresAt: ts('expires_at').notNull(),
});

/**
 * Append-only record of security events: sign-ins, invites, role changes,
 * removals, Timy keys, people on events (see the auth_audit_append_only migration).
 */
export const audit = auth.table('audit', {
  id: bigserial('id', { mode: 'bigint' }).primaryKey(),
  at: ts('at').notNull().defaultNow(),
  /** e.g. signin, invite.sent, user.role, key.created. */
  kind: text('kind').notNull(),
  /** Who did it: a person (id and name at the time), "admin token", or null for someone not signed in. */
  actorId: uuid('actor_id'),
  actorName: text('actor_name'),
  /** What it was done to, in words, e.g. "jo@example.org" or "Timy A". */
  subject: text('subject'),
  detail: jsonb('detail').$type<Record<string, unknown>>(),
  ip: text('ip'),
  userAgent: text('user_agent'),
}, (t) => [index('audit_at_idx').on(t.at)]);
