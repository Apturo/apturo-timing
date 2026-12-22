import { sql } from 'drizzle-orm';
import { bigint, pgSchema, text, timestamp } from 'drizzle-orm/pg-core';

/** Everything the slalom app stores lives in its own schema, in its own database. */
export const slalom = pgSchema('slalom');

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * How far the app has read each ledger's impulses: the last seq it handled. On restart it asks
 * the ledger for everything after it, so nothing is missed or handled twice.
 */
export const ledgerCursors = slalom.table('ledger_cursors', {
  ledgerUrl: text('ledger_url').primaryKey(),
  lastSeq: bigint('last_seq', { mode: 'bigint' }).notNull().default(sql`0`),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
