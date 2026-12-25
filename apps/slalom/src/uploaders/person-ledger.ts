import { ForbiddenException, HttpException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { LedgerClient, LedgerError } from '@apturo-timing/ledger-client';
import type { Request, Response } from 'express';
import { SessionsService } from '../auth/sessions.service.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { LedgerLink } from '../ledger-link.js';

const TIMEOUT_MS = 10_000;

/** The app has no (working) permission from this person yet: the screens offer to sign in again. */
const signInAgain = () => new ForbiddenException({
  statusCode: 403, signInAgain: true, message: 'Sign in again to look after uploaders here.',
});

/**
 * The ledger, as the person signed in on this browser (network mode): for looking after their
 * uploaders, which this app's own read-only key can't do. The ledger decides what they may do.
 */
@Injectable()
export class PersonLedger {
  constructor(
    @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, private readonly sessions: SessionsService, private readonly link: LedgerLink,
  ) {}

  /** Ask the ledger something as this person, passing on what it says when it refuses. */
  async as<T>(req: Request, res: Response, ask: (ledger: LedgerClient) => Promise<T>): Promise<T> {
    if (this.config.SLALOM_MODE !== 'network') throw new ForbiddenException('Nobody is signed in to the ledger here: add and change uploaders in the ledger');
    const token = await this.sessions.ledgerToken(req);
    if (!token) throw signInAgain();
    const client = new LedgerClient({
      baseUrl: this.config.LEDGER_URL, token,
      fetch: async (input, init) => {
        const r = await fetch(input, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
        const wait = r.status === 429 ? r.headers.get('retry-after') : null;
        if (wait) res.setHeader('Retry-After', wait);
        return r;
      },
    });
    res.setHeader('cache-control', 'no-store');
    try {
      return await ask(client);
    } catch (e) {
      if (e instanceof LedgerError && e.status === 401) {
        await this.sessions.forgetLedgerToken(req);
        throw signInAgain();
      }
      if (e instanceof LedgerError && e.status >= 400 && e.status < 500) {
        const said = (e.body as { message?: unknown } | null)?.message;
        const message = typeof said === 'string' ? said : Array.isArray(said) ? said.join('. ') : `The ledger answered ${e.status}.`;
        throw new HttpException({ statusCode: e.status, message }, e.status);
      }
      if (e instanceof LedgerError || (e instanceof Error && (e.name === 'TimeoutError' || e instanceof TypeError))) {
        this.link.wake();
        throw new ServiceUnavailableException('The ledger isn\'t answering. If it was asleep it\'s being started, which takes about a minute.');
      }
      throw e;
    }
  }
}
