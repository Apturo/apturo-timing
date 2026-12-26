import { Controller, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Person } from '../common/actor.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { LedgerLink } from '../ledger-link.js';
import { LIMITS, RateLimit } from '../common/rate-limit.js';
import { Public } from './access.js';
import { PeopleService } from './people.service.js';
import { cookie, FLOW_COOKIE, SessionsService, SignInProblem } from './sessions.service.js';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A plain page for when signing in can't go on (shown instead of the app). */
function page(res: Response, status: number, title: string, body: string, refresh?: string): void {
  res.status(status).setHeader('cache-control', 'no-store').type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? `<meta http-equiv="refresh" content="5;url=${esc(refresh)}">` : ''}<title>${esc(title)}</title>
<body style="font:16px system-ui;background:#0d1117;color:#e6edf3;max-width:560px;margin:15vh auto;padding:0 20px"><h1 style="font-size:22px">${esc(title)}</h1>${body}</body>`);
}

/** Sign in with Apturo (network mode), and who is signed in (both modes). */
@Controller()
@Public()
export class AuthController {
  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly sessions: SessionsService, private readonly ledger: LedgerLink, private readonly people: PeopleService) {}

  private networkOnly(): void {
    if (this.config.SLALOM_MODE !== 'network') throw new NotFoundException('Signing in is only used in network mode: in local mode, type your name');
  }

  /** Who this browser is: in local mode nobody (names are typed); in network mode the signed-in person, or null. */
  @Get('v1/me')
  async me(@Req() req: Request): Promise<{ mode: 'local' | 'network'; person: (Person & { organiser: boolean }) | null }> {
    if (this.config.SLALOM_MODE === 'local') return { mode: 'local', person: null };
    const person = (await this.sessions.fromRequest(req))?.person;
    return { mode: 'network', person: person ? { ...person, organiser: (await this.people.eventsOf(person))?.length !== 0 } : null };
  }

  /** Off to the ledger to sign in; `next` is where in this app to come back to. */
  @Get('auth/sign-in')
  @RateLimit(LIMITS.signIn)
  async signIn(@Query('next') next: string | undefined, @Res() res: Response): Promise<void> {
    this.networkOnly();
    try {
      const b = await this.sessions.begin(typeof next === 'string' ? next : undefined);
      res.setHeader('set-cookie', b.cookie).setHeader('cache-control', 'no-store').redirect(302, b.url);
    } catch (e) {
      // A hosted ledger asleep (nobody's used it for a while): wake it and try again shortly.
      this.ledger.wake();
      const again = `/auth/sign-in${typeof next === 'string' ? `?next=${encodeURIComponent(next)}` : ''}`;
      page(res, 503, 'Starting the sign-in', `<p>${esc(e instanceof SignInProblem ? e.message : 'The ledger isn\'t answering yet. If nobody has used it for a while it takes about a minute to start.')}</p>
<p>This page tries again by itself. <a style="color:#7aa2ff" href="${esc(again)}">Try now</a></p>`, again);
    }
  }

  /** Back from the ledger with a code. */
  @Get('auth/callback')
  @RateLimit(LIMITS.signIn)
  async callback(@Req() req: Request, @Query() q: Record<string, unknown>, @Res() res: Response): Promise<void> {
    this.networkOnly();
    const clearFlow = `${FLOW_COOKIE}=; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=0${this.sessions.secure ? '; Secure' : ''}`;
    try {
      const f = await this.sessions.finish(q, cookie(req.headers.cookie, FLOW_COOKIE));
      await this.sessions.end(req); // the sign-in this browser had before, if any: the new one replaces it
      res.setHeader('set-cookie', [f.cookie, clearFlow]).setHeader('cache-control', 'no-store').redirect(302, f.next);
    } catch (e) {
      const msg = e instanceof SignInProblem ? e.message : 'Something went wrong while signing in. Try again.';
      res.setHeader('set-cookie', clearFlow);
      page(res, 400, 'Couldn\'t sign in', `<p>${esc(msg)}</p><p><a style="color:#7aa2ff" href="/">Try again</a></p>`);
    }
  }

  @Post('auth/sign-out')
  @HttpCode(204)
  async signOut(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    this.networkOnly();
    if (req.headers.origin !== new URL(this.config.SLALOM_PUBLIC_URL!).origin) throw new ForbiddenException('Sign out from this app\'s own pages');
    await this.sessions.end(req);
    res.setHeader('set-cookie', this.sessions.clearCookie());
  }
}
