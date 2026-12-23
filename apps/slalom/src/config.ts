import { z } from 'zod';

/**
 * The slalom app's settings, from the environment (see docs/slalom-plan.md).
 *
 * SLALOM_MODE
 *   local    at the course: anyone who can reach the app on the LAN can use it, after typing
 *            their name. Listens on every network interface.
 *   network  on the internet; people sign in with Apturo (a later step). Listens on 127.0.0.1
 *            by default, behind an HTTPS proxy.
 *
 * LEDGER_URL is the ledger it reads impulses from: Apturo's online one, a club's own, or one on
 * the same laptop. LEDGER_KEY is a read-only key made under Connected apps in that ledger's
 * console (or its LEDGER_READ_TOKEN); a ledger in local mode needs none.
 */
const Schema = z
  .object({
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(100).default(10),
    PORT: z.coerce.number().int().min(0).max(65535).default(3200),
    /** Defaults to 0.0.0.0 in local mode and 127.0.0.1 in network mode. */
    HOST: z.string().optional(),
    SLALOM_MODE: z.enum(['local', 'network']).default('local'),
    /** Apply database migrations when starting (default), or leave them to `pnpm db:migrate`. */
    SLALOM_MIGRATE: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    /** Which build is running, shown in /v1/info. */
    SLALOM_RELEASE: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
    /** Folder holding the built run sheet web page; defaults to apps/slalom-web/dist in this repo. 'none' to turn it off. */
    SLALOM_WEB_DIR: z.string().optional(),
    LEDGER_URL: z.url({ message: 'LEDGER_URL must be the ledger\'s address, e.g. https://ledger.apturo.app or http://localhost:3100' }),
    LEDGER_KEY: z.string().min(24, 'LEDGER_KEY must be a read-only key (ldr_...) or the ledger\'s LEDGER_READ_TOKEN').optional(),
  })
  .transform((c) => ({
    ...c,
    LEDGER_URL: c.LEDGER_URL.replace(/\/+$/, ''),
    HOST: c.HOST ?? (c.SLALOM_MODE === 'local' ? '0.0.0.0' : '127.0.0.1'),
  }));

export type SlalomConfig = z.output<typeof Schema>;
export const SLALOM_CONFIG = Symbol('SLALOM_CONFIG');

export function loadConfig(env: Record<string, string | undefined> = process.env): SlalomConfig {
  const r = Schema.safeParse(env);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  ${i.path.join('.') || 'config'}: ${i.message}`);
    throw new Error(`Invalid slalom app configuration:\n${lines.join('\n')}`);
  }
  return r.data;
}
