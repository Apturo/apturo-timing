/**
 * The sign-in API's request and response shapes. Safe to use in the browser
 * (no server code here).
 */
import { z } from 'zod';

export const AUTH_COOKIE = 'apturo_session';

export const Role = z.enum(['admin', 'user']);
export type Role = z.infer<typeof Role>;

export const User = z.object({
  id: z.uuid(),
  displayName: z.string(),
  email: z.string(),
  role: Role,
});
export type User = z.infer<typeof User>;

export const Me = z.object({
  mode: z.enum(['local', 'network']),
  user: User.nullable(),
  /** The id of this browser's session, so the device list can mark it. */
  sessionId: z.uuid().nullable(),
  /** open: anyone can make an account from the sign-in page. invite: only by invitation. */
  signup: z.enum(['open', 'invite']).default('invite'),
});
export type Me = z.infer<typeof Me>;

const DisplayName = z.string().trim().min(1, 'Enter your name').max(60);
const Email = z.email('Enter a valid email address').max(200);

/**
 * Start registering a passkey. With a link token: a new account from a setup
 * link (name and email) or an invite (name; the email is the invite's), or a
 * new passkey for an existing account from a recovery link. Signed in and
 * without a token: another passkey for yourself.
 */
export const RegisterOptionsRequest = z.object({
  token: z.string().min(10).max(200).optional(),
  displayName: DisplayName.optional(),
  email: Email.optional(),
});
export type RegisterOptionsRequest = z.infer<typeof RegisterOptionsRequest>;

/** WebAuthn options are passed through to the browser as they are. */
export const CeremonyStart = z.object({ flowId: z.uuid(), options: z.record(z.string(), z.unknown()) });
export type CeremonyStart = z.infer<typeof CeremonyStart>;

export const VerifyRequest = z.object({
  flowId: z.uuid(),
  response: z.record(z.string(), z.unknown()),
  /** A name for the new passkey, e.g. "Phone". */
  passkeyName: z.string().trim().max(60).optional(),
});
export type VerifyRequest = z.infer<typeof VerifyRequest>;

export const SignedIn = z.object({ user: User });

export const LinkCheck = z.object({
  kind: z.enum(['setup', 'invite', 'recovery', 'signup']),
  email: z.string().nullable(),
  /** Recovery: whose account it is. Sign-up: the name they gave. */
  displayName: z.string().nullable(),
  /** Invite: who sent it. */
  invitedBy: z.string().nullable(),
  /** The connected app they were signing in to when they asked for the link: they go back there once they're done. */
  app: z.object({ name: z.string(), url: z.string() }).nullable().default(null),
});
export type LinkCheck = z.infer<typeof LinkCheck>;

export const Passkey = z.object({
  id: z.string(),
  name: z.string(),
  deviceType: z.string(),
  backedUp: z.boolean(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type Passkey = z.infer<typeof Passkey>;

export const Session = z.object({
  id: z.uuid(),
  userAgent: z.string().nullable(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  current: z.boolean(),
});
export type Session = z.infer<typeof Session>;

export const RenamePasskeyRequest = z.object({ name: z.string().trim().min(1).max(60) });

export const UpdateMeRequest = z.object({ displayName: DisplayName });

/** A person on this site, as the admins' People page shows them. */
export const SiteUser = User.extend({
  createdAt: z.string(),
  /** Set when an admin removed them. They can't sign in until restored. */
  removedAt: z.string().nullable(),
  passkeys: z.number().int(),
  lastSignInAt: z.string().nullable(),
});
export type SiteUser = z.infer<typeof SiteUser>;

export const UpdateUserRequest = z.object({ role: Role.optional(), displayName: DisplayName.optional() });
export type UpdateUserRequest = z.infer<typeof UpdateUserRequest>;

export const InviteRequest = z.object({ email: Email, role: Role.default('user') });
export type InviteRequest = z.input<typeof InviteRequest>;

/** An invite not yet accepted (it may have expired; it can be sent again). */
export const Invite = z.object({
  id: z.uuid(),
  email: z.string(),
  role: Role,
  invitedBy: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
  expired: z.boolean(),
});
export type Invite = z.infer<typeof Invite>;

/**
 * A link that was just made and emailed. The link itself is returned too, so
 * it can be copied and passed on another way if the email doesn't arrive.
 */
export const LinkSent = z.object({
  url: z.string(),
  expiresAt: z.string(),
  emailed: z.boolean(),
  /** Why the email couldn't be sent, if it wasn't. */
  emailError: z.string().nullable(),
});
export type LinkSent = z.infer<typeof LinkSent>;

export const InviteSent = LinkSent.extend({ invite: Invite });
export type InviteSent = z.infer<typeof InviteSent>;

/** The sign-in a connected app sent them here for (#/sign-in-to/<id>), so the emailed link ends back at that app. */
const SignInRequestId = z.uuid().optional();

export const RecoveryRequest = z.object({ email: Email, signInRequest: SignInRequestId });

/** Make an account from the sign-in page (when sign-up is open): a link is emailed to finish it. */
export const SignupRequest = z.object({ displayName: DisplayName, email: Email, signInRequest: SignInRequestId });
export type SignupRequest = z.infer<typeof SignupRequest>;

/** One line of the audit log (operators). */
export const AuditEntry = z.object({
  id: z.string(),
  at: z.string(),
  kind: z.string(),
  actorId: z.string().nullable(),
  actorName: z.string().nullable(),
  subject: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()).nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
});
export type AuditEntry = z.infer<typeof AuditEntry>;

/** A small fetch client for the sign-in API, used by the console. Cookies carry the session. */
export class AuthClient {
  /** f: e.g. the console's fetch, which wakes a sleeping hosted ledger and tries again. */
  constructor(private readonly baseUrl = '', private readonly f: typeof fetch = (...a) => fetch(...a)) {}

  private async call<T>(method: string, path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
    const res = await this.f(`${this.baseUrl}/v1/auth${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Not the ledger answering: e.g. a proxy's error page while it's starting or asleep.
      throw new AuthError(res.status, `The ledger didn't answer (HTTP ${res.status}). Try again in a minute.`);
    }
    if (!res.ok) {
      const msg = (json as { message?: unknown } | null)?.message;
      throw new AuthError(res.status, typeof msg === 'string' ? msg : Array.isArray(msg) ? msg.join('; ') : `HTTP ${res.status}`);
    }
    return schema.parse(json);
  }

  me() { return this.call('GET', '/me', Me); }
  checkLink(token: string) { return this.call('POST', '/links/check', LinkCheck, { token }); }
  registerOptions(req: RegisterOptionsRequest) { return this.call('POST', '/register/options', CeremonyStart, req); }
  registerVerify(req: VerifyRequest) { return this.call('POST', '/register/verify', SignedIn, req); }
  loginOptions() { return this.call('POST', '/login/options', CeremonyStart, {}); }
  loginVerify(req: VerifyRequest) { return this.call('POST', '/login/verify', SignedIn, req); }
  logout() { return this.call('POST', '/logout', z.object({ ok: z.literal(true) }), {}); }
  passkeys() { return this.call('GET', '/passkeys', z.array(Passkey)); }
  renamePasskey(id: string, name: string) { return this.call('PATCH', `/passkeys/${encodeURIComponent(id)}`, Passkey, { name }); }
  deletePasskey(id: string) { return this.call('DELETE', `/passkeys/${encodeURIComponent(id)}`, z.object({ ok: z.literal(true) })); }
  sessions() { return this.call('GET', '/sessions', z.array(Session)); }
  endSession(id: string) { return this.call('DELETE', `/sessions/${id}`, z.object({ ok: z.literal(true) })); }
  updateMe(displayName: string) { return this.call('PATCH', '/me', User, { displayName }); }
  /** Lost all your passkeys: emails a recovery link if there's an account with this address. */
  requestRecovery(email: string, signInRequest?: string) { return this.call('POST', '/recovery', z.object({ ok: z.literal(true) }), { email, signInRequest }); }
  /** Sign up: emails a link to finish making the account (or, if there's already one, a way back in). */
  signup(req: SignupRequest) { return this.call('POST', '/signup', z.object({ ok: z.literal(true) }), req); }
  /** Delete your own account. Needs a sign-in in the last 10 minutes. */
  deleteMe() { return this.call('DELETE', '/me', z.object({ ok: z.literal(true) })); }

  // Operators (stored role admin)
  users() { return this.call('GET', '/users', z.array(SiteUser)); }
  updateUser(id: string, req: UpdateUserRequest) { return this.call('PATCH', `/users/${id}`, SiteUser, req); }
  removeUser(id: string) { return this.call('POST', `/users/${id}/remove`, SiteUser, {}); }
  restoreUser(id: string) { return this.call('POST', `/users/${id}/restore`, SiteUser, {}); }
  sendRecovery(id: string) { return this.call('POST', `/users/${id}/recovery`, LinkSent, {}); }
  invites() { return this.call('GET', '/invites', z.array(Invite)); }
  invite(req: InviteRequest) { return this.call('POST', '/invites', InviteSent, req); }
  resendInvite(id: string) { return this.call('POST', `/invites/${id}/resend`, InviteSent, {}); }
  /** The audit log, newest first; pass the last id seen for older entries. */
  audit(before?: string) { return this.call('GET', `/audit${before ? `?before=${before}` : ''}`, z.array(AuditEntry)); }
  revokeInvite(id: string) { return this.call('DELETE', `/invites/${id}`, z.object({ ok: z.literal(true) })); }
}

export class AuthError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'AuthError';
  }
}
