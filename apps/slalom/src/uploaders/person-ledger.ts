import { BadGatewayException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { LedgerClient, LedgerError, type ReadableSite, type ReadableUploader, type UploaderWithKeys } from '@apturo-timing/ledger-client';
import { ConsoleClient, type SiteDetail, type SiteSummary } from '@apturo-timing/race-sheet';
import { eq } from 'drizzle-orm';
import type { Response } from 'express';
import { type LedgerScope, SessionsService } from '../auth/sessions.service.js';
import { type SlalomRequest, whoOf } from '../common/actor.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { people } from '../db/schema.js';
import { LedgerLink } from '../ledger-link.js';

const TIMEOUT_MS = 10_000;
/** A ledger doesn't change mode while it runs, but it can be swapped for another. */
const MODE_MS = 60_000;

/** The ledger's two clients, asking as the same person. */
type Ask<T> = (ledger: LedgerClient, console: ConsoleClient) => Promise<T>;

/**
 * Why uploaders (or sites) can only be looked at, sent with what's shown (UPLOADERS_HEADER):
 * sign-in: signing in again would let this person change them. not-given: the ledger doesn't let
 * this app change them. online-ledger: a local app following a ledger that people sign in to.
 */
export type LookOnly = 'sign-in' | 'not-given' | 'online-ledger';
export const UPLOADERS_HEADER = 'x-uploaders-look-only';

const WHY: Record<LookOnly, (what: LedgerScope) => string> = {
  'sign-in': (what) => `Sign in again to look after ${what} here.`,
  'not-given': (what) => `The ledger doesn't let this app change ${what}. An operator can allow it under Connected apps in the ledger; then sign in here again.`,
  'online-ledger': (what) => `Nobody is signed in to the ledger here: add and change ${what} in Apturo Slalom online, or in the ledger.`,
};
const refuse = (why: LookOnly, what: LedgerScope) => new ForbiddenException({ statusCode: 403, message: WHY[why](what), ...(why === 'sign-in' ? { signInAgain: true } : {}) });

/**
 * The ledger's uploaders and sites, for their pages. In network mode the app asks as the person
 * signed in on this browser, which its own read-only key can't do; the ledger decides what they
 * may do. In local mode a local ledger lets anyone on the network look after them. Otherwise
 * they can only be looked at, with the app's key.
 */
@Injectable()
export class PersonLedger {
  constructor(
    @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly sessions: SessionsService, private readonly link: LedgerLink, @Inject(DB) private readonly db: Db,
  ) {}

  private local?: { at: number; is: boolean };
  private async ledgerIsLocal(): Promise<boolean> {
    if (!this.local || Date.now() - this.local.at > MODE_MS) this.local = { at: Date.now(), is: (await this.link.client.info()).mode === 'local' };
    return this.local.is;
  }

  private async access(req: SlalomRequest, need: LedgerScope): Promise<{ token?: string } | LookOnly> {
    if (this.config.SLALOM_MODE === 'network') return this.sessions.ledgerAccess(req, need);
    return (await this.ledgerIsLocal()) ? {} : 'online-ledger';
  }

  /** Change something in the ledger as this person, passing on what it says when it refuses. */
  async as<T>(req: SlalomRequest, res: Response, ask: Ask<T>, need: LedgerScope = 'uploaders'): Promise<T> {
    // Local mode: a name first, as for every change.
    whoOf(this.config, req);
    return this.answer(req, res, async () => {
      const a = await this.access(req, need);
      if (typeof a === 'string') throw refuse(a, need);
      return this.ask(req, res, a.token, ask, need);
    });
  }

  /** Look at something: as this person if the app can, else what the app's own key may read. */
  async look<T>(req: SlalomRequest, res: Response, ask: Ask<T>, instead: (why: LookOnly) => Promise<T> | T, need: LedgerScope = 'uploaders'): Promise<T> {
    return this.answer(req, res, async () => {
      let a = await this.access(req, need);
      if (typeof a !== 'string') {
        try { return await this.ask(req, res, a.token, ask, need); } catch (e) {
          if (!(e instanceof HttpException && (e.getResponse() as { signInAgain?: boolean }).signInAgain)) throw e;
          a = 'sign-in';
        }
      }
      res.setHeader(UPLOADERS_HEADER, a);
      return instead(a);
    });
  }

  /** The uploaders this app's key may read, as the pages show them: nobody's to change, and yours marked as yours. */
  async readable(req: SlalomRequest): Promise<UploaderWithKeys[]> {
    const [p] = req.person ? await this.db.select({ sub: people.ledgerSub }).from(people).where(eq(people.id, req.person.id)) : [];
    return (await this.link.client.readableUploaders(p ? { person: p.sub } : {})).map((u) => seen(u, req));
  }

  async readableOne(req: SlalomRequest, id: string): Promise<UploaderWithKeys> {
    const u = (await this.readable(req)).find((x) => x.id === id);
    if (!u) throw new NotFoundException('No such uploader');
    return u;
  }

  /** The sites this app's key may read, as the Sites pages show them. */
  async readableSites(): Promise<SiteSummary[]> {
    return (await this.link.client.readableSites()).map((s) => ({
      ...siteOf(s), configCount: s.configs.length, configs: s.configs.map((c) => ({ id: c.id, name: c.name })),
      uploaderIds: usedAt(s), uploaderCount: usedAt(s).length, linkedUploaderIds: s.linkedUploaderIds, youRaced: false,
    }));
  }

  async readableSite(id: string): Promise<SiteDetail> {
    const s = (await this.link.client.readableSites()).find((x) => x.id === id);
    if (!s) throw new NotFoundException('No site with that id');
    return {
      site: siteOf(s), uploaderIds: usedAt(s), busy: null, canEditConfigs: false,
      configs: s.configs.map((c) => ({ ...c, columns: c.columns.map((k, i) => ({ ...k, id: `c${i}`, hidden: false })), siteId: s.id, updatedAt: '', updatedBy: '' })),
    };
  }

  /** Local mode: the name typed here goes in the ledger's records; signed in, the ledger knows who it is. */
  nameFor(req: SlalomRequest): string | undefined {
    return this.config.SLALOM_MODE === 'local' ? req.actor?.name : undefined;
  }

  private async ask<T>(req: SlalomRequest, res: Response, token: string | undefined, ask: Ask<T>, need: LedgerScope): Promise<T> {
    // A page left open doesn't keep a hosted ledger awake: say when nobody asked for this.
    const background = req.headers['x-apturo-background'];
    // Local mode: the ledger records changes against the name typed here.
    const name = this.nameFor(req);
    const opts = {
      baseUrl: this.config.LEDGER_URL, token,
      fetch: (async (input, init) => {
        const headers = new Headers(init?.headers);
        if (background) headers.set('x-apturo-background', '1');
        if (name) headers.set('x-actor', encodeURIComponent(name));
        const r = await fetch(input, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
        const wait = r.status === 429 ? r.headers.get('retry-after') : null;
        if (wait) res.setHeader('Retry-After', wait);
        return r;
      }) as typeof fetch,
    };
    try {
      return await ask(new LedgerClient(opts), new ConsoleClient(opts));
    } catch (e) {
      if (token && e instanceof LedgerError && e.status === 401) {
        await this.sessions.forgetLedgerToken(req);
        throw refuse('sign-in', need);
      }
      if (e instanceof LedgerError && e.status >= 400 && e.status < 500) {
        const said = (e.body as { message?: unknown } | null)?.message;
        const message = typeof said === 'string' ? said : Array.isArray(said) ? said.join('. ') : `The ledger answered ${e.status}.`;
        throw new HttpException({ statusCode: e.status, message }, e.status);
      }
      throw e;
    }
  }

  /** Whatever goes wrong with the ledger, in words. */
  private async answer<T>(req: SlalomRequest, res: Response, go: () => Promise<T>): Promise<T> {
    res.setHeader('cache-control', 'no-store');
    try {
      return await go();
    } catch (e) {
      if (e instanceof LedgerError && e.status >= 400 && e.status < 500) throw new BadGatewayException('The ledger won\'t let this app read its uploaders. Check the app\'s key under Connected apps in the ledger.');
      if (e instanceof LedgerError || (e instanceof Error && (e.name === 'TimeoutError' || e instanceof TypeError))) {
        if (!req.headers['x-apturo-background']) this.link.wake();
        throw new ServiceUnavailableException('The ledger isn\'t answering. If it was asleep it\'s being started, which takes about a minute.');
      }
      throw e;
    }
  }
}

const siteOf = (s: ReadableSite) => ({ id: s.id, name: s.name, location: s.location, timeZone: s.timeZone, notes: null, createdAt: '' });
const usedAt = (s: ReadableSite) => [...new Set([...s.linkedUploaderIds, ...s.configs.flatMap((c) => c.uploaderIds)])];

function seen(u: ReadableUploader, req: SlalomRequest): UploaderWithKeys {
  return {
    id: u.id, name: u.name, kind: u.kind, description: u.description, device: u.device, createdAt: '', lastImpulseAt: u.lastImpulseAt,
    admins: u.yours && req.person ? [{ id: req.person.id, name: req.person.name }] : [], canManage: false, organisations: [], keys: [],
    status: u.checkedInAt
      ? { checkedInAt: u.checkedInAt, online: u.online, deviceConnected: u.deviceConnected, clockOffsetMs: u.clockOffsetMs, queued: null, software: null, missed: [], missedCleared: null }
      : null,
  };
}
