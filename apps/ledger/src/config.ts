import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APTURO, apturoLink, PROMOTIONS } from '@apturo-timing/ledger-client';
import { MAIL_TRANSPORTS, type MailConfig } from '@apturo-timing/mail';
import { AppUrl } from '@apturo-timing/race-sheet';
import { z } from 'zod';

/**
 * LEDGER_MODE (see docs/security-plan.md):
 *   local    at the course: anyone who can reach the ledger on the LAN can use
 *            it, after typing their name. Listens on every network interface.
 *   network  on the internet. People sign in with passkeys; PUBLIC_URL is the
 *            address they use (passkeys are tied to its host name). Listens on
 *            127.0.0.1 by default, behind an HTTPS proxy. LEDGER_ADMIN_TOKEN,
 *            if set, also works as a bearer token for scripts.
 * Posting impulses always needs a uploader key, in both modes.
 */
const Schema = z
  .object({
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    /**
     * Most connections to Postgres at once. Two are held for live updates (LISTEN), so at
     * least 3. Lower it on a small database server shared with other apps.
     */
    DATABASE_POOL_MAX: z.coerce.number().int().min(3).max(100).default(10),
    PORT: z.coerce.number().int().min(0).max(65535).default(3100),
    /** Defaults to 0.0.0.0 in local mode and 127.0.0.1 in network mode. */
    HOST: z.string().optional(),
    LEDGER_MODE: z.enum(['local', 'network']).default('local'),
    LEDGER_ADMIN_TOKEN: z.string().min(24, 'LEDGER_ADMIN_TOKEN must be at least 24 characters').optional(),
    /**
     * A read-only token for every uploader's impulses, for an app run alongside this ledger by the
     * same people (Apturo sets it for its hosted slalom app, so nobody has to make a key).
     * Read keys made in the console do the same for chosen uploaders.
     */
    LEDGER_READ_TOKEN: z.string().min(24, 'LEDGER_READ_TOKEN must be at least 24 characters').optional(),
    /**
     * The address of the app using LEDGER_READ_TOKEN (e.g. https://slalom.apturo.app), to let it
     * sign people in with this ledger (network mode): its client id is `read-token` and its secret
     * LEDGER_READ_TOKEN. Read keys made in the console can have an app address too.
     */
    READ_TOKEN_APP_URL: AppUrl.optional(),
    /** Network mode: the address people use, e.g. https://wellington.apturo.app (http only for localhost). */
    PUBLIC_URL: z.url().optional(),
    /**
     * Network mode: can anyone make an account from the sign-in page (open, as
     * on hosted Apturo), or only by invitation (invite, the default)?
     */
    SIGNUP: z.enum(['open', 'invite']).default('invite'),
    /**
     * Per-person limits in network mode, to keep mistakes and abuse bounded.
     * Operators and the admin token aren't limited. 0 means no limit.
     */
    LIMIT_UPLOADERS: z.coerce.number().int().min(0).default(20),
    LIMIT_EVENTS_PER_MONTH: z.coerce.number().int().min(0).default(50),
    LIMIT_ORGANISATIONS: z.coerce.number().int().min(0).default(20),
    LIMIT_INVITES_PER_DAY: z.coerce.number().int().min(0).default(200),
    /** Shown when people create a passkey, and in page titles. */
    SITE_NAME: z.string().min(1).max(80).default('Race timing'),
    /** Which build this is (e.g. its commit), shown in /v1/info so a deploy can check it's running. */
    LEDGER_RELEASE: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
    /** apturo: a quiet link to Apturo in emails and on the console's sign-in and events pages (Apturo's hosting). */
    PROMOTION: z.enum(PROMOTIONS).default('none'),
    /**
     * How invites and recovery links are emailed: log (development: written to
     * the log and saved in MAIL_LOG_DIR), ses (Amazon SES) or smtp (SMTP_URL).
     */
    MAIL_TRANSPORT: z.enum(MAIL_TRANSPORTS).default('log'),
    /** The sender, e.g. "Wellington Canoe Club <timing@example.org>". Required for ses and smtp. */
    MAIL_FROM: z.string().min(3).optional(),
    MAIL_LOG_DIR: z.string().default(join(tmpdir(), 'apturo-timing-mail')),
    AWS_SES_REGION: z.string().optional(),
    /** Optional: without them, the normal AWS credential chain is used (e.g. a server role). */
    AWS_SES_ACCESS_KEY_ID: z.string().optional(),
    AWS_SES_SECRET_ACCESS_KEY: z.string().optional(),
    /** e.g. smtps://user:password@smtp.example.org:465 */
    SMTP_URL: z.url().optional(),
    /**
     * Which proxies to believe about the client's address (X-Forwarded-For), for
     * rate limits and the audit log. Defaults to "loopback" in network mode (an
     * HTTPS proxy such as Caddy on the same machine) and to none in local mode.
     * Takes Express's values: true, false, a hop count, or addresses/subnets.
     */
    TRUST_PROXY: z.string().optional(),
    /** Limits on sign-in, invite and recovery attempts. "off" only for tests. */
    RATE_LIMITS: z.enum(['on', 'off']).default('on'),
    /** Where rate-limit counts live: postgres (shared by every ledger process) or memory (this process only). */
    RATE_LIMIT_STORE: z.enum(['postgres', 'memory']).default('postgres'),
    /** How long audit-log entries (which hold emails and sign-in addresses) are kept. At least 30 days. */
    AUDIT_KEEP_DAYS: z.coerce.number().int().min(30).default(400),
    /**
     * How long raw impulses are kept. Each night, events with no activity for this
     * long are archived (start, finish and elapsed times kept), then impulses this
     * old that no open event can use are removed. At least 30 days.
     */
    IMPULSE_KEEP_DAYS: z.coerce.number().int().min(30).default(90),
    /** Who to contact about privacy: an email address or a web address, shown on the privacy page. */
    PRIVACY_CONTACT: z.string().trim().min(3).max(200).optional(),
    /** Your own terms of use and privacy pages, instead of the built-in ones. */
    TERMS_URL: z.url().optional(),
    PRIVACY_URL: z.url().optional(),
    /** Turns on GET /metrics (Prometheus text), for scrapers that send it as a bearer token. */
    METRICS_TOKEN: z.string().min(24, 'METRICS_TOKEN must be at least 24 characters').optional(),
    LEDGER_MIGRATE: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    /** Folder holding the built console web page; defaults to apps/ledger-console/dist in this repo. 'none' to turn it off. */
    LEDGER_CONSOLE_DIR: z.string().optional(),
  })
  .refine((c) => c.LEDGER_MODE === 'local' || c.PUBLIC_URL, {
    message: 'PUBLIC_URL is required when LEDGER_MODE=network (e.g. https://timing.example.org)',
    path: ['PUBLIC_URL'],
  })
  .refine((c) => !c.PUBLIC_URL || /^https:/.test(c.PUBLIC_URL) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(c.PUBLIC_URL), {
    message: 'PUBLIC_URL must use https (plain http only works for localhost)',
    path: ['PUBLIC_URL'],
  })
  .refine((c) => !c.READ_TOKEN_APP_URL || c.LEDGER_READ_TOKEN, {
    message: 'READ_TOKEN_APP_URL needs LEDGER_READ_TOKEN: the app signs in with that token',
    path: ['READ_TOKEN_APP_URL'],
  })
  .refine((c) => c.MAIL_TRANSPORT === 'log' || c.MAIL_FROM, {
    message: 'MAIL_FROM is required when MAIL_TRANSPORT is ses or smtp (e.g. "Club timing <timing@example.org>")',
    path: ['MAIL_FROM'],
  })
  .refine((c) => c.MAIL_TRANSPORT !== 'ses' || c.AWS_SES_REGION, { message: 'AWS_SES_REGION is required when MAIL_TRANSPORT=ses', path: ['AWS_SES_REGION'] })
  .refine((c) => c.MAIL_TRANSPORT !== 'ses' || !c.AWS_SES_ACCESS_KEY_ID === !c.AWS_SES_SECRET_ACCESS_KEY, {
    message: 'Set both AWS_SES_ACCESS_KEY_ID and AWS_SES_SECRET_ACCESS_KEY, or neither (to use the AWS credential chain)',
    path: ['AWS_SES_ACCESS_KEY_ID'],
  })
  .refine((c) => c.MAIL_TRANSPORT !== 'smtp' || c.SMTP_URL, { message: 'SMTP_URL is required when MAIL_TRANSPORT=smtp', path: ['SMTP_URL'] })
  .transform((c) => ({
    ...c,
    HOST: c.HOST ?? (c.LEDGER_MODE === 'local' ? '0.0.0.0' : '127.0.0.1'),
    TRUST_PROXY: trustProxy(c.TRUST_PROXY ?? (c.LEDGER_MODE === 'network' ? 'loopback' : 'false')),
  }));

function trustProxy(v: string): boolean | number | string {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

export type LedgerConfig = z.output<typeof Schema>;
export const LEDGER_CONFIG = Symbol('LEDGER_CONFIG');

export function loadConfig(env: Record<string, string | undefined> = process.env): LedgerConfig {
  const r = Schema.safeParse(env);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  ${i.path.join('.') || 'config'}: ${i.message}`);
    throw new Error(`Invalid ledger configuration:\n${lines.join('\n')}`);
  }
  return r.data;
}

export function mailConfig(c: LedgerConfig): MailConfig {
  return {
    transport: c.MAIL_TRANSPORT,
    from: c.MAIL_FROM ?? `${c.SITE_NAME} <no-reply@localhost>`,
    logDir: c.MAIL_LOG_DIR,
    ...(c.AWS_SES_REGION ? { ses: { region: c.AWS_SES_REGION, accessKeyId: c.AWS_SES_ACCESS_KEY_ID, secretAccessKey: c.AWS_SES_SECRET_ACCESS_KEY } } : {}),
    ...(c.SMTP_URL ? { smtpUrl: c.SMTP_URL } : {}),
    ...(c.PROMOTION === 'apturo' ? { promotion: { line: APTURO.line, url: apturoLink('email') } } : {}),
  };
}
