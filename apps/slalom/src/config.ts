import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROMOTIONS, APTURO, apturoLink } from '@apturo-timing/ledger-client';
import { MAIL_TRANSPORTS, type MailConfig } from '@apturo-timing/mail';
import { z } from 'zod';

/**
 * The slalom app's settings, from the environment (see docs/slalom-plan.md).
 *
 * SLALOM_MODE
 *   local    at the course: anyone who can reach the app on the LAN can use it, after typing
 *            their name. Listens on every network interface.
 *   network  on the internet; people sign in with Apturo: their account on the ledger, which
 *            signs them in with their passkeys. SLALOM_PUBLIC_URL is the app's own address,
 *            and LEDGER_KEY must be a key whose app address in the ledger's console (Connected
 *            apps) is that address, or the ledger's LEDGER_READ_TOKEN with READ_TOKEN_APP_URL
 *            set to it. Listens on 127.0.0.1 by default, behind an HTTPS proxy.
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
    /** Network mode: the app's own address, e.g. https://slalom.example.org (http only for localhost). People come back here after signing in. */
    SLALOM_PUBLIC_URL: z.url().optional(),
    /** Network mode: how long a sign-in lasts on a browser. */
    SESSION_DAYS: z.coerce.number().int().min(1).max(90).default(14),
    /** Network mode: which proxies to believe about the client's address (Express's trust proxy). */
    TRUST_PROXY: z.string().optional(),
    /** apturo: a quiet link to Apturo at the foot of emails (Apturo's hosting). */
    PROMOTION: z.enum(PROMOTIONS).default('none'),
    /**
     * How emails to paddlers (entered, withdrawn by the organisers, the start list) are sent:
     * log (development: written to the log and saved in MAIL_LOG_DIR), ses (Amazon SES) or smtp
     * (SMTP_URL). Only in network mode: a local app has no paddlers' addresses.
     */
    MAIL_TRANSPORT: z.enum(MAIL_TRANSPORTS).default('log'),
    /** The sender, e.g. "Wellington Canoe Club <slalom@example.org>". Required for ses and smtp. */
    MAIL_FROM: z.string().min(3).optional(),
    MAIL_LOG_DIR: z.string().default(join(tmpdir(), 'apturo-slalom-mail')),
    AWS_SES_REGION: z.string().optional(),
    /** Optional: without them, the normal AWS credential chain is used (e.g. a server role). */
    AWS_SES_ACCESS_KEY_ID: z.string().optional(),
    AWS_SES_SECRET_ACCESS_KEY: z.string().optional(),
    /** e.g. smtps://user:password@smtp.example.org:465 */
    SMTP_URL: z.url().optional(),
    /** Limits on how often the public pages, entering and downloads can be used (per address or person). off for tests only. */
    RATE_LIMITS: z.enum(['on', 'off']).default('on'),
    /** Who to ask about personal information (an email address or a web page), shown on the privacy page. */
    PRIVACY_CONTACT: z.string().trim().min(3).max(200).optional(),
    /** Your own privacy page instead of the app's built-in one. */
    PRIVACY_URL: z.url().optional(),
  })
  .refine((c) => c.SLALOM_MODE === 'local' || c.SLALOM_PUBLIC_URL, {
    message: 'SLALOM_PUBLIC_URL is required when SLALOM_MODE=network (e.g. https://slalom.example.org)', path: ['SLALOM_PUBLIC_URL'],
  })
  .refine((c) => !c.SLALOM_PUBLIC_URL || /^https:/.test(c.SLALOM_PUBLIC_URL) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(c.SLALOM_PUBLIC_URL), {
    message: 'SLALOM_PUBLIC_URL must use https (plain http only works for localhost)', path: ['SLALOM_PUBLIC_URL'],
  })
  .refine((c) => c.MAIL_TRANSPORT === 'log' || c.MAIL_FROM, {
    message: 'MAIL_FROM is required when MAIL_TRANSPORT is ses or smtp (e.g. "Club slalom <slalom@example.org>")', path: ['MAIL_FROM'],
  })
  .refine((c) => c.MAIL_TRANSPORT !== 'ses' || c.AWS_SES_REGION, { message: 'AWS_SES_REGION is required when MAIL_TRANSPORT=ses', path: ['AWS_SES_REGION'] })
  .refine((c) => c.MAIL_TRANSPORT !== 'smtp' || c.SMTP_URL, { message: 'SMTP_URL is required when MAIL_TRANSPORT=smtp', path: ['SMTP_URL'] })
  .refine((c) => c.SLALOM_MODE === 'local' || c.LEDGER_KEY, {
    message: 'LEDGER_KEY is required when SLALOM_MODE=network: the app signs people in with it', path: ['LEDGER_KEY'],
  })
  .transform((c) => ({
    ...c,
    LEDGER_URL: c.LEDGER_URL.replace(/\/+$/, ''),
    HOST: c.HOST ?? (c.SLALOM_MODE === 'local' ? '0.0.0.0' : '127.0.0.1'),
    SLALOM_PUBLIC_URL: c.SLALOM_PUBLIC_URL?.replace(/\/+$/, ''),
    /** The app's sign-in client id at the ledger: its read key's public part, or `read-token`. */
    SIGN_IN_CLIENT_ID: c.LEDGER_KEY ? (/^(ldr_[0-9a-f]{12})_/.exec(c.LEDGER_KEY)?.[1] ?? 'read-token') : null,
    TRUST_PROXY: c.TRUST_PROXY === undefined ? (c.SLALOM_MODE === 'network' ? 'loopback' : false) : c.TRUST_PROXY === 'true' ? true : c.TRUST_PROXY === 'false' ? false : /^\d+$/.test(c.TRUST_PROXY) ? Number(c.TRUST_PROXY) : c.TRUST_PROXY,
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

export function mailConfig(c: SlalomConfig): MailConfig {
  return {
    transport: c.MAIL_TRANSPORT,
    from: c.MAIL_FROM ?? 'Apturo Slalom <no-reply@localhost>',
    logDir: c.MAIL_LOG_DIR,
    ...(c.AWS_SES_REGION ? { ses: { region: c.AWS_SES_REGION, accessKeyId: c.AWS_SES_ACCESS_KEY_ID, secretAccessKey: c.AWS_SES_SECRET_ACCESS_KEY } } : {}),
    ...(c.SMTP_URL ? { smtpUrl: c.SMTP_URL } : {}),
    ...(c.PROMOTION === 'apturo' ? { promotion: { line: APTURO.line, url: apturoLink('email', 'slalom', 'slalom-kayaking') } } : {}),
  };
}
