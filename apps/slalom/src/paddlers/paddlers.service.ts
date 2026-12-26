import { createHash, randomInt } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sexOfRaces } from '@apturo-timing/slalom-rules';
import type { MyPaddler, PaddlerRequest, TransferCode, UpdatePaddlerRequest } from '@apturo-timing/slalom-client';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import type { Person } from '../common/actor.js';
import { DB, type Db } from '../db/db.module.js';
import { paddlers, people, raceDrafts } from '../db/schema.js';

type Row = typeof paddlers.$inferSelect;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** Codes people read out or type: no 0/O, 1/I/L. */
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const TRANSFER_DAYS = 7;
const normCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

export const toMine = (p: Row): MyPaddler => ({
  id: p.id, name: p.name, club: p.club, birthDate: p.birthDate, sex: p.sex ?? null, races: p.races, showAs: p.showAs, self: p.isSelf, version: p.version,
});

/**
 * Paddlers registered with an Apturo account: the account holder, and children a parent enters.
 * Registering once keeps their name, date of birth, what they usually race (K1 men…) and club for every
 * later event. An account used only for officiating has none.
 */
@Injectable()
export class PaddlersService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async mine(p: Person): Promise<MyPaddler[]> {
    const rows = await this.db.select().from(paddlers)
      .where(and(eq(paddlers.personId, p.id), isNull(paddlers.eventId), isNull(paddlers.deletedAt)))
      .orderBy(asc(paddlers.createdAt));
    return rows.sort((a, b) => Number(b.isSelf) - Number(a.isSelf)).map(toMine);
  }

  /** One of this person's paddlers, or 404 (someone else's is as if it didn't exist). */
  async own(p: Person, id: string, db: Db = this.db): Promise<Row> {
    const [r] = /^[0-9a-f-]{36}$/i.test(id) ? await db.select().from(paddlers).where(and(eq(paddlers.id, id), eq(paddlers.personId, p.id), isNull(paddlers.deletedAt))) : [];
    if (!r) throw new NotFoundException('No such paddler of yours');
    return r;
  }

  async add(p: Person, req: z.output<typeof PaddlerRequest>): Promise<MyPaddler> {
    try {
      const [r] = await this.db.insert(paddlers).values({
        name: req.name, club: req.club, birthDate: req.birthDate, sex: sexOfRaces(req.races), races: req.races, showAs: req.showAs, isSelf: req.self, personId: p.id,
      }).returning();
      return toMine(r!);
    } catch (e) {
      if ((e as { cause?: { code?: string } }).cause?.code === '23505') throw new ConflictException({ message: 'You\'re already one of your paddlers. Add the others as your children.' });
      throw e;
    }
  }

  async update(p: Person, id: string, req: z.output<typeof UpdatePaddlerRequest>): Promise<MyPaddler> {
    return this.db.transaction(async (tx) => {
      const [r] = await tx.select().from(paddlers).where(and(eq(paddlers.id, id), eq(paddlers.personId, p.id), isNull(paddlers.deletedAt))).for('update');
      if (!r) throw new NotFoundException('No such paddler of yours');
      const same = r.name === req.name && r.club === req.club && r.birthDate === req.birthDate && r.races.join() === req.races.join() && r.showAs === req.showAs && r.isSelf === req.self;
      if (same) return toMine(r);
      if (r.version !== req.version) throw new ConflictException({ message: `${r.name}'s details were changed a moment ago (on another device?). They're showing now.`, current: toMine(r) });
      try {
        const [u] = await tx.update(paddlers).set({
          name: req.name, club: req.club, birthDate: req.birthDate, sex: sexOfRaces(req.races), races: req.races, showAs: req.showAs, isSelf: req.self, version: r.version + 1,
        }).where(eq(paddlers.id, id)).returning();
        return toMine(u!);
      } catch (e) {
        if ((e as { cause?: { code?: string } }).cause?.code === '23505') throw new ConflictException({ message: 'Another of your paddlers is you already.' });
        throw e;
      }
    });
  }

  /**
   * Delete a paddler: their date of birth goes and they're no longer anyone's. Their name stays
   * on start lists and results already made (those are copies on each event).
   */
  async remove(p: Person, id: string): Promise<void> {
    const r = await this.own(p, id);
    await this.forget(eq(paddlers.id, r.id));
  }

  private async forget(where: ReturnType<typeof eq>): Promise<void> {
    await this.db.update(paddlers).set({ birthDate: null, personId: null, isSelf: false, deletedAt: new Date(), transferHash: null, transferUntil: null })
      .where(and(where, isNull(paddlers.eventId)));
  }

  /** A one-time code (valid a week) that moves this paddler to whoever uses it. A new code replaces the old. */
  async transferCode(p: Person, id: string): Promise<TransferCode> {
    const r = await this.own(p, id);
    const raw = Array.from({ length: 8 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
    const until = new Date(Date.now() + TRANSFER_DAYS * 86_400_000);
    await this.db.update(paddlers).set({ transferHash: sha256(raw), transferUntil: until }).where(eq(paddlers.id, r.id));
    return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt: until.toISOString() };
  }

  /** Use a code: the paddler becomes yours (and you, if you have no paddler who is you yet). */
  async claim(p: Person, code: string): Promise<MyPaddler> {
    return this.db.transaction(async (tx) => {
      const [r] = await tx.select().from(paddlers)
        .where(and(eq(paddlers.transferHash, sha256(normCode(code))), gt(paddlers.transferUntil, new Date()), isNull(paddlers.deletedAt))).for('update');
      if (!r) throw new NotFoundException('That code doesn\'t work. It may have expired (codes last a week) or been used. Ask for a new one.');
      if (r.personId === p.id) throw new ConflictException({ message: `${r.name} is already one of your paddlers.` });
      const [selfAlready] = await tx.select({ id: paddlers.id }).from(paddlers).where(and(eq(paddlers.personId, p.id), eq(paddlers.isSelf, true)));
      const [u] = await tx.update(paddlers).set({ personId: p.id, isSelf: !selfAlready, transferHash: null, transferUntil: null, version: r.version + 1 })
        .where(eq(paddlers.id, r.id)).returning();
      return toMine(u!);
    });
  }

  /**
   * An account was deleted on the ledger: delete everything the app keeps about the person. Their
   * paddlers' dates of birth go (names on start lists and results stay), and so do their sign-ins
   * and places on events.
   */
  async forgetAccount(ledgerSub: string): Promise<boolean> {
    const [who] = await this.db.select({ id: people.id }).from(people).where(eq(people.ledgerSub, ledgerSub));
    if (!who) return false;
    await this.forget(eq(paddlers.personId, who.id));
    await this.db.delete(raceDrafts).where(eq(raceDrafts.ownerId, who.id));
    await this.db.delete(people).where(eq(people.id, who.id));
    return true;
  }
}
