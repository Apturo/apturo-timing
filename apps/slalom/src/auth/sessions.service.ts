import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { Request } from 'express';
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from 'jose';
import type { Person } from '../common/actor.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { LedgerLink } from '../ledger-link.js';
import { people, sessions, signInFlows } from '../db/schema.js';
import { lock, unlock } from './token-box.js';

export const SESSION_COOKIE = 'apturo_slalom';
export const FLOW_COOKIE = 'apturo_slalom_signin';
const FLOW_MS = 10 * 60_000;
/** The ledger's sign-in settings are read again after this long, so an upgraded ledger is noticed. */
const DISCOVERY_MS = 3_600_000;
const GIVE_UP_AGAIN_MS = 40_000;
/** Kept in place of the ledger's permission when signing in asked for it and didn't get it, so people aren't sent round to sign in again for nothing. */
const NOT_GIVEN = '';

const b64u = (b: Buffer) => b.toString('base64url');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** A cookie from a Cookie header. */
export function cookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()) || null; } catch { return null; }
    }
  }
  return null;
}

/** Why signing in didn't work, in words for the person. */
export class SignInProblem extends Error {}

/** What the ledger lets this app do for someone. */
export type LedgerScope = 'uploaders' | 'sites';
const LEDGER_SCOPES: LedgerScope[] = ['uploaders', 'sites'];

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; revocation_endpoint?: string; scopes_supported?: string[] }

/**
 * Sign in with Apturo (network mode): the app is an OpenID Connect client of its ledger. It
 * sends people to the ledger's authorize endpoint with PKCE, a state bound to this browser by a
 * short-lived cookie, and a nonce; swaps the code at the token endpoint with its read key as the
 * secret; checks the ID token's signature, issuer, audience and nonce; then keeps its own
 * session (a cookie whose token is only stored as a hash).
 *
 * For the organisers' side it also asks to look after the person's uploaders and change sites for them (the `uploaders` and
 * `sites` scopes, where the ledger has them), and keeps that permission locked with the cookie
 * (token-box.ts), with what it's for: `<token> uploaders sites`. Someone signing in on the public
 * side (to enter a race) isn't asked for any of that.
 */
@Injectable()
export class SessionsService {
  private readonly log = new Logger('SignIn');
  private discovered?: Promise<{ d: Discovery; keys: JWTVerifyGetKey }>;
  private discoveredAt = 0;

  constructor(@Inject(DB) private readonly db: Db, @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly ledger: LedgerLink) {}

  get secure(): boolean {
    return !!this.config.SLALOM_PUBLIC_URL?.startsWith('https:');
  }

  get callbackUrl(): string {
    return `${this.config.SLALOM_PUBLIC_URL}/auth/callback`;
  }

  private discovery() {
    if (Date.now() - this.discoveredAt > DISCOVERY_MS) this.discovered = undefined;
    if (!this.discovered) this.discoveredAt = Date.now();
    this.discovered ??= (async () => {
      const r = await fetch(`${this.config.LEDGER_URL}/v1/oauth/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new SignInProblem(r.status === 404 ? 'The ledger doesn\'t offer Sign in with Apturo: it must be in network mode.' : `The ledger answered ${r.status}.`);
      const d = await r.json() as Discovery;
      if (!d.issuer || !d.authorization_endpoint || !d.token_endpoint || !d.jwks_uri) throw new SignInProblem('The ledger\'s sign-in settings are incomplete.');
      return { d, keys: createRemoteJWKSet(new URL(d.jwks_uri)) };
    })().catch((e) => { this.discovered = undefined; throw e; });
    return this.discovered;
  }

  /** Start signing in: where to send the browser, and the cookie that ties the answer to it. */
  async begin(asked: string | undefined): Promise<{ url: string; cookie: string }> {
    const next = safeNext(asked);
    const { d } = await this.discovery();
    const state = b64u(randomBytes(24)), verifier = b64u(randomBytes(32)), nonce = b64u(randomBytes(16));
    await this.db.insert(signInFlows).values({ stateHash: sha256(state), verifier, nonce, next });
    await this.db.delete(signInFlows).where(lt(signInFlows.createdAt, new Date(Date.now() - FLOW_MS)));
    const u = new URL(d.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code', client_id: this.config.SIGN_IN_CLIENT_ID!, redirect_uri: this.callbackUrl,
      scope: ['openid', 'profile', 'email', ...(publicPlace(next) ? [] : LEDGER_SCOPES.filter((s) => d.scopes_supported?.includes(s)))].join(' '),
      state, nonce, code_challenge: b64u(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
    }).toString();
    return { url: u.toString(), cookie: `${FLOW_COOKIE}=${state}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=600${this.secure ? '; Secure' : ''}` };
  }

  /** The ledger sent the browser back: check it, and sign the person in. Returns the session cookie and where to go. */
  async finish(q: Record<string, unknown>, flowCookie: string | null): Promise<{ cookie: string; next: string }> {
    const state = typeof q['state'] === 'string' ? q['state'] : '';
    // The state must be the one this browser was given (login CSRF), and used once.
    if (!state || !flowCookie || state !== flowCookie) throw new SignInProblem('This sign-in wasn\'t started on this browser, or it took too long. Try again.');
    const [flow] = await this.db.delete(signInFlows)
      .where(and(eq(signInFlows.stateHash, sha256(state)), gt(signInFlows.createdAt, new Date(Date.now() - FLOW_MS)))).returning();
    if (!flow) throw new SignInProblem('This sign-in has expired or was already used. Try again.');
    if (typeof q['error'] === 'string') throw new SignInProblem(typeof q['error_description'] === 'string' ? q['error_description'] : `The ledger said ${q['error']}.`);
    const { d, keys } = await this.discovery();
    if (q['iss'] !== undefined && q['iss'] !== d.issuer) throw new SignInProblem('The answer came from a different ledger.');
    const code = typeof q['code'] === 'string' ? q['code'] : '';
    if (!code) throw new SignInProblem('The ledger didn\'t send a code.');
    const r = await fetch(d.token_endpoint, {
      method: 'POST',
      headers: this.clientHeaders(),
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.callbackUrl, code_verifier: flow.verifier }),
      signal: AbortSignal.timeout(10_000),
    });
    const tok = await r.json().catch(() => ({})) as { id_token?: string; access_token?: string; scope?: string; error?: string; error_description?: string };
    if (!r.ok || !tok.id_token) {
      this.log.warn(`Token endpoint answered ${r.status}: ${tok.error ?? ''} ${tok.error_description ?? ''}`);
      throw new SignInProblem(r.status === 401
        ? 'The ledger doesn\'t recognise this app. Its key may have been revoked, or its address in the ledger\'s Connected apps isn\'t this app\'s.'
        : 'The ledger refused the sign-in. Try again.');
    }
    const { payload: c } = await jwtVerify(tok.id_token, keys, { issuer: d.issuer, audience: this.config.SIGN_IN_CLIENT_ID!, algorithms: ['ES256'] })
      .catch(() => { throw new SignInProblem('The ledger\'s answer couldn\'t be checked. Try again.'); });
    if (c['nonce'] !== flow.nonce || typeof c.sub !== 'string') throw new SignInProblem('The ledger\'s answer doesn\'t belong to this sign-in. Try again.');
    const name = typeof c['name'] === 'string' && c['name'].trim() ? c['name'].trim().slice(0, 60) : 'Someone';
    const email = typeof c['email'] === 'string' ? c['email'] : null;
    const operator = c['apturo_role'] === 'admin';
    const [p] = await this.db.insert(people).values({ ledgerSub: c.sub, name, email, operator })
      .onConflictDoUpdate({ target: people.ledgerSub, set: { name, email, operator, lastSignInAt: new Date() } }).returning();
    const token = b64u(randomBytes(32));
    const days = this.config.SESSION_DAYS;
    const tokenHash = sha256(token);
    const given = LEDGER_SCOPES.filter((s) => tok.scope?.split(' ').includes(s));
    const ledgerToken = tok.access_token && given.length ? lock([tok.access_token, ...given].join(' '), token, tokenHash) : publicPlace(flow.next) ? null : NOT_GIVEN;
    await this.db.insert(sessions).values({ personId: p!.id, tokenHash, ledgerToken, expiresAt: new Date(Date.now() + days * 86_400_000) });
    await this.db.delete(sessions).where(lt(sessions.expiresAt, new Date(Date.now() - 86_400_000)));
    return { cookie: `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86_400}${this.secure ? '; Secure' : ''}`, next: flow.next };
  }

  /** The signed-in person on this request, if any. */
  async fromRequest(req: Request): Promise<{ person: Person; sessionId: string } | null> {
    const token = cookie(req.headers.cookie, SESSION_COOKIE);
    if (!token) return null;
    const [row] = await this.db.select({ s: sessions, p: people }).from(sessions).innerJoin(people, eq(people.id, sessions.personId))
      .where(and(eq(sessions.tokenHash, sha256(token)), isNull(sessions.endedAt), gt(sessions.expiresAt, new Date())));
    if (!row) return null;
    return { person: { id: row.p.id, name: row.p.name, email: row.p.email, operator: row.p.operator }, sessionId: row.s.id };
  }

  /** The ledger's permission to do things for the person on this request, if this sign-in has one. */
  async ledgerToken(req: Request): Promise<string | null> {
    const p = await this.permission(req);
    return typeof p === 'object' ? p.token : null;
  }

  /** That permission for uploaders or sites, or why there isn't one: signing in again would get it, or the ledger doesn't give it to this app. */
  async ledgerAccess(req: Request, need: LedgerScope): Promise<{ token: string } | 'sign-in' | 'not-given'> {
    const p = await this.permission(req);
    if (typeof p === 'string' || p.scopes?.includes(need)) return p;
    // Signed in before the app asked for sites: that sign-in is good for uploaders only.
    if (!p.scopes) return need === 'uploaders' ? p : 'sign-in';
    return 'not-given';
  }

  private async permission(req: Request): Promise<{ token: string; scopes: string[] | null } | 'sign-in' | 'not-given'> {
    const token = cookie(req.headers.cookie, SESSION_COOKIE);
    if (!token) return 'sign-in';
    const hash = sha256(token);
    const [row] = await this.db.select({ locked: sessions.ledgerToken }).from(sessions)
      .where(and(eq(sessions.tokenHash, hash), isNull(sessions.endedAt), gt(sessions.expiresAt, new Date())));
    if (row?.locked === NOT_GIVEN) return 'not-given';
    const open = row?.locked ? unlock(row.locked, token, hash) : null;
    if (!open) return 'sign-in';
    const [ledgerToken, ...scopes] = open.split(' ');
    return { token: ledgerToken!, scopes: scopes.length ? scopes : null };
  }

  /** The ledger no longer accepts it: forget it, so the person is asked to sign in again. */
  async forgetLedgerToken(req: Request): Promise<void> {
    const token = cookie(req.headers.cookie, SESSION_COOKIE);
    if (token) await this.db.update(sessions).set({ ledgerToken: null }).where(eq(sessions.tokenHash, sha256(token)));
  }

  /** Sign out: this app forgets its permission from the ledger, and tells the ledger to end it. */
  async end(req: Request): Promise<void> {
    const s = await this.fromRequest(req);
    if (!s) return;
    const permission = await this.ledgerToken(req);
    await this.db.update(sessions).set({ endedAt: new Date(), ledgerToken: null }).where(eq(sessions.id, s.sessionId));
    if (permission) void this.giveUp(permission);
  }

  /**
   * Nobody waits for this: the app has already forgotten the token, and it runs out by itself.
   * Tried for a couple of minutes, as a hosted ledger may be asleep.
   */
  private async giveUp(accessToken: string, tries = 4): Promise<void> {
    try {
      const { d } = await this.discovery();
      if (!d.revocation_endpoint) return;
      const r = await fetch(d.revocation_endpoint, {
        method: 'POST', headers: this.clientHeaders(), body: new URLSearchParams({ token: accessToken }), signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) throw new Error(`the ledger answered ${r.status}`);
    } catch (e) {
      if (tries > 1) {
        this.ledger.wake();
        setTimeout(() => void this.giveUp(accessToken, tries - 1), GIVE_UP_AGAIN_MS).unref();
        return;
      }
      this.log.warn(`Couldn't tell the ledger someone signed out: ${(e as Error).message}`);
    }
  }

  /** How the app proves who it is to the ledger's token endpoints: its read key is its secret. */
  private clientHeaders(): Record<string, string> {
    return {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${encodeURIComponent(this.config.SIGN_IN_CLIENT_ID!)}:${encodeURIComponent(this.config.LEDGER_KEY!)}`).toString('base64')}`,
    };
  }

  clearCookie(): string {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${this.secure ? '; Secure' : ''}`;
  }
}

/** Only somewhere on this app: a path, never another site (`//evil`, `https:`). */
export function safeNext(next: string | undefined): string {
  // Not said: they've made an account from an emailed link, perhaps on another device. Most people are here to enter a race.
  if (!next) return '/#/events';
  if (next.length > 500 || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return '/';
  return next;
}

/** The public side (events, entering, your paddlers): signing in there asks the ledger for nothing but who they are. */
const publicPlace = (next: string): boolean => /^\/#\/(e\/|judge\/|(events|paddlers|privacy)$)/.test(next);
