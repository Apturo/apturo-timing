import { Inject, Injectable } from '@nestjs/common';
import { LedgerClient, LedgerError } from '@apturo-timing/ledger-client';
import { SLALOM_CONFIG, type SlalomConfig } from './config.js';

/** How the app's connection to its ledger is doing, for /v1/info and the screens. */
export interface LedgerStatus {
  url: string;
  /** The ledger answered. */
  reachable: boolean;
  /** The key (or a local-mode ledger) lets the app read impulses. */
  canRead: boolean;
  /** The ledger's mode and release, when it answered. */
  mode: 'local' | 'network' | null;
  release: string | null;
  /** What's wrong, in words for an official, when something is. */
  problem: string | null;
}

/** How long to wait for the ledger before saying it can't be reached. */
const TIMEOUT_MS = 5_000;

/**
 * The app's link to its ledger. The slalom app is a plain client of the ledger's API: it reads
 * impulses with a read-only key and keeps everything else in its own database.
 */
@Injectable()
export class LedgerLink {
  readonly client: LedgerClient;

  constructor(@Inject(SLALOM_CONFIG) private readonly config: SlalomConfig) {
    this.client = new LedgerClient({
      baseUrl: config.LEDGER_URL,
      token: config.LEDGER_KEY,
      fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS) }),
    });
  }

  private lastWake = 0;
  /**
   * A hosted ledger sleeps when nobody has used it for a while (Apturo's does). Ask it to start,
   * at most once a minute; harmless for a ledger that doesn't sleep. The placer reconnects by
   * itself once it's up.
   */
  wake(): void {
    if (Date.now() - this.lastWake < 60_000) return;
    this.lastWake = Date.now();
    void this.client.wake().catch(() => undefined);
  }

  async status(): Promise<LedgerStatus> {
    const s: LedgerStatus = { url: this.config.LEDGER_URL, reachable: false, canRead: false, mode: null, release: null, problem: null };
    try {
      const info = await this.client.info();
      s.reachable = true;
      s.mode = info.mode;
      s.release = info.release ?? null;
    } catch {
      this.wake();
      s.problem = `Can't reach the ledger at ${s.url}. If it's asleep it's being started, which takes about a minute; otherwise check the address, and that the ledger is running.`;
      return s;
    }
    try {
      await this.client.listImpulses({ limit: 1 });
      s.canRead = true;
    } catch (e) {
      const status = e instanceof LedgerError ? e.status : 0;
      s.problem = status === 401
        ? (this.config.LEDGER_KEY
          ? 'The ledger doesn\'t accept this app\'s key. It may have been revoked: make a new one under Connected apps in the ledger\'s console.'
          : 'This ledger needs a key. Make a read-only key under Connected apps in its console and set it as LEDGER_KEY.')
        : status === 403
          ? 'The ledger won\'t let this app read impulses. Use a read-only key made under Connected apps in its console.'
          : `The ledger answered, but reading impulses failed${status ? ` (HTTP ${status})` : ''}.`;
    }
    return s;
  }
}
