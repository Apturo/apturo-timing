import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { AuthService, type User } from '@apturo-timing/auth';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DB, type Db } from '../db/db.module.js';
import { eventMembers, events, organisationMembers, personalKeys, signInTokens, uploaderAdmins, uploaders, users } from '../db/schema.js';

const list = (names: string[]) => names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;

/**
 * Deleting your own account. Allowed only if no uploader would be left without
 * an admin and no event without a lead. Your email, passkeys and sessions go;
 * keys for AI assistants are revoked; your name stays on changes you made, because they're part of the race
 * record. Organisations you created stay, and operators can rename them.
 */
@Injectable()
export class AccountService {
  constructor(@Inject(DB) private readonly db: Db, private readonly auth: AuthService) {}

  /** Uploaders and events that only you look after. */
  async blockers(userId: string): Promise<{ uploaders: string[]; events: string[] }> {
    const soleUploaders = await this.db.select({ name: uploaders.name }).from(uploaderAdmins)
      .innerJoin(uploaders, eq(uploaders.id, uploaderAdmins.uploaderId))
      .where(and(eq(uploaderAdmins.userId, userId), sql`not exists (
        select 1 from ${uploaderAdmins} o join ${users} u on u.id = o.user_id
        where o.uploader_id = ${uploaderAdmins.uploaderId} and o.user_id <> ${userId} and u.disabled_at is null)`));
    const soleEvents = await this.db.select({ name: events.name }).from(eventMembers)
      .innerJoin(events, eq(events.id, eventMembers.eventId))
      .where(and(eq(eventMembers.userId, userId), eq(eventMembers.role, 'lead'), sql`not exists (
        select 1 from ${eventMembers} o join ${users} u on u.id = o.user_id
        where o.event_id = ${eventMembers.eventId} and o.role = 'lead' and o.user_id <> ${userId} and u.disabled_at is null)`));
    return { uploaders: soleUploaders.map((u) => u.name), events: soleEvents.map((e) => e.name) };
  }

  async delete(me: User): Promise<void> {
    if (me.role === 'admin') {
      const others = await this.db.select({ id: users.id }).from(users)
        .where(and(eq(users.role, 'admin'), sql`${users.disabledAt} is null`, sql`${users.id} <> ${me.id}`)).limit(1);
      if (!others.length) throw new ConflictException("You're the only operator. Make someone else an operator first.");
    }
    const b = await this.blockers(me.id);
    const why: string[] = [];
    if (b.uploaders.length) why.push(`you're the only admin of ${list(b.uploaders)}: add another admin on the Uploaders page`);
    if (b.events.length) why.push(`you're the only lead of ${list(b.events)}: make someone else a lead on the event's People`);
    if (why.length) throw new ConflictException(`Your account can't be deleted yet: ${why.join('; and ')}.`);
    const r = await this.db.transaction(async (tx) => {
      await tx.delete(uploaderAdmins).where(eq(uploaderAdmins.userId, me.id));
      await tx.delete(eventMembers).where(eq(eventMembers.userId, me.id));
      await tx.delete(organisationMembers).where(eq(organisationMembers.userId, me.id));
      await tx.update(personalKeys).set({ revokedAt: new Date() }).where(and(eq(personalKeys.userId, me.id), isNull(personalKeys.revokedAt)));
      await tx.delete(signInTokens).where(eq(signInTokens.userId, me.id));
      return this.auth.deleteAccount(me.id, tx);
    });
    await this.auth.audit.record({ kind: 'account.deleted', actor: { id: me.id, name: r.displayName }, subject: r.displayName });
  }
}
