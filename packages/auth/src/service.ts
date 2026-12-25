import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  type AuthenticationResponseJSON, generateAuthenticationOptions, generateRegistrationOptions,
  type RegistrationResponseJSON, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { Mailer, MailMessage } from '@apturo-timing/mail';
import { simpleEmail } from '@apturo-timing/mail';
import { and, asc, count, desc, eq, gt, isNull, lt, max, ne, sql } from 'drizzle-orm';
import { alias, type PgDatabase } from 'drizzle-orm/pg-core';
import type { Invite, InviteSent, LinkCheck, LinkSent, Passkey, Role, Session, SiteUser, User } from './api.js';
import { AuditLog } from './audit.js';
import { challenges, type LinkKind, links, passkeys, sessions, users } from './schema.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AuthDb = PgDatabase<any, any, any>;

export interface AuthOptions {
  /** The site's public address, e.g. https://wellington.apturo.app. Passkeys are tied to its host name. */
  publicUrl: string;
  /** Shown by the browser when creating a passkey. */
  siteName: string;
  /** Default 30. Sessions slide: each use pushes the expiry out again. */
  sessionDays?: number;
  /** Sends invites and recovery links. Without one, those links can only be copied. */
  mailer?: Mailer;
  /** Where failures to send a recovery email are reported (they aren't shown to the person asking). */
  log?: (line: string) => void;
}

/** A failure to show the person, with the HTTP status that fits it. */
export class AuthFailure extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 410, message: string) {
    super(message);
    this.name = 'AuthFailure';
  }
}

export const hashToken = (t: string): string => createHash('sha256').update(t).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const CHALLENGE_MS = 5 * 60_000;
/** How recent a sign-in must be to add a passkey. */
const FRESH_SIGN_IN_MS = 10 * 60_000;
const SETUP_LINK_MS = 60 * 60_000;
const INVITE_DAYS = 7;
const RECOVERY_MINUTES = 30;
/** A recovery email isn't sent again for the same account within this time. */
const RECOVERY_REPEAT_MS = 60_000;
/** At most this many recovery emails to one account an hour, however they're asked for. */
const RECOVERY_PER_HOUR = 3;
const RECOVERY_HOUR_MS = 60 * 60_000;
const SIGNUP_HOURS = 24;
/** Only bump a session's expiry this often, to avoid a write on every request. */
const TOUCH_MS = 60 * 60_000;

type UserRow = typeof users.$inferSelect;
const toUser = (u: UserRow): User => ({ id: u.id, displayName: u.displayName, email: u.email, role: u.role });

interface RegisterData {
  userId: string;
  /** A new account (from a setup link or an invite), or another passkey for an existing one. */
  newUser?: { displayName: string; email: string; role: Role; linkId: string; via: LinkKind };
  /** A new passkey for an existing account, from a recovery link. Signs them in. */
  recoveryLinkId?: string;
}

const sameEmail = (col: typeof users.email | typeof links.email, email: string) => sql`lower(${col}) = lower(${email})`;

export class AuthService {
  readonly rpId: string;
  readonly origin: string;
  private readonly sessionMs: number;
  /** The security audit log. Apps record their own events here too (Timy keys, people on events). */
  readonly audit: AuditLog;

  constructor(private readonly db: AuthDb, private readonly opts: AuthOptions) {
    this.audit = new AuditLog(db, (e) => this.log(`Audit log write failed: ${String(e)}`));
    const u = new URL(opts.publicUrl);
    this.rpId = u.hostname;
    this.origin = u.origin;
    this.sessionMs = (opts.sessionDays ?? 30) * 86_400_000;
  }

  /** True when the site's cookies must be Secure (anything but plain http on localhost). */
  get secureCookies(): boolean {
    return this.origin.startsWith('https:');
  }

  get sessionMaxAgeSeconds(): number {
    return Math.floor(this.sessionMs / 1000);
  }

  async userCount(): Promise<number> {
    const [r] = await this.db.select({ n: count() }).from(users);
    return Number(r?.n ?? 0);
  }

  /**
   * A one-time link for creating the first account (an admin). Only while the
   * site has no users. Earlier unused setup links stop working.
   */
  async createSetupLink(): Promise<{ url: string; expiresAt: Date }> {
    if ((await this.userCount()) > 0) throw new AuthFailure(409, 'This site already has users');
    const token = newToken();
    const expiresAt = new Date(Date.now() + SETUP_LINK_MS);
    await this.db.update(links).set({ revokedAt: new Date() })
      .where(and(eq(links.kind, 'setup'), isNull(links.usedAt), isNull(links.revokedAt)));
    await this.db.insert(links).values({ kind: 'setup', tokenHash: hashToken(token), role: 'admin', expiresAt });
    await this.audit.record({ kind: 'setup.link', actor: null, detail: { expiresAt: expiresAt.toISOString() } });
    return { url: `${this.origin}/#/setup/${token}`, expiresAt };
  }

  private async liveLink(token: string, kinds: LinkKind[]) {
    const [l] = await this.db.select().from(links).where(eq(links.tokenHash, hashToken(token)));
    if (!l || !kinds.includes(l.kind)) throw new AuthFailure(404, 'This link is not valid. Ask for a new one.');
    if (l.usedAt) throw new AuthFailure(410, 'This link has already been used. Ask for a new one.');
    if (l.revokedAt || l.expiresAt < new Date()) throw new AuthFailure(410, 'This link has expired. Ask for a new one.');
    if (l.kind === 'setup' && (await this.userCount()) > 0) throw new AuthFailure(410, 'This site is already set up. Sign in instead.');
    return l;
  }

  /** Is this link still good, and who is it for? `appClientId`: the connected app to go back to afterwards, for the caller to look up. */
  async checkLink(token: string): Promise<Omit<LinkCheck, 'app'> & { appClientId: string | null }> {
    const l = await this.liveLink(token, ['setup', 'invite', 'recovery', 'signup']);
    if (l.kind === 'signup') return { kind: l.kind, email: l.email, displayName: l.displayName, invitedBy: null, appClientId: l.appClientId };
    const by = l.kind === 'invite' && l.createdBy ? await this.userRow(l.createdBy) : null;
    const owner = l.kind === 'recovery' && l.userId ? await this.userRow(l.userId) : null;
    if (l.kind === 'recovery' && (!owner || owner.disabledAt)) throw new AuthFailure(410, 'This account has been turned off. Ask an operator.');
    return { kind: l.kind, email: owner?.email ?? l.email, displayName: owner?.displayName ?? null, invitedBy: by?.displayName ?? null, appClientId: l.appClientId };
  }

  private async userRow(id: string): Promise<UserRow | null> {
    const [u] = await this.db.select().from(users).where(eq(users.id, id));
    return u ?? null;
  }

  private async saveChallenge(challenge: string, purpose: 'register' | 'login', data?: RegisterData): Promise<string> {
    await this.db.delete(challenges).where(lt(challenges.expiresAt, new Date()));
    const [c] = await this.db.insert(challenges)
      .values({ challenge, purpose, data: (data ?? null) as Record<string, unknown> | null, expiresAt: new Date(Date.now() + CHALLENGE_MS) })
      .returning({ id: challenges.id });
    return c!.id;
  }

  private async takeChallenge(flowId: string, purpose: 'register' | 'login') {
    const [c] = await this.db.delete(challenges)
      .where(and(eq(challenges.id, flowId), eq(challenges.purpose, purpose), gt(challenges.expiresAt, new Date())))
      .returning();
    if (!c) throw new AuthFailure(400, 'That took too long, or was already used. Try again.');
    return c;
  }

  /**
   * Start creating a passkey: for a new account from a link (token, name and
   * email), or another passkey for the signed-in user (signedIn). Adding a
   * passkey to an account needs a recent sign-in, so a stolen session can't
   * quietly add the thief's own passkey.
   */
  async registrationOptions(req: { token?: string; displayName?: string; email?: string }, signedIn?: User, signedInAt?: Date) {
    let data: RegisterData, userName: string, displayName: string;
    if (req.token) {
      const l = await this.liveLink(req.token, ['setup', 'invite', 'recovery', 'signup']);
      if (l.kind === 'recovery') {
        const u = l.userId ? await this.userRow(l.userId) : null;
        if (!u || u.disabledAt) throw new AuthFailure(410, 'This account has been turned off. Ask an operator.');
        data = { userId: u.id, recoveryLinkId: l.id };
        userName = u.email;
        displayName = u.displayName;
      } else {
        // An invite's or sign-up's email is the one it was sent to; the setup link asks for one.
        const email = (l.kind === 'setup' ? req.email : l.email)?.trim();
        if (!req.displayName || !email) throw new AuthFailure(400, l.kind === 'setup' ? 'Enter your name and email address' : 'Enter your name');
        const [taken] = await this.db.select({ id: users.id }).from(users).where(sameEmail(users.email, email));
        if (taken) throw new AuthFailure(409, 'There is already an account with that email address. Sign in instead.');
        data = { userId: randomUUID(), newUser: { displayName: req.displayName, email, role: l.role ?? 'user', linkId: l.id, via: l.kind } };
        userName = email;
        displayName = req.displayName;
      }
    } else if (signedIn) {
      if (!signedInAt || Date.now() - signedInAt.getTime() > FRESH_SIGN_IN_MS) {
        throw new AuthFailure(403, 'Sign in again with a passkey before adding another one.');
      }
      data = { userId: signedIn.id };
      userName = signedIn.email;
      displayName = signedIn.displayName;
    } else {
      throw new AuthFailure(401, 'Sign in first');
    }
    const existing = await this.db.select({ id: passkeys.id, transports: passkeys.transports }).from(passkeys).where(eq(passkeys.userId, data.userId));
    const options = await generateRegistrationOptions({
      rpName: this.opts.siteName,
      rpID: this.rpId,
      userName,
      userDisplayName: displayName,
      userID: uuidBytes(data.userId),
      attestationType: 'none',
      excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    return { flowId: await this.saveChallenge(options.challenge, 'register', data), options };
  }

  /** Finish creating a passkey. A new account is signed in; returns a session token for it. */
  async finishRegistration(
    flowId: string, response: unknown, passkeyName: string | undefined, userAgent: string | undefined, signedIn?: User,
  ): Promise<{ user: User; sessionToken: string | null }> {
    const c = await this.takeChallenge(flowId, 'register');
    const data = c.data as unknown as RegisterData;
    if (!data.newUser && !data.recoveryLinkId && data.userId !== signedIn?.id) throw new AuthFailure(401, 'Sign in first');
    let v;
    try {
      v = await verifyRegistrationResponse({
        response: response as RegistrationResponseJSON,
        expectedChallenge: c.challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        requireUserVerification: true,
      });
    } catch (e) {
      throw new AuthFailure(400, `The passkey could not be checked: ${(e as Error).message}`);
    }
    if (!v.verified) throw new AuthFailure(400, 'The passkey could not be checked');
    const info = v.registrationInfo;
    const name = passkeyName?.trim() || guessDevice(userAgent);

    const result = await this.db.transaction(async (tx) => {
      let user: UserRow;
      if (data.newUser) {
        const n = data.newUser;
        // Use the link now, inside the transaction, so it can't make two accounts.
        const used = await tx.update(links).set({ usedAt: new Date() })
          .where(and(eq(links.id, n.linkId), isNull(links.usedAt), isNull(links.revokedAt), gt(links.expiresAt, new Date())))
          .returning({ id: links.id });
        if (!used.length) throw new AuthFailure(410, 'This link has already been used or has expired. Ask for a new one.');
        [user] = await tx.insert(users).values({ id: data.userId, displayName: n.displayName, email: n.email, role: n.role }).returning() as [UserRow];
      } else {
        if (data.recoveryLinkId) {
          const used = await tx.update(links).set({ usedAt: new Date() })
            .where(and(eq(links.id, data.recoveryLinkId), isNull(links.usedAt), isNull(links.revokedAt), gt(links.expiresAt, new Date())))
            .returning({ id: links.id });
          if (!used.length) throw new AuthFailure(410, 'This link has already been used or has expired. Ask for a new one.');
        }
        const [u] = await tx.select().from(users).where(eq(users.id, data.userId));
        if (!u || u.disabledAt) throw new AuthFailure(data.recoveryLinkId ? 410 : 401, data.recoveryLinkId ? 'This account has been turned off. Ask an operator.' : 'Sign in first');
        user = u;
      }
      await tx.insert(passkeys).values({
        id: info.credential.id,
        userId: user.id,
        publicKey: info.credential.publicKey,
        counter: info.credential.counter,
        transports: info.credential.transports ?? [],
        deviceType: info.credentialDeviceType,
        backedUp: info.credentialBackedUp,
        name,
        // A new account or a recovery signs in with this passkey.
        lastUsedAt: data.newUser || data.recoveryLinkId ? new Date() : null,
      });
      const sessionToken = data.newUser || data.recoveryLinkId ? await this.startSession(user.id, userAgent, tx) : null;
      return { user: toUser(user), sessionToken };
    });
    const actor = { id: result.user.id, name: result.user.displayName };
    if (data.newUser) await this.audit.record({ kind: 'account.created', actor, subject: result.user.email, detail: { via: data.newUser.via, role: result.user.role } });
    else if (data.recoveryLinkId) await this.audit.record({ kind: 'recovery.used', actor, subject: result.user.email });
    await this.audit.record({ kind: 'passkey.added', actor, subject: name });
    return result;
  }

  /** Start signing in. Any passkey for this site may answer (no user name needed). */
  async authenticationOptions() {
    const options = await generateAuthenticationOptions({ rpID: this.rpId, userVerification: 'required' });
    return { flowId: await this.saveChallenge(options.challenge, 'login'), options };
  }

  async finishAuthentication(flowId: string, response: unknown, userAgent: string | undefined): Promise<{ user: User; sessionToken: string }> {
    try {
      const r = await this.signIn(flowId, response, userAgent);
      await this.audit.record({ kind: 'signin', actor: { id: r.user.id, name: r.user.displayName } });
      return r;
    } catch (e) {
      if (e instanceof AuthFailure) await this.audit.record({ kind: 'signin.failed', actor: null, detail: { reason: e.message } });
      throw e;
    }
  }

  private async signIn(flowId: string, response: unknown, userAgent: string | undefined): Promise<{ user: User; sessionToken: string }> {
    const c = await this.takeChallenge(flowId, 'login');
    const r = response as AuthenticationResponseJSON;
    const [p] = typeof r?.id === 'string' ? await this.db.select().from(passkeys).where(eq(passkeys.id, r.id)) : [];
    if (!p) throw new AuthFailure(401, "This passkey isn't registered on this site. It may have been removed.");
    const [u] = await this.db.select().from(users).where(eq(users.id, p.userId));
    if (!u || u.disabledAt) throw new AuthFailure(403, 'This account has been turned off. Ask an operator.');
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: r,
        expectedChallenge: c.challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        credential: { id: p.id, publicKey: new Uint8Array(p.publicKey), counter: p.counter, transports: p.transports as never },
        requireUserVerification: true,
      });
    } catch (e) {
      throw new AuthFailure(401, `The passkey could not be checked: ${(e as Error).message}`);
    }
    if (!v.verified) throw new AuthFailure(401, 'The passkey could not be checked');
    await this.db.update(passkeys)
      .set({ counter: v.authenticationInfo.newCounter, backedUp: v.authenticationInfo.credentialBackedUp, lastUsedAt: new Date() })
      .where(eq(passkeys.id, p.id));
    return { user: toUser(u), sessionToken: await this.startSession(u.id, userAgent) };
  }

  private async startSession(userId: string, userAgent: string | undefined, db: AuthDb = this.db): Promise<string> {
    const token = newToken();
    await db.insert(sessions).values({
      userId, tokenHash: hashToken(token), userAgent: userAgent?.slice(0, 300) ?? null, expiresAt: new Date(Date.now() + this.sessionMs),
    });
    return token;
  }

  /** The user a session token belongs to, or null. Slides the session's expiry. */
  async sessionUser(token: string | undefined | null): Promise<{ user: User; sessionId: string; signedInAt: Date } | null> {
    if (!token) return null;
    const now = new Date();
    const [row] = await this.db.select({ s: sessions, u: users }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, now), isNull(users.disabledAt)));
    if (!row) return null;
    if (now.getTime() - row.s.lastSeenAt.getTime() > TOUCH_MS) {
      await this.db.update(sessions).set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + this.sessionMs) }).where(eq(sessions.id, row.s.id));
    }
    return { user: toUser(row.u), sessionId: row.s.id, signedInAt: row.s.createdAt };
  }

  async endSession(userId: string, sessionId: string): Promise<void> {
    const r = await this.db.update(sessions).set({ revokedAt: new Date() })
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt))).returning({ id: sessions.id });
    if (!r.length) throw new AuthFailure(404, 'No such session');
    await this.audit.record({ kind: 'session.ended', detail: { sessionId } });
  }

  async listSessions(userId: string, currentId: string | null): Promise<Session[]> {
    const rows = await this.db.select().from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())))
      .orderBy(asc(sessions.createdAt));
    return rows.map((s) => ({
      id: s.id, userAgent: s.userAgent, createdAt: s.createdAt.toISOString(), lastSeenAt: s.lastSeenAt.toISOString(), current: s.id === currentId,
    }));
  }

  async listPasskeys(userId: string): Promise<Passkey[]> {
    const rows = await this.db.select().from(passkeys).where(eq(passkeys.userId, userId)).orderBy(asc(passkeys.createdAt));
    return rows.map(toPasskey);
  }

  async renamePasskey(userId: string, id: string, name: string): Promise<Passkey> {
    const [p] = await this.db.update(passkeys).set({ name }).where(and(eq(passkeys.id, id), eq(passkeys.userId, userId))).returning();
    if (!p) throw new AuthFailure(404, 'No such passkey');
    return toPasskey(p);
  }

  async updateMe(userId: string, displayName: string): Promise<User> {
    const [old] = await this.db.select({ n: users.displayName }).from(users).where(eq(users.id, userId));
    const [u] = await this.db.update(users).set({ displayName }).where(eq(users.id, userId)).returning();
    if (!u) throw new AuthFailure(404, 'No such user');
    await this.audit.record({ kind: 'user.renamed', subject: u.email, detail: { from: old?.n, to: displayName } });
    return toUser(u);
  }

  /** Active people on the site, by name. */
  async activeUsers(): Promise<User[]> {
    const rows = await this.db.select().from(users).where(isNull(users.disabledAt)).orderBy(sql`lower(${users.displayName})`);
    return rows.map(toUser);
  }

  async findByEmail(email: string): Promise<(User & { removed: boolean }) | null> {
    const [u] = await this.db.select().from(users).where(sameEmail(users.email, email.trim()));
    return u ? { ...toUser(u), removed: !!u.disabledAt } : null;
  }

  get siteName(): string {
    return this.opts.siteName;
  }

  // ----- people (operators) -----

  async listUsers(): Promise<SiteUser[]> {
    const rows = await this.db
      .select({ u: users, n: count(passkeys.id), last: max(passkeys.lastUsedAt) })
      .from(users).leftJoin(passkeys, eq(passkeys.userId, users.id))
      .where(isNull(users.deletedAt))
      .groupBy(users.id)
      .orderBy(sql`${users.disabledAt} is not null`, sql`lower(${users.displayName})`);
    return rows.map((r) => toSiteUser(r.u, Number(r.n), r.last));
  }

  private async siteUser(id: string): Promise<SiteUser> {
    const [r] = await this.db
      .select({ u: users, n: count(passkeys.id), last: max(passkeys.lastUsedAt) })
      .from(users).leftJoin(passkeys, eq(passkeys.userId, users.id))
      .where(eq(users.id, id)).groupBy(users.id);
    if (!r) throw new AuthFailure(404, 'No such user');
    return toSiteUser(r.u, Number(r.n), r.last);
  }

  /** Other active admins than this user. The site must always keep one. */
  private async otherAdmins(db: AuthDb, userId: string): Promise<number> {
    const [r] = await db.select({ n: count() }).from(users)
      .where(and(eq(users.role, 'admin'), isNull(users.disabledAt), ne(users.id, userId)));
    return Number(r?.n ?? 0);
  }

  async updateUser(id: string, req: { role?: Role; displayName?: string }): Promise<SiteUser> {
    const before = await this.db.transaction(async (tx) => {
      const [u] = await tx.select().from(users).where(eq(users.id, id)).for('update');
      if (!u) throw new AuthFailure(404, 'No such user');
      if (req.role === 'user' && u.role === 'admin' && !u.disabledAt && (await this.otherAdmins(tx, id)) === 0) {
        throw new AuthFailure(409, `${u.displayName} is the only operator. Make someone else an operator first.`);
      }
      await tx.update(users).set({ ...(req.role ? { role: req.role } : {}), ...(req.displayName ? { displayName: req.displayName } : {}) }).where(eq(users.id, id));
      return u;
    });
    if (req.role && req.role !== before.role) await this.audit.record({ kind: 'user.role', subject: before.email, detail: { from: before.role, to: req.role } });
    if (req.displayName && req.displayName !== before.displayName) await this.audit.record({ kind: 'user.renamed', subject: before.email, detail: { from: before.displayName, to: req.displayName } });
    return this.siteUser(id);
  }

  /**
   * Remove someone: they're signed out everywhere and can't sign in, and links
   * sent to them stop working. Their name stays on the changes they made, and
   * an admin can restore them.
   */
  async removeUser(id: string, by: User | null): Promise<SiteUser> {
    if (by?.id === id) throw new AuthFailure(409, "You can't remove yourself. Ask another operator.");
    await this.db.transaction(async (tx) => {
      const [u] = await tx.select().from(users).where(eq(users.id, id)).for('update');
      if (!u) throw new AuthFailure(404, 'No such user');
      if (u.disabledAt) return;
      if (u.role === 'admin' && (await this.otherAdmins(tx, id)) === 0) throw new AuthFailure(409, `${u.displayName} is the only operator.`);
      const now = new Date();
      await tx.update(users).set({ disabledAt: now }).where(eq(users.id, id));
      await tx.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt)));
      await tx.update(links).set({ revokedAt: now }).where(and(eq(links.userId, id), isNull(links.usedAt), isNull(links.revokedAt)));
      return u;
    });
    const u = await this.siteUser(id);
    await this.audit.record({ kind: 'user.removed', subject: u.email });
    return u;
  }

  /** Let a removed person sign in again with their passkeys. */
  async restoreUser(id: string): Promise<SiteUser> {
    const r = await this.db.update(users).set({ disabledAt: null }).where(and(eq(users.id, id), isNull(users.deletedAt))).returning({ id: users.id });
    if (!r.length) throw new AuthFailure(404, 'No such user');
    const u = await this.siteUser(id);
    await this.audit.record({ kind: 'user.restored', subject: u.email });
    return u;
  }

  // ----- invites -----

  /**
   * Invite someone to make an account. Emails them a link (7 days, works
   * once); earlier invites to the same address stop working. The link is
   * returned too, for passing on another way.
   */
  async invite(
    req: { email: string; role: Role }, by: User | null,
    opts: {
      /** The email's first paragraph, e.g. "Sam has invited you to help run Club race." */
      intro?: string;
    } = {},
  ): Promise<InviteSent> {
    const email = req.email.trim();
    const [existing] = await this.db.select().from(users).where(sameEmail(users.email, email));
    if (existing) {
      throw new AuthFailure(409, existing.disabledAt
        ? `${existing.displayName} (${existing.email}) was removed. Restore them from the list instead.`
        : `${existing.displayName} already has an account with ${existing.email}.`);
    }
    const token = newToken();
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000);
    const role = req.role;
    const link = await this.db.transaction(async (tx) => {
      await tx.update(links).set({ revokedAt: new Date() })
        .where(and(eq(links.kind, 'invite'), sameEmail(links.email, email), isNull(links.usedAt), isNull(links.revokedAt)));
      const [l] = await tx.insert(links).values({ kind: 'invite', tokenHash: hashToken(token), email, role, createdBy: by?.id ?? null, expiresAt }).returning();
      return l!;
    });
    const url = `${this.origin}/#/invite/${token}`;
    const site = this.opts.siteName;
    const sent = await this.trySend(simpleEmail({
      to: email,
      subject: `You're invited to ${site}`,
      heading: `You're invited to ${site}`,
      paragraphs: [
        opts.intro ?? `${by?.displayName ?? 'An operator'} has invited you to ${site}${role === 'admin' ? ', as an operator' : ''}.`,
        "There's no password. Open the link on your phone or computer and create a passkey: it signs you in with your fingerprint, face or device PIN.",
      ],
      button: { label: 'Create your account', url },
      footer: `The link works once and expires in ${INVITE_DAYS} days. If you weren't expecting this, you can ignore it.`,
    }));
    const invite = toInvite(link, by?.displayName ?? null);
    await this.audit.record({ kind: 'invite.sent', subject: email, detail: { role, emailed: sent.emailed, ...(sent.emailError ? { emailError: sent.emailError } : {}) } });
    return { invite, url, expiresAt: expiresAt.toISOString(), ...sent };
  }

  /**
   * An event lead (not an admin) invites someone with no account. The link is
   * never shown to the lead, only emailed, so only the owner of the address can
   * use it. If an invite to that address is already waiting (from an admin or
   * another lead), it's left alone and they're sent a note instead.
   */
  async inviteForEvent(email: string, by: User | null, intro: string): Promise<{ emailed: boolean; emailError: string | null }> {
    email = email.trim();
    const [existing] = await this.db.select().from(users).where(sameEmail(users.email, email));
    if (existing) throw new AuthFailure(409, `${existing.email} already has an account`);
    const [waiting] = await this.db.select({ id: links.id }).from(links)
      .where(and(eq(links.kind, 'invite'), sameEmail(links.email, email), isNull(links.usedAt), isNull(links.revokedAt), gt(links.expiresAt, new Date())));
    if (!waiting) {
      const r = await this.invite({ email, role: 'user' }, by, { intro });
      return { emailed: r.emailed, emailError: r.emailError };
    }
    const site = this.opts.siteName;
    const sent = await this.trySend(simpleEmail({
      to: email,
      subject: `You're invited to ${site}`,
      heading: `You're invited to ${site}`,
      paragraphs: [intro, `You already have an invitation to ${site} in an earlier email. Use the link in that email to make your account; you'll see this race when you sign in.`],
      button: { label: `Go to ${site}`, url: `${this.origin}/` },
      footer: "If you can't find the earlier email, ask the person who invited you to send it again.",
    }));
    await this.audit.record({ kind: 'invite.note', subject: email, detail: { emailed: sent.emailed } });
    return sent;
  }

  /** Invites not yet accepted or revoked, newest first. Expired ones are included so they can be sent again. */
  async listInvites(): Promise<Invite[]> {
    const inviter = alias(users, 'inviter');
    const rows = await this.db.select({ l: links, by: inviter.displayName }).from(links)
      .leftJoin(inviter, eq(inviter.id, links.createdBy))
      .where(and(eq(links.kind, 'invite'), isNull(links.usedAt), isNull(links.revokedAt)))
      .orderBy(desc(links.createdAt));
    return rows.map((r) => toInvite(r.l, r.by));
  }

  private async openInvite(id: string) {
    const [l] = await this.db.select().from(links).where(and(eq(links.id, id), eq(links.kind, 'invite'), isNull(links.usedAt), isNull(links.revokedAt)));
    if (!l) throw new AuthFailure(404, 'No such invite (it may have been accepted or revoked)');
    return l;
  }

  /** A fresh link (and email) for an invite; the old link stops working. */
  async resendInvite(id: string, by: User | null): Promise<InviteSent> {
    const l = await this.openInvite(id);
    return this.invite({ email: l.email!, role: l.role ?? 'user' }, by);
  }

  async revokeInvite(id: string): Promise<void> {
    const l = await this.openInvite(id);
    await this.db.update(links).set({ revokedAt: new Date() }).where(eq(links.id, id));
    await this.audit.record({ kind: 'invite.revoked', subject: l.email });
  }

  // ----- recovery -----

  private async recoveryLink(u: UserRow, by: User | null, intro?: string, appClientId: string | null = null): Promise<{ url: string; expiresAt: Date; email: MailMessage }> {
    const token = newToken();
    const expiresAt = new Date(Date.now() + RECOVERY_MINUTES * 60_000);
    await this.db.transaction(async (tx) => {
      await tx.update(links).set({ revokedAt: new Date() })
        .where(and(eq(links.kind, 'recovery'), eq(links.userId, u.id), isNull(links.usedAt), isNull(links.revokedAt)));
      await tx.insert(links).values({ kind: 'recovery', tokenHash: hashToken(token), userId: u.id, email: u.email, createdBy: by?.id ?? null, appClientId, expiresAt });
    });
    const url = `${this.origin}/#/recover/${token}`;
    const site = this.opts.siteName;
    const email = simpleEmail({
      to: u.email,
      subject: `Add a new passkey to your ${site} account`,
      heading: 'Get back into your account',
      paragraphs: [
        intro ?? (by && by.id !== u.id
          ? `${by.displayName} sent you this link so you can get back into your ${site} account.`
          : `Someone, hopefully you, asked for a link to get back into your ${site} account.`),
        "Open it on the device you want to use and create a new passkey. Any passkeys you still have keep working; you can remove lost ones from your Account page.",
      ],
      button: { label: 'Add a passkey', url },
      footer: `The link works once and expires in ${RECOVERY_MINUTES} minutes. If you didn't ask for it, ignore this email: nothing changes.`,
    });
    return { url, expiresAt, email };
  }

  /**
   * Lost all passkeys: email a recovery link to this address, if it belongs to
   * an active account. Says nothing either way, so it can't be used to find out
   * who has an account. Not repeated within a minute for the same account.
   */
  async requestRecovery(email: string, why: 'recovery' | 'signup' = 'recovery', appClientId: string | null = null): Promise<void> {
    const [u] = await this.db.select().from(users).where(and(sameEmail(users.email, email.trim()), isNull(users.disabledAt)));
    const note = (outcome: string) => this.audit.record({ kind: 'recovery.requested', actor: null, subject: email.trim().slice(0, 200), detail: { outcome, ...(why === 'signup' ? { via: 'signup' } : {}) } });
    if (!u) return note('no such account');
    const recent = await this.db.select({ at: links.createdAt }).from(links)
      .where(and(eq(links.kind, 'recovery'), eq(links.userId, u.id), gt(links.createdAt, new Date(Date.now() - RECOVERY_HOUR_MS))));
    if (recent.some((r) => r.at.getTime() > Date.now() - RECOVERY_REPEAT_MS)) return note('asked again within a minute');
    if (recent.length >= RECOVERY_PER_HOUR) return note('too many this hour');
    const r = await this.recoveryLink(u, null, why === 'signup'
      ? `Someone, hopefully you, tried to sign up to ${this.opts.siteName} with this address. You already have an account: sign in with your passkey, or use this link to add a new one.`
      : undefined, appClientId);
    const sent = await this.trySend(r.email);
    if (!sent.emailed) this.log(`Recovery email to ${u.email} could not be sent: ${sent.emailError}`);
    await note(sent.emailed ? 'emailed' : `email failed: ${sent.emailError}`);
  }

  // ----- sign-up -----

  /**
   * Someone signs up on the sign-in page: email them a link (24 hours, works
   * once) to finish making their account with a passkey. The email check stops
   * people signing up with someone else's address. Says nothing either way: if
   * the address already has an account, they're sent a way back in instead,
   * and a removed account gets nothing. Not repeated within a minute, and at
   * most 3 an hour, for one address.
   */
  async requestSignup(req: { displayName: string; email: string }, appClientId: string | null = null): Promise<void> {
    const email = req.email.trim();
    const note = (outcome: string) => this.audit.record({ kind: 'signup.requested', actor: null, subject: email.slice(0, 200), detail: { outcome } });
    const [u] = await this.db.select().from(users).where(sameEmail(users.email, email));
    if (u) {
      if (u.disabledAt) return note('account removed');
      await note('already has an account');
      return this.requestRecovery(email, 'signup', appClientId);
    }
    const recent = await this.db.select({ at: links.createdAt }).from(links)
      // Only links not yet used count: someone who deleted their account can sign up again straight away.
      .where(and(eq(links.kind, 'signup'), sameEmail(links.email, email), isNull(links.usedAt), gt(links.createdAt, new Date(Date.now() - RECOVERY_HOUR_MS))));
    if (recent.some((r) => r.at.getTime() > Date.now() - RECOVERY_REPEAT_MS)) return note('asked again within a minute');
    if (recent.length >= RECOVERY_PER_HOUR) return note('too many this hour');
    const token = newToken();
    const expiresAt = new Date(Date.now() + SIGNUP_HOURS * 3_600_000);
    await this.db.transaction(async (tx) => {
      await tx.update(links).set({ revokedAt: new Date() })
        .where(and(eq(links.kind, 'signup'), sameEmail(links.email, email), isNull(links.usedAt), isNull(links.revokedAt)));
      await tx.insert(links).values({ kind: 'signup', tokenHash: hashToken(token), email, displayName: req.displayName, role: 'user', appClientId, expiresAt });
    });
    const site = this.opts.siteName;
    const sent = await this.trySend(simpleEmail({
      to: email,
      subject: `Finish making your ${site} account`,
      heading: 'Finish making your account',
      paragraphs: [
        `Someone, hopefully you, signed up to ${site} as ${req.displayName} with this address.`,
        "There's no password. Open the link on your phone or computer and create a passkey: it signs you in with your fingerprint, face or device PIN.",
      ],
      button: { label: 'Create your passkey', url: `${this.origin}/#/signup/${token}` },
      footer: `The link works once and expires in ${SIGNUP_HOURS} hours. If you didn't sign up, ignore this email: no account is made.`,
    }));
    if (!sent.emailed) this.log(`Sign-up email to ${email} could not be sent: ${sent.emailError}`);
    await note(sent.emailed ? 'emailed' : `email failed: ${sent.emailError}`);
  }

  // ----- deleting your account -----

  /** True when this session signed in recently enough to delete the account or add a passkey. */
  freshSignIn(signedInAt: Date | undefined): boolean {
    return !!signedInAt && Date.now() - signedInAt.getTime() <= FRESH_SIGN_IN_MS;
  }

  /**
   * Delete an account: its email, passkeys, sessions and links go, and it can't
   * sign in or be restored. The name stays on changes already made (they're
   * part of the race record). The app checks its own rules first (an uploader
   * or event mustn't be left without someone to look after it) and passes its
   * transaction, so everything happens together. The last operator can't go.
   */
  async deleteAccount(userId: string, db: AuthDb = this.db): Promise<{ displayName: string }> {
    const [u] = await db.select().from(users).where(eq(users.id, userId)).for('update');
    if (!u || u.deletedAt) throw new AuthFailure(404, 'No such account');
    if (u.role === 'admin' && !u.disabledAt && (await this.otherAdmins(db, userId)) === 0) {
      throw new AuthFailure(409, "You're the only operator. Make someone else an operator first.");
    }
    const now = new Date();
    await db.update(users).set({ email: `deleted-${u.id}@deleted.invalid`, deletedAt: now, disabledAt: u.disabledAt ?? now }).where(eq(users.id, userId));
    await db.delete(passkeys).where(eq(passkeys.userId, userId));
    await db.delete(sessions).where(eq(sessions.userId, userId));
    await db.update(links).set({ revokedAt: now }).where(and(eq(links.userId, userId), isNull(links.usedAt), isNull(links.revokedAt)));
    // The caller records account.deleted in the audit log once its transaction has committed.
    return { displayName: u.displayName };
  }

  /** An admin sends someone a recovery link. Returned too, to pass on another way. */
  async sendRecovery(userId: string, by: User | null): Promise<LinkSent> {
    const u = await this.userRow(userId);
    if (!u) throw new AuthFailure(404, 'No such user');
    if (u.disabledAt) throw new AuthFailure(409, `${u.displayName} was removed. Restore them first.`);
    const r = await this.recoveryLink(u, by);
    const sent = await this.trySend(r.email);
    await this.audit.record({ kind: 'recovery.sent', subject: u.email, detail: { emailed: sent.emailed } });
    return { url: r.url, expiresAt: r.expiresAt.toISOString(), ...sent };
  }

  /** Send an email (e.g. "you've been added to an event"). Reports failure instead of throwing. */
  async trySend(m: MailMessage): Promise<{ emailed: boolean; emailError: string | null }> {
    if (!this.opts.mailer) return { emailed: false, emailError: 'Email is not set up on this site' };
    try {
      await this.opts.mailer.send(m);
      return { emailed: true, emailError: null };
    } catch (e) {
      return { emailed: false, emailError: (e as Error).message || String(e) };
    }
  }

  private log(line: string): void {
    (this.opts.log ?? ((l) => console.error(l)))(line);
  }

  /** Remove a passkey. The last one can't be removed, or the account couldn't be signed in to. */
  async deletePasskey(userId: string, id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(passkeys).where(and(eq(passkeys.userId, userId), ne(passkeys.id, id)));
      const [p] = await tx.select({ id: passkeys.id }).from(passkeys).where(and(eq(passkeys.id, id), eq(passkeys.userId, userId))).for('update');
      if (!p) throw new AuthFailure(404, 'No such passkey');
      if (Number(n) === 0) throw new AuthFailure(409, "This is your only passkey. Add another before removing it, or you won't be able to sign in.");
      await tx.delete(passkeys).where(eq(passkeys.id, id));
    });
    await this.audit.record({ kind: 'passkey.removed', detail: { passkeyId: id } });
  }
}

function toSiteUser(u: UserRow, passkeyCount: number, last: Date | null): SiteUser {
  return {
    ...toUser(u), createdAt: u.createdAt.toISOString(), removedAt: u.disabledAt?.toISOString() ?? null,
    passkeys: passkeyCount, lastSignInAt: last?.toISOString() ?? null,
  };
}

function toInvite(l: typeof links.$inferSelect, invitedBy: string | null): Invite {
  return {
    id: l.id, email: l.email ?? '', role: l.role ?? 'user', invitedBy,
    createdAt: l.createdAt.toISOString(), expiresAt: l.expiresAt.toISOString(), expired: l.expiresAt < new Date(),
  };
}

function toPasskey(p: typeof passkeys.$inferSelect): Passkey {
  return {
    id: p.id, name: p.name, deviceType: p.deviceType, backedUp: p.backedUp,
    createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
  };
}

function uuidBytes(id: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(id.replace(/-/g, ''), 'hex'));
}

/** A default passkey name from the browser, e.g. "Mac" or "iPhone". */
export function guessDevice(ua: string | undefined): string {
  if (!ua) return 'Passkey';
  for (const [re, name] of [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Macintosh|Mac OS X/, 'Mac'], [/Windows/, 'Windows'], [/Linux/, 'Linux']] as const) {
    if (re.test(ua)) return name;
  }
  return 'Passkey';
}
