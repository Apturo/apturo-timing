import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AuthService, type User } from '@apturo-timing/auth';
import { and, asc, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import { exportJWK, generateKeyPair, importJWK, type JWK, SignJWT } from 'jose';
import { readKeyPrefix, sameHash, sameSecret, sha256 } from '../auth/keys.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { readKeys, signingKeys, signInRequests, signInTokens, users } from '../db/schema.js';

/** How long someone has to sign in on the console once an app sends them. */
export const REQUEST_MS = 10 * 60_000;
/** How long the app has to swap the code for who they are. */
export const CODE_MS = 2 * 60_000;
/** Access tokens that only read who the person is. */
export const TOKEN_SECONDS = 3600;
/** ID tokens are read once, straight away. */
const ID_TOKEN_SECONDS = 600;

/**
 * Access tokens that also look after the person's uploaders, or sites, for them (AppScope): as
 * long as a sign-in to the slalom app. The app gives it up when they sign out of it.
 */
export const UPLOADERS_TOKEN_SECONDS = 14 * 86_400;

export const SCOPES = ['openid', 'profile', 'email', 'uploaders', 'sites'] as const;
/** What an app may do for someone, beyond knowing who they are. Only for apps an operator allowed to. */
export type AppScope = 'uploaders' | 'sites';
const APP_SCOPES: readonly string[] = ['uploaders', 'sites'] satisfies AppScope[];
const actsFor = (scope: string) => scope.split(' ').some((s) => APP_SCOPES.includes(s));

/** A connected app that may sign people in: a read key with an app address, or the app using LEDGER_READ_TOKEN. */
export interface SignInClient {
  id: string;
  name: string;
  redirectUri: string;
  /** Whether the app may look after uploaders, and change sites, for the people signed in to it. */
  uploaders: boolean;
  /** Changes when the app's secret does. */
  secretHash: string;
  /** Whether this is the app's secret: the whole read key, or LEDGER_READ_TOKEN. */
  check(secret: string): boolean;
}

export interface ConnectedApp { name: string; url: string }

/** A refusal in OAuth's words (RFC 6749): `error` is the code, the message is for people. */
export class OAuthError extends Error {
  constructor(readonly error: string, message: string, readonly status = 400) {
    super(message);
  }
}

const b64u = (b: Buffer) => b.toString('base64url');

/**
 * Sign in with Apturo: the ledger as an OpenID Connect provider for connected apps (the slalom
 * app), so they use the same accounts and passkeys. Authorization code flow with PKCE (S256)
 * only; the app is a confidential client whose secret is its read key. Apps are sent to the
 * console to sign in, which approves them straight away: they were connected by an operator.
 *
 * ID tokens are signed with ES256. The signing key lives in the database: an app only accepts
 * ID tokens it got itself from the token endpoint, with its secret, over https, so the key
 * leaking wouldn't let anyone sign in to it; the signature is there for apps that check it.
 */
@Injectable()
export class OidcService {
  private key?: Promise<{ kid: string; privateKey: CryptoKey; publicJwk: JWK }>;

  constructor(@Inject(DB) private readonly db: Db, @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig, private readonly auth: AuthService) {}

  /** The issuer: everything lives under /v1/oauth, the only paths a hosted ledger sends to the server. */
  get issuer(): string {
    return `${this.auth.origin}/v1/oauth`;
  }

  discovery() {
    const i = this.issuer;
    return {
      issuer: i,
      authorization_endpoint: `${i}/authorize`,
      token_endpoint: `${i}/token`,
      userinfo_endpoint: `${i}/userinfo`,
      jwks_uri: `${i}/jwks`,
      revocation_endpoint: `${i}/revoke`,
      scopes_supported: [...SCOPES],
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['ES256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      code_challenge_methods_supported: ['S256'],
      claims_supported: ['sub', 'name', 'email', 'email_verified', 'apturo_role', 'iss', 'aud', 'exp', 'iat', 'auth_time', 'nonce'],
      authorization_response_iss_parameter_supported: true,
    };
  }

  // ---------- clients ----------

  async client(id: string): Promise<SignInClient | null> {
    if (id === 'read-token') {
      const token = this.config.LEDGER_READ_TOKEN, url = this.config.READ_TOKEN_APP_URL;
      if (!token || !url) return null;
      return { id, name: 'Apturo Slalom', redirectUri: `${url}/auth/callback`, uploaders: true, secretHash: sha256(token), check: (s) => sameSecret(s, token) };
    }
    const m = /^ldr_([0-9a-f]{12})$/.exec(id);
    if (!m) return null;
    const [k] = await this.db.select().from(readKeys).where(and(eq(readKeys.prefix, m[1]!), isNull(readKeys.revokedAt)));
    if (!k?.appUrl) return null;
    return { id, name: k.name, redirectUri: `${k.appUrl}/auth/callback`, uploaders: k.manageUploaders, secretHash: k.hash, check: (s) => readKeyPrefix(s) === k.prefix && sameHash(k.hash, sha256(s)) };
  }

  // ---------- the authorization endpoint ----------

  /**
   * Check an app's request. A bad client or return address is shown on the ledger (never sent
   * anywhere); anything else goes back to the app as an error. Returns the request's id, for
   * the console's sign-in page.
   */
  async begin(q: Record<string, unknown>): Promise<{ ok: true; id: string } | { ok: false; redirect?: string; message: string }> {
    const str = (k: string, max = 500) => (typeof q[k] === 'string' && (q[k] as string).length <= max ? q[k] as string : undefined);
    const clientId = str('client_id', 100), redirectUri = str('redirect_uri', 300);
    const client = clientId ? await this.client(clientId) : null;
    if (!client) return { ok: false, message: 'This app isn\'t connected to this ledger, or its connection was revoked. Tell whoever runs it.' };
    if (redirectUri !== client.redirectUri) return { ok: false, message: 'This app asked to send you back somewhere it isn\'t allowed to. Tell whoever runs it.' };
    const state = str('state'), nonce = str('nonce');
    const back = (error: string, description: string) => ({ ok: false as const, message: description, redirect: this.answer(redirectUri, { error, error_description: description, state }) });
    if (q['response_type'] !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported');
    const scopes = (str('scope') ?? '').split(' ').filter(Boolean);
    if (!scopes.includes('openid')) return back('invalid_scope', 'The scope must include openid');
    if (scopes.some((s) => !(SCOPES as readonly string[]).includes(s))) return back('invalid_scope', `Supported scopes: ${SCOPES.join(' ')}`);
    const challenge = str('code_challenge', 128);
    if (q['code_challenge_method'] !== 'S256' || !challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) return back('invalid_request', 'PKCE with code_challenge_method=S256 is required');
    if (q['prompt'] === 'none') return back('login_required', 'Signing in needs the person');
    // An app that wasn't given it still signs people in, just without it: the token's scope says so.
    const granted = [...new Set(scopes)].filter((s) => !APP_SCOPES.includes(s) || client.uploaders);
    const [row] = await this.db.insert(signInRequests).values({
      clientId: client.id, redirectUri, scope: granted.join(' '), state: state ?? null, nonce: nonce ?? null, codeChallenge: challenge,
    }).returning({ id: signInRequests.id });
    return { ok: true, id: row!.id };
  }

  /** What the console's sign-in page says: which app is asking. Null once it's expired or used. */
  async pending(id: string): Promise<{ app: string; appUrl: string; uploaders: boolean; sites: boolean } | null> {
    const r = await this.live(id);
    if (!r) return null;
    const c = await this.client(r.clientId);
    return c ? { app: c.name, appUrl: new URL(c.redirectUri).origin, uploaders: r.scope.split(' ').includes('uploaders'), sites: r.scope.split(' ').includes('sites') } : null;
  }

  /**
   * The app behind a sign-in request, however old: someone making an account on the way gets an
   * email link, which takes longer than the request lasts. Null if there was never such a request.
   */
  async requestClientId(id: string | undefined): Promise<string | null> {
    if (!id) return null;
    const [r] = await this.db.select({ clientId: signInRequests.clientId }).from(signInRequests).where(eq(signInRequests.id, id));
    return r?.clientId ?? null;
  }

  /** A connected app's name and address, or null once it's no longer connected. */
  async app(clientId: string | null): Promise<ConnectedApp | null> {
    const c = clientId ? await this.client(clientId) : null;
    return c ? { name: c.name, url: new URL(c.redirectUri).origin } : null;
  }

  /** The connected apps people can open (those with an address), one per address. */
  async apps(): Promise<ConnectedApp[]> {
    const keys = await this.db.select({ name: readKeys.name, url: readKeys.appUrl }).from(readKeys)
      .where(and(isNull(readKeys.revokedAt), isNotNull(readKeys.appUrl))).orderBy(asc(readKeys.createdAt));
    const all = [await this.app('read-token'), ...keys.map((k) => ({ name: k.name, url: k.url! }))].filter((a): a is ConnectedApp => !!a);
    return all.filter((a, i) => all.findIndex((x) => x.url === a.url) === i);
  }

  private async live(id: string) {
    const [r] = await this.db.select().from(signInRequests)
      .where(and(eq(signInRequests.id, id), isNull(signInRequests.approvedAt), gt(signInRequests.createdAt, new Date(Date.now() - REQUEST_MS))));
    return r ?? null;
  }

  /** The signed-in person goes back to the app with a one-time code. Returns where to send them. */
  async approve(id: string, user: User): Promise<string> {
    const r = await this.live(id);
    const client = r && await this.client(r.clientId);
    if (!r || !client) throw new OAuthError('expired', 'This sign-in has expired. Go back to the app and sign in again.', 410);
    const code = b64u(randomBytes(32));
    const done = await this.db.update(signInRequests).set({ userId: user.id, codeHash: sha256(code), approvedAt: new Date() })
      .where(and(eq(signInRequests.id, id), isNull(signInRequests.approvedAt))).returning({ id: signInRequests.id });
    if (!done.length) throw new OAuthError('expired', 'This sign-in has already been used. Go back to the app and sign in again.', 410);
    await this.auth.audit.record({ kind: 'sign-in.app', subject: client.name, detail: { clientId: client.id } });
    return this.answer(r.redirectUri, { code, state: r.state ?? undefined });
  }

  private answer(redirectUri: string, params: Record<string, string | undefined>): string {
    const u = new URL(redirectUri);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
    u.searchParams.set('iss', this.issuer);
    return u.toString();
  }

  // ---------- the token endpoint ----------

  /** The app calling, by its id and secret. */
  private async authenticate(body: Record<string, unknown>, basic: { id: string; secret: string } | null): Promise<SignInClient> {
    const str = (k: string) => (typeof body[k] === 'string' ? body[k] as string : undefined);
    const clientId = basic?.id ?? str('client_id'), secret = basic?.secret ?? str('client_secret');
    const client = clientId ? await this.client(clientId) : null;
    if (!client || !secret || !client.check(secret)) throw new OAuthError('invalid_client', 'Unknown app or wrong secret', 401);
    return client;
  }

  /** Swap a code for an ID token (who the person is) and an access token for userinfo. */
  async token(body: Record<string, unknown>, basic: { id: string; secret: string } | null) {
    const str = (k: string) => (typeof body[k] === 'string' ? body[k] as string : undefined);
    const client = await this.authenticate(body, basic);
    if (str('grant_type') !== 'authorization_code') throw new OAuthError('unsupported_grant_type', 'Only authorization_code is supported');
    const code = str('code'), verifier = str('code_verifier');
    if (!code || code.length > 100) throw new OAuthError('invalid_grant', 'The code is missing');
    // A code works once, for the app it was given to, within two minutes.
    const [r] = await this.db.update(signInRequests).set({ usedAt: new Date() })
      .where(and(eq(signInRequests.codeHash, sha256(code)), isNull(signInRequests.usedAt), gt(signInRequests.approvedAt, new Date(Date.now() - CODE_MS))))
      .returning();
    if (!r || r.clientId !== client.id || !r.userId) throw new OAuthError('invalid_grant', 'The code is wrong, used or expired');
    if (str('redirect_uri') !== r.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri doesn\'t match');
    if (!verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || b64u(createHash('sha256').update(verifier).digest()) !== r.codeChallenge) {
      throw new OAuthError('invalid_grant', 'The code_verifier doesn\'t match');
    }
    const [u] = await this.db.select().from(users).where(eq(users.id, r.userId));
    if (!u || (u.disabledAt || u.deletedAt)) throw new OAuthError('invalid_grant', 'This account can no longer sign in');
    const access = `ato_${b64u(randomBytes(32))}`;
    const seconds = actsFor(r.scope) ? UPLOADERS_TOKEN_SECONDS : TOKEN_SECONDS;
    await this.db.insert(signInTokens).values({ hash: sha256(access), clientId: client.id, userId: u.id, scope: r.scope, clientSecretHash: client.secretHash, expiresAt: new Date(Date.now() + seconds * 1000) });
    const claims = this.claims(u, r.scope);
    const { kid, privateKey } = await this.signingKey();
    const idToken = await new SignJWT({ ...claims, ...(r.nonce ? { nonce: r.nonce } : {}), auth_time: Math.floor((r.approvedAt ?? new Date()).getTime() / 1000) })
      .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
      .setIssuer(this.issuer).setAudience(client.id).setSubject(u.id).setIssuedAt().setExpirationTime(`${ID_TOKEN_SECONDS}s`)
      .sign(privateKey);
    return { access_token: access, token_type: 'Bearer', expires_in: seconds, scope: r.scope, id_token: idToken };
  }

  private claims(u: typeof users.$inferSelect, scope: string): Record<string, unknown> {
    const s = scope.split(' ');
    return {
      ...(s.includes('profile') ? { name: u.displayName, apturo_role: u.role } : {}),
      ...(s.includes('email') && u.email ? { email: u.email, email_verified: true } : {}),
    };
  }

  /** An access token that still works: not expired, its person's account in use, and its app still connected with the same secret. */
  private async liveToken(token: string | null) {
    const [t] = token ? await this.db.select().from(signInTokens).where(and(eq(signInTokens.hash, sha256(token)), gt(signInTokens.expiresAt, new Date()))) : [];
    const [u] = t ? await this.db.select().from(users).where(eq(users.id, t.userId)) : [];
    const app = t && u && !u.disabledAt && !u.deletedAt ? await this.client(t.clientId) : null;
    return app && app.secretHash === t!.clientSecretHash ? { t: t!, u: u!, app } : null;
  }

  /** Who the access token's person is. */
  async userinfo(token: string | null): Promise<Record<string, unknown>> {
    const x = await this.liveToken(token);
    if (!x) throw new OAuthError('invalid_token', 'Unknown or expired access token', 401);
    return { sub: x.u.id, ...this.claims(x.u, x.t.scope) };
  }

  /**
   * The person an app is acting for, if its access token has this scope. Always as an ordinary
   * user: an operator's say over everyone's uploaders is for the ledger itself, never an app.
   */
  async personFor(token: string, scope: AppScope): Promise<{ user: User; app: string } | null> {
    const x = await this.liveToken(token);
    if (!x || !x.t.scope.split(' ').includes(scope) || !x.app.uploaders) return null;
    return { user: { id: x.u.id, displayName: x.u.displayName, email: x.u.email, role: 'user' }, app: x.app.name };
  }

  /** An app gives up one of its own access tokens (RFC 7009): someone signed out of it. Says nothing about whether there was one. */
  async revoke(body: Record<string, unknown>, basic: { id: string; secret: string } | null): Promise<void> {
    const client = await this.authenticate(body, basic);
    const token = typeof body['token'] === 'string' ? body['token'] : null;
    if (!token) throw new OAuthError('invalid_request', 'The token is missing');
    await this.db.delete(signInTokens).where(and(eq(signInTokens.hash, sha256(token)), eq(signInTokens.clientId, client.id)));
  }

  /** The apps that can look after someone's uploaders or change sites for them just now (they signed in to them), and until when. */
  async appsFor(userId: string): Promise<{ clientId: string; name: string; url: string; until: string }[]> {
    const rows = await this.db.select().from(signInTokens).where(and(eq(signInTokens.userId, userId), gt(signInTokens.expiresAt, new Date())));
    const until = new Map<string, Date>();
    for (const t of rows) {
      if (!actsFor(t.scope)) continue;
      const app = await this.client(t.clientId);
      if (!app?.uploaders || app.secretHash !== t.clientSecretHash) continue;
      const was = until.get(t.clientId);
      if (!was || was < t.expiresAt) until.set(t.clientId, t.expiresAt);
    }
    return Promise.all([...until].map(async ([clientId, at]) => {
      const app = (await this.client(clientId))!;
      return { clientId, name: app.name, url: new URL(app.redirectUri).origin, until: at.toISOString() };
    }));
  }

  /** Someone takes back what an app may do for them, on every browser they signed in to it with. */
  async endAppFor(userId: string, clientId: string): Promise<void> {
    await this.db.delete(signInTokens).where(and(eq(signInTokens.userId, userId), eq(signInTokens.clientId, clientId)));
  }

  /**
   * Every app's access for someone ends for good: they were removed (even if they're restored
   * later), or they ended a sign-in, deleted a passkey or recovered their account, perhaps
   * because they lost a phone. The app asks them to sign in again.
   */
  async endFor(userId: string): Promise<void> {
    await this.db.delete(signInTokens).where(eq(signInTokens.userId, userId));
  }

  // ---------- keys ----------

  async jwks(): Promise<{ keys: JWK[] }> {
    const { publicJwk } = await this.signingKey();
    return { keys: [publicJwk] };
  }

  private signingKey() {
    this.key ??= (async () => {
      let [row] = await this.db.select().from(signingKeys).orderBy(asc(signingKeys.createdAt)).limit(1);
      if (!row) {
        const { privateKey } = await generateKeyPair('ES256', { extractable: true });
        const jwk = await exportJWK(privateKey);
        const kid = b64u(randomBytes(9));
        await this.db.insert(signingKeys).values({ kid, privateJwk: jwk }).onConflictDoNothing();
        // Another ledger process may have made one at the same moment: everyone uses the oldest.
        [row] = await this.db.select().from(signingKeys).orderBy(asc(signingKeys.createdAt)).limit(1);
      }
      const jwk = row!.privateJwk as JWK;
      const privateKey = await importJWK(jwk, 'ES256') as CryptoKey;
      const { d: _d, ...pub } = jwk;
      return { kid: row!.kid, privateKey, publicJwk: { ...pub, kid: row!.kid, alg: 'ES256', use: 'sig' } };
    })().catch((e) => { this.key = undefined; throw e; });
    return this.key;
  }
}
