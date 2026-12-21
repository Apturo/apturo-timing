import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { User } from '@apturo-timing/auth';
import { and, count, eq, gt, inArray, ne } from 'drizzle-orm';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { audit, events, organisations, uploaderAdmins, uploaders } from '../db/schema.js';

export type LimitKind = 'uploaders' | 'events' | 'organisations' | 'invites';

const DAY = 86_400_000;

/**
 * Per-person limits in network mode (LIMIT_* settings): uploaders you look
 * after, events you made in the last 30 days, organisations you created, and
 * people you invited or added to events in the last day. Operators, local mode
 * and the admin token aren't limited.
 */
@Injectable()
export class Limits {
  constructor(@Inject(DB) private readonly db: Db, @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig) {}

  /** Throws 403 if `user` making `adding` more would go over their limit. */
  async check(kind: LimitKind, user: User | null | undefined, adding = 1): Promise<void> {
    if (this.config.LEDGER_MODE !== 'network' || !user || user.role === 'admin') return;
    const max = {
      uploaders: this.config.LIMIT_UPLOADERS, events: this.config.LIMIT_EVENTS_PER_MONTH,
      organisations: this.config.LIMIT_ORGANISATIONS, invites: this.config.LIMIT_INVITES_PER_DAY,
    }[kind];
    if (!max) return;
    const have = await this.used(kind, user.id);
    if (have + adding <= max) return;
    const what = {
      uploaders: `You look after ${have} uploaders, the most one person can`,
      events: `You've made ${have} events in the last 30 days, the most one person can`,
      organisations: `You've created ${have} organisations, the most one person can`,
      invites: `You've invited or added ${have} people today, the most one person can`,
    }[kind];
    throw new ForbiddenException(`${what}. Ask an operator if you need more.`);
  }

  async used(kind: LimitKind, userId: string): Promise<number> {
    let q;
    switch (kind) {
      case 'uploaders':
        q = this.db.select({ n: count() }).from(uploaderAdmins).innerJoin(uploaders, eq(uploaders.id, uploaderAdmins.uploaderId))
          .where(and(eq(uploaderAdmins.userId, userId), ne(uploaders.kind, 'manual')));
        break;
      case 'events':
        q = this.db.select({ n: count() }).from(events).where(and(eq(events.createdBy, userId), gt(events.createdAt, new Date(Date.now() - 30 * DAY))));
        break;
      case 'organisations':
        q = this.db.select({ n: count() }).from(organisations).where(eq(organisations.createdBy, userId));
        break;
      case 'invites':
        q = this.db.select({ n: count() }).from(audit)
          .where(and(eq(audit.actorId, userId), inArray(audit.kind, ['event.person.added', 'event.invited']), gt(audit.at, new Date(Date.now() - DAY))));
        break;
    }
    const [r] = await q;
    return Number(r?.n ?? 0);
  }
}
