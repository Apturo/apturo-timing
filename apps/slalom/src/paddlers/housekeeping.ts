import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { housekeeping } from '../db/schema.js';
import { LedgerLink } from '../ledger-link.js';
import { PaddlersService } from './paddlers.service.js';

const HOUR_MS = 3_600_000;
const DELETED = 'deleted-accounts';

/**
 * Once an hour (network mode): ask the ledger which accounts were deleted since last time, and
 * delete what this app keeps about those people (their paddlers' dates of birth, sign-ins and
 * places on events). Remembers how far it got, so a restart misses nothing.
 */
@Injectable()
export class Housekeeping implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Housekeeping');
  private timer?: NodeJS.Timeout;
  private running?: Promise<number>;

  constructor(
    @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig, @Inject(DB) private readonly db: Db,
    private readonly ledger: LedgerLink, private readonly paddlers: PaddlersService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.SLALOM_MODE !== 'network') return;
    this.timer = setInterval(() => void this.forgetDeleted().catch((e) => this.log.warn(`Couldn't check for deleted accounts: ${(e as Error).message}`)), HOUR_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void { clearInterval(this.timer); }

  /** Forget the people whose accounts the ledger deleted since last time. Returns how many it forgot. */
  forgetDeleted(): Promise<number> {
    this.running ??= (async () => {
      try {
        const [row] = await this.db.select().from(housekeeping).where(eq(housekeeping.name, DELETED));
        let since = (row?.until ?? new Date(0)).toISOString();
        let forgot = 0;
        for (;;) {
          const r = await this.ledger.client.deletedAccounts(since);
          for (const sub of r.accounts) if (await this.paddlers.forgetAccount(sub)) forgot++;
          const until = new Date(r.until);
          await this.db.insert(housekeeping).values({ name: DELETED, until }).onConflictDoUpdate({ target: housekeeping.name, set: { until } });
          if (r.accounts.length < 1000 || r.until === since) break;
          since = r.until;
        }
        if (forgot) this.log.log(`Forgot ${forgot} ${forgot === 1 ? 'person' : 'people'} whose Apturo account was deleted`);
        return forgot;
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }
}
