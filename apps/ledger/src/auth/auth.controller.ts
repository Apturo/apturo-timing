import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpException, Inject, NotFoundException, Param, Patch, Post, Query, Req, Res,
  UseGuards,
} from '@nestjs/common';
import {
  AuthFailure, AuthService, clearSessionCookie, InviteRequest, type LinkCheck, type Me, RecoveryRequest, RegisterOptionsRequest, RenamePasskeyRequest,
  sessionCookie, setSessionCookie, SignupRequest, UpdateMeRequest, UpdateUserRequest, VerifyRequest,
} from '@apturo-timing/auth';
import { AccountService } from '../account/account.service.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { LIMITS, RateLimit } from '../common/rate-limit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { OidcService } from '../oidc/oidc.service.js';
import { AccessGuard, type AuthedRequest, checkOrigin, SiteAdminGuard } from './guards.js';

const TokenBody = z.object({ token: z.string().min(10).max(200) });
const Id = z.uuid('No such item');
const id = (v: string) => { const r = Id.safeParse(v); if (!r.success) throw new NotFoundException('Not found'); return r.data; };

/** Turn the auth service's failures into HTTP errors. */
async function run<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof AuthFailure) throw new HttpException({ statusCode: e.status, message: e.message }, e.status);
    throw e;
  }
}

/** Passkey sign-in, sessions and passkey management. Used in network mode only. */
@Controller('v1/auth')
export class AuthController {
  constructor(
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    private readonly auth: AuthService,
    private readonly account: AccountService,
    private readonly oidc: OidcService,
  ) {}

  private networkOnly(): void {
    if (this.config.LEDGER_MODE !== 'network') throw new NotFoundException('Sign-in is only used in network mode');
  }

  /** Endpoints open before sign-in: network mode, and only from the console's own pages. */
  private network(req: Request): void {
    this.networkOnly();
    checkOrigin(req, this.auth);
  }

  private setCookie(res: Response, token: string): void {
    res.setHeader('Set-Cookie', setSessionCookie(token, { secure: this.auth.secureCookies, maxAgeSeconds: this.auth.sessionMaxAgeSeconds }));
  }

  /** Who is signed in on this browser, and which mode the site is in. Open to everyone. */
  @Get('me')
  async me(@Req() req: Request): Promise<Me> {
    if (this.config.LEDGER_MODE === 'local') return { mode: 'local', user: null, sessionId: null, signup: 'invite' };
    const s = await this.auth.sessionUser(sessionCookie(req.headers.cookie));
    return { mode: 'network', user: s?.user ?? null, sessionId: s?.sessionId ?? null, signup: this.config.SIGNUP };
  }

  /** Is this setup, invite or recovery link still good? */
  @Post('links/check')
  @RateLimit(LIMITS.links)
  @HttpCode(200)
  checkLink(@Req() req: Request, @Body(new ZodPipe(TokenBody)) body: z.output<typeof TokenBody>) {
    this.network(req);
    return run(async (): Promise<LinkCheck> => {
      const { appClientId, ...l } = await this.auth.checkLink(body.token);
      return { ...l, app: await this.oidc.app(appClientId) };
    });
  }

  /** Start creating a passkey: a new account from a link, or another passkey when signed in. */
  @Post('register/options')
  @RateLimit(LIMITS.links)
  @HttpCode(200)
  async registerOptions(@Req() req: Request, @Body(new ZodPipe(RegisterOptionsRequest)) body: z.output<typeof RegisterOptionsRequest>) {
    this.network(req);
    const s = body.token ? null : await this.auth.sessionUser(sessionCookie(req.headers.cookie));
    return run(() => this.auth.registrationOptions(body, s?.user, s?.signedInAt));
  }

  @Post('register/verify')
  @RateLimit(LIMITS.links)
  @HttpCode(200)
  async registerVerify(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body(new ZodPipe(VerifyRequest)) body: z.output<typeof VerifyRequest>) {
    this.network(req);
    const signedIn = (await this.auth.sessionUser(sessionCookie(req.headers.cookie)))?.user;
    const r = await run(() => this.auth.finishRegistration(body.flowId, body.response, body.passkeyName, req.headers['user-agent'], signedIn));
    if (r.sessionToken) {
      this.setCookie(res, r.sessionToken);
      await this.oidc.endFor(r.user.id); // an account recovered: whatever was signed in before may be lost
    }
    return { user: r.user };
  }

  @Post('login/options')
  @RateLimit(LIMITS.signIn)
  @HttpCode(200)
  loginOptions(@Req() req: Request) {
    this.network(req);
    return run(() => this.auth.authenticationOptions());
  }

  @Post('login/verify')
  @RateLimit(LIMITS.signIn)
  @HttpCode(200)
  async loginVerify(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body(new ZodPipe(VerifyRequest)) body: z.output<typeof VerifyRequest>) {
    this.network(req);
    const r = await run(() => this.auth.finishAuthentication(body.flowId, body.response, req.headers['user-agent']));
    this.setCookie(res, r.sessionToken);
    return { user: r.user };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.network(req);
    const s = await this.auth.sessionUser(sessionCookie(req.headers.cookie));
    if (s) await this.auth.endSession(s.user.id, s.sessionId);
    res.setHeader('Set-Cookie', clearSessionCookie({ secure: this.auth.secureCookies }));
    return { ok: true };
  }

  /** Lost all passkeys: email a recovery link. The answer is the same whether or not the address has an account. */
  @Post('recovery')
  @RateLimit(LIMITS.recovery)
  @HttpCode(200)
  async recovery(@Req() req: Request, @Body(new ZodPipe(RecoveryRequest)) body: z.output<typeof RecoveryRequest>) {
    this.network(req);
    await this.auth.requestRecovery(body.email, 'recovery', await this.oidc.requestClientId(body.signInRequest));
    return { ok: true };
  }

  /**
   * Sign up (SIGNUP=open): emails a link to finish making the account with a
   * passkey. The answer is the same whether or not the address has an account.
   */
  @Post('signup')
  @RateLimit(LIMITS.signup)
  @HttpCode(200)
  async signup(@Req() req: Request, @Body(new ZodPipe(SignupRequest)) body: z.output<typeof SignupRequest>) {
    this.network(req);
    if (this.config.SIGNUP !== 'open') throw new HttpException({ statusCode: 403, message: 'This site is invite-only. Ask someone who runs it to invite you.' }, 403);
    await this.auth.requestSignup(body, await this.oidc.requestClientId(body.signInRequest));
    return { ok: true };
  }

  // ----- your own account, passkeys and signed-in devices -----

  private me_(req: AuthedRequest) {
    if (!req.user) throw new BadRequestException('Sign in with a passkey to manage passkeys');
    return req.user;
  }

  @Get('passkeys')
  @UseGuards(AccessGuard)
  passkeys(@Req() req: AuthedRequest) {
    return this.auth.listPasskeys(this.me_(req).id);
  }

  @Patch('passkeys/:id')
  @UseGuards(AccessGuard)
  renamePasskey(@Req() req: AuthedRequest, @Param('id') id: string, @Body(new ZodPipe(RenamePasskeyRequest)) body: z.output<typeof RenamePasskeyRequest>) {
    return run(() => this.auth.renamePasskey(this.me_(req).id, id, body.name));
  }

  @Delete('passkeys/:id')
  @UseGuards(AccessGuard)
  async deletePasskey(@Req() req: AuthedRequest, @Param('id') id: string) {
    await run(() => this.auth.deletePasskey(this.me_(req).id, id));
    await this.oidc.endFor(this.me_(req).id);
    return { ok: true };
  }

  @Patch('me')
  @UseGuards(AccessGuard)
  updateMe(@Req() req: AuthedRequest, @Body(new ZodPipe(UpdateMeRequest)) body: z.output<typeof UpdateMeRequest>) {
    return run(() => this.auth.updateMe(this.me_(req).id, body.displayName));
  }

  /**
   * Delete your own account. Needs a sign-in in the last 10 minutes, and no
   * uploader or event may be left without someone to look after it.
   */
  @Delete('me')
  @UseGuards(AccessGuard)
  async deleteMe(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const me = this.me_(req);
    const s = await this.auth.sessionUser(sessionCookie(req.headers.cookie));
    if (!this.auth.freshSignIn(s?.signedInAt)) throw new HttpException({ statusCode: 403, message: 'Sign in again with your passkey before deleting your account.' }, 403);
    await run(() => this.account.delete(me));
    res.setHeader('Set-Cookie', clearSessionCookie({ secure: this.auth.secureCookies }));
    return { ok: true };
  }

  @Get('sessions')
  @UseGuards(AccessGuard)
  sessions(@Req() req: AuthedRequest) {
    return this.auth.listSessions(this.me_(req).id, req.sessionId ?? null);
  }

  @Delete('sessions/:id')
  @UseGuards(AccessGuard)
  async endSession(@Req() req: AuthedRequest, @Param('id') id: string) {
    await run(() => this.auth.endSession(this.me_(req).id, id));
    await this.oidc.endFor(this.me_(req).id);
    return { ok: true };
  }

  // ----- people and invites (operators; SiteAdminGuard checks the origin for browsers) -----

  @Get('users')
  @UseGuards(SiteAdminGuard)
  users() {
    this.networkOnly();
    return this.auth.listUsers();
  }

  @Patch('users/:id')
  @UseGuards(SiteAdminGuard)
  updateUser(@Param('id') uid: string, @Body(new ZodPipe(UpdateUserRequest)) body: z.output<typeof UpdateUserRequest>) {
    this.networkOnly();
    return run(() => this.auth.updateUser(id(uid), body));
  }

  @Post('users/:id/remove')
  @HttpCode(200)
  @UseGuards(SiteAdminGuard)
  removeUser(@Req() req: AuthedRequest, @Param('id') uid: string) {
    this.networkOnly();
    return run(async () => {
      const r = await this.auth.removeUser(id(uid), req.user ?? null);
      await this.oidc.endFor(id(uid));
      return r;
    });
  }

  @Post('users/:id/restore')
  @HttpCode(200)
  @UseGuards(SiteAdminGuard)
  restoreUser(@Param('id') uid: string) {
    this.networkOnly();
    return run(() => this.auth.restoreUser(id(uid)));
  }

  /** Email someone a recovery link (also returned, to pass on another way). */
  @Post('users/:id/recovery')
  @HttpCode(200)
  @UseGuards(SiteAdminGuard)
  @RateLimit(LIMITS.invites)
  sendRecovery(@Req() req: AuthedRequest, @Param('id') uid: string) {
    this.networkOnly();
    return run(() => this.auth.sendRecovery(id(uid), req.user ?? null));
  }

  /** The security audit log, newest first. `before` pages back. */
  @Get('audit')
  @UseGuards(SiteAdminGuard)
  audit(@Query('before') before?: string) {
    this.networkOnly();
    return this.auth.audit.list({ before: before && /^\d+$/.test(before) ? before : undefined, limit: 200 });
  }

  @Get('invites')
  @UseGuards(SiteAdminGuard)
  invites() {
    this.networkOnly();
    return this.auth.listInvites();
  }

  @Post('invites')
  @HttpCode(200)
  @UseGuards(SiteAdminGuard)
  @RateLimit(LIMITS.invites)
  invite(@Req() req: AuthedRequest, @Body(new ZodPipe(InviteRequest)) body: z.output<typeof InviteRequest>) {
    this.networkOnly();
    return run(() => this.auth.invite(body, req.user ?? null));
  }

  @Post('invites/:id/resend')
  @HttpCode(200)
  @UseGuards(SiteAdminGuard)
  @RateLimit(LIMITS.invites)
  resendInvite(@Req() req: AuthedRequest, @Param('id') iid: string) {
    this.networkOnly();
    return run(() => this.auth.resendInvite(id(iid), req.user ?? null));
  }

  @Delete('invites/:id')
  @UseGuards(SiteAdminGuard)
  async revokeInvite(@Param('id') iid: string) {
    this.networkOnly();
    await run(() => this.auth.revokeInvite(id(iid)));
    return { ok: true };
  }
}
