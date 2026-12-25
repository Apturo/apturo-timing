import { Body, Controller, Get, HttpCode, HttpException, Inject, NotFoundException, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AccessGuard, type AuthedRequest, badSecret } from '../auth/guards.js';
import { bearer } from '../auth/keys.js';
import { LIMITS, RateLimit, RateLimiter } from '../common/rate-limit.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { type ConnectedApp, OAuthError, OidcService } from './oidc.service.js';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** client_secret_basic: the app's id and secret, form-encoded inside Basic. */
function basicAuth(h: string | undefined): { id: string; secret: string } | null {
  const m = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(h ?? '');
  if (!m) return null;
  const s = Buffer.from(m[1]!, 'base64').toString('utf8');
  const i = s.indexOf(':');
  if (i < 0) return null;
  try {
    return { id: decodeURIComponent(s.slice(0, i).replace(/\+/g, ' ')), secret: decodeURIComponent(s.slice(i + 1).replace(/\+/g, ' ')) };
  } catch {
    return null;
  }
}

/**
 * Sign in with Apturo (OpenID Connect), network mode only. Discovery is at
 * /v1/oauth/.well-known/openid-configuration (the issuer is <PUBLIC_URL>/v1/oauth).
 */
@Controller('v1/oauth')
export class OidcController {
  constructor(
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    private readonly oidc: OidcService,
    private readonly limiter: RateLimiter,
  ) {}

  private networkOnly(): void {
    if (this.config.LEDGER_MODE !== 'network') throw new NotFoundException('Sign in with Apturo is only offered in network mode');
  }

  @Get('.well-known/openid-configuration')
  discovery() {
    this.networkOnly();
    return this.oidc.discovery();
  }

  @Get('jwks')
  jwks() {
    this.networkOnly();
    return this.oidc.jwks();
  }

  /**
   * Where an app sends someone to sign in. A good request goes on to the console's sign-in page
   * (#/sign-in-to/<id>), which signs them in if need be and sends them back with a code.
   */
  @Get('authorize')
  @RateLimit(LIMITS.appSignIn)
  async authorize(@Query() q: Record<string, unknown>, @Res() res: Response): Promise<void> {
    this.networkOnly();
    const r = await this.oidc.begin(q);
    res.setHeader('cache-control', 'no-store');
    if (r.ok) { res.redirect(302, `/#/sign-in-to/${r.id}`); return; }
    if (r.redirect) { res.redirect(302, r.redirect); return; }
    res.status(400).type('html').send(`<!doctype html><meta charset="utf-8"><title>Can't sign in</title>
<body style="font:16px system-ui;max-width:560px;margin:15vh auto;padding:0 20px"><h1>Can't sign in</h1><p>${esc(r.message)}</p></body>`);
  }

  /** The connected apps people can open (the slalom app), for the console's links to them. Signed in only. */
  @Get('apps')
  @UseGuards(AccessGuard)
  apps(): Promise<ConnectedApp[]> {
    this.networkOnly();
    return this.oidc.apps();
  }

  /** For the console's sign-in page: which app is asking. */
  @Get('requests/:id')
  async pending(@Param('id') id: string) {
    this.networkOnly();
    const p = /^[0-9a-f-]{36}$/.test(id) ? await this.oidc.pending(id) : null;
    if (!p) throw new HttpException({ statusCode: 410, message: 'This sign-in has expired. Go back to the app and sign in again.' }, 410);
    return p;
  }

  /** The signed-in person goes back to the app. Only from the console's own page (AccessGuard checks the origin). */
  @Post('requests/:id/approve')
  @HttpCode(200)
  @UseGuards(AccessGuard)
  async approve(@Param('id') id: string, @Req() req: AuthedRequest): Promise<{ redirect: string }> {
    this.networkOnly();
    if (!req.user) throw new HttpException({ statusCode: 403, message: 'Sign in with your passkey first' }, 403);
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpException({ statusCode: 410, message: 'This sign-in has expired' }, 410);
    try {
      return { redirect: await this.oidc.approve(id, req.user) };
    } catch (e) {
      if (e instanceof OAuthError) throw new HttpException({ statusCode: e.status, message: e.message }, e.status);
      throw e;
    }
  }

  @Post('token')
  @RateLimit(LIMITS.appToken)
  async token(@Req() req: Request, @Body() body: unknown, @Res() res: Response): Promise<void> {
    this.networkOnly();
    res.setHeader('cache-control', 'no-store');
    res.setHeader('pragma', 'no-cache');
    try {
      const b = body && typeof body === 'object' ? body as Record<string, unknown> : {};
      res.status(200).json(await this.oidc.token(b, basicAuth(req.headers.authorization)));
    } catch (e) {
      await this.refused(e, req, res);
    }
  }

  /** The app gives up someone's access token, as they signed out of it. */
  @Post('revoke')
  @RateLimit(LIMITS.appRevoke)
  async revoke(@Req() req: Request, @Body() body: unknown, @Res() res: Response): Promise<void> {
    this.networkOnly();
    res.setHeader('cache-control', 'no-store');
    try {
      const b = body && typeof body === 'object' ? body as Record<string, unknown> : {};
      await this.oidc.revoke(b, basicAuth(req.headers.authorization));
      res.status(200).json({});
    } catch (e) {
      await this.refused(e, req, res);
    }
  }

  /** Answer an app's refused request the OAuth way. */
  private async refused(e: unknown, req: Request, res: Response): Promise<void> {
    if (!(e instanceof OAuthError)) throw e;
    // Wrong secrets count towards the same per-address limit as wrong keys anywhere else.
    if (e.error === 'invalid_client') {
      const r = await badSecret(this.limiter, this.config, req, e.message);
      if (r instanceof HttpException && r.getStatus() === 429) throw r;
    }
    res.status(e.status).json({ error: e.error, error_description: e.message });
  }

  @Get('userinfo')
  async userinfo(@Req() req: Request, @Res() res: Response): Promise<void> {
    this.networkOnly();
    res.setHeader('cache-control', 'no-store');
    try {
      res.json(await this.oidc.userinfo(bearer(req.headers.authorization)));
    } catch (e) {
      if (!(e instanceof OAuthError)) throw e;
      res.status(401).setHeader('www-authenticate', 'Bearer error="invalid_token"').json({ error: e.error, error_description: e.message });
    }
  }
}
