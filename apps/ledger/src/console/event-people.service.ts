import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AuthService, type User } from '@apturo-timing/auth';
import { simpleEmail } from '@apturo-timing/mail';
import type { AddPersonResponse, EventInvite, EventPeople, EventPerson, EventRole, Invitation } from '@apturo-timing/race-sheet';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { AuthedRequest } from '../auth/guards.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { hasWorkedWith, workedWith } from '../common/worked-with.js';
import { DB, type Db } from '../db/db.module.js';
import { eventInvites, eventMembers, events, users } from '../db/schema.js';

/**
 * Who is asking. Local mode and the admin token (scripts) can do everything;
 * in network mode it's the signed-in person.
 */
export type Who = { kind: 'everyone' } | { kind: 'user'; user: User };

/** What someone needs: to open the event (view), run the race sheet (run), or manage it (lead). */
export type Need = 'view' | 'run' | 'lead';

const ROLE_TEXT: Record<EventRole, string> = { lead: 'lead', official: 'official' };

/**
 * Event access in network mode: each event's leads and officials, people
 * invited by email who don't have an account yet, and the checks every event
 * endpoint makes. Site admins can open every event and act as its lead.
 */
@Injectable()
export class EventPeopleService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig,
    private readonly auth: AuthService,
  ) {}

  who(req: AuthedRequest): Who {
    if (this.config.LEDGER_MODE === 'local' || req.viaToken || !req.user) return { kind: 'everyone' };
    return { kind: 'user', user: req.user };
  }

  /** People on events are a network-mode feature. */
  networkOnly(): void {
    if (this.config.LEDGER_MODE !== 'network') throw new NotFoundException('People on events are only used in network mode');
  }

  /**
   * Your part in an event: 'lead' or 'official', or null if you can't open it.
   * Site admins, local mode and scripts count as lead.
   */
  async role(eventId: string, who: Who): Promise<EventRole | null> {
    if (who.kind === 'everyone') return 'lead';
    await this.claim(who.user);
    const [m] = await this.db.select({ role: eventMembers.role }).from(eventMembers)
      .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, who.user.id)));
    if (who.user.role === 'admin') return 'lead';
    return m?.role ?? null;
  }

  /** Throws 404 for no such event, 403 if you can't do this. Returns your role. */
  async require(eventId: string, who: Who, need: Need): Promise<EventRole> {
    if (!/^[0-9a-f-]{36}$/i.test(eventId)) throw new NotFoundException('No event with that id');
    const [e] = await this.db.select({ id: events.id }).from(events).where(eq(events.id, eventId));
    if (!e) throw new NotFoundException('No event with that id');
    const r = await this.role(eventId, who);
    if (!r) throw new ForbiddenException("You aren't on this event. Ask its lead to add you.");
    if (need === 'lead' && r !== 'lead') throw new ForbiddenException('Only the event lead can do this.');
    return r;
  }

  /** The events a person is on, with their role. */
  async memberships(userId: string): Promise<Map<string, EventRole>> {
    const rows = await this.db.select({ e: eventMembers.eventId, r: eventMembers.role }).from(eventMembers).where(eq(eventMembers.userId, userId));
    return new Map(rows.map((x) => [x.e, x.r]));
  }

  /** Someone invited to events by email now has an account: put them on those events. */
  async claim(user: User): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Invitations to existing accounts wait for them to accept.
      const pending = await tx.delete(eventInvites).where(and(sql`lower(${eventInvites.email}) = lower(${user.email})`, isNull(eventInvites.userId))).returning();
      for (const p of pending) {
        await tx.insert(eventMembers).values({ eventId: p.eventId, userId: user.id, role: p.role, addedBy: p.invitedBy })
          .onConflictDoNothing();
      }
    });
  }

  /** The person who creates an event leads it. */
  async addCreator(tx: Db | Parameters<Parameters<Db['transaction']>[0]>[0], eventId: string, who: Who): Promise<void> {
    if (who.kind === 'user') await tx.insert(eventMembers).values({ eventId, userId: who.user.id, role: 'lead', addedBy: who.user.id });
  }

  async people(eventId: string, myRole: EventRole, who: Who): Promise<EventPeople> {
    const people = await this.members(eventId);
    const inviter = alias(users, 'inviter');
    const inv = await this.db.select({ i: eventInvites, by: inviter.displayName }).from(eventInvites)
      .leftJoin(inviter, eq(inviter.id, eventInvites.invitedBy))
      .where(eq(eventInvites.eventId, eventId)).orderBy(asc(eventInvites.createdAt));
    const invites: EventInvite[] = inv.map((r) => ({
      id: r.i.id, email: r.i.email, role: r.i.role, invitedBy: r.by ?? null, createdAt: r.i.createdAt.toISOString(),
    }));
    const on = new Set(people.map((p) => p.userId));
    // Leads pick from people they've worked with; operators (and scripts) from everyone.
    const pool = myRole !== 'lead' ? []
      : who.kind === 'everyone' || who.user.role === 'admin' ? await this.auth.activeUsers()
      : await workedWith(this.db, who.user.id);
    const others = pool.filter((u) => !on.has(u.id)).map((u) => ({ id: u.id, displayName: u.displayName, email: u.email }));
    return { people, invites, others };
  }

  private async members(eventId: string): Promise<EventPerson[]> {
    const rows = await this.db.select({ m: eventMembers, u: users }).from(eventMembers)
      .innerJoin(users, eq(users.id, eventMembers.userId))
      .where(and(eq(eventMembers.eventId, eventId), sql`${users.disabledAt} is null`))
      .orderBy(sql`${eventMembers.role} = 'official'`, sql`lower(${users.displayName})`);
    return rows.map((r) => ({ userId: r.u.id, displayName: r.u.displayName, email: r.u.email, role: r.m.role, addedAt: r.m.addedAt.toISOString() }));
  }

  private async person(eventId: string, userId: string): Promise<EventPerson> {
    const p = (await this.members(eventId)).find((x) => x.userId === userId);
    if (!p) throw new NotFoundException("That person isn't on this event");
    return p;
  }

  /**
   * Add someone: a person on the site joins straight away (and is told by
   * email); anyone else is invited to make an account and joins when they do.
   */
  async add(eventId: string, req: { userId?: string; email?: string; role: EventRole }, who: Who): Promise<AddPersonResponse> {
    const by = who.kind === 'user' ? who.user : null;
    const [ev] = await this.db.select({ name: events.name }).from(events).where(eq(events.id, eventId));
    const eventName = ev!.name;
    const site = this.auth.siteName;
    const existing = req.userId
      ? (await this.auth.activeUsers()).find((u) => u.id === req.userId)
      : await this.auth.findByEmail(req.email!);
    // Operators and scripts can add anyone straight away; leads, people they've worked with.
    const trusted = !by || by.role === 'admin' || (!!existing && await hasWorkedWith(this.db, by.id, existing.id));
    if (req.userId && (!existing || !trusted)) throw new NotFoundException("You can pick people you've worked with. Invite anyone else by email.");
    if (existing && trusted && 'removed' in existing && existing.removed) {
      throw new ConflictException(`${existing.displayName} was removed from this site. Ask a site admin to restore them.`);
    }

    if (existing && !trusted) return this.inviteAccount(eventId, eventName, existing, req.role, by!, req.email!.trim());

    if (existing) {
      const done = await this.db.insert(eventMembers).values({ eventId, userId: existing.id, role: req.role, addedBy: by?.id ?? null })
        .onConflictDoNothing().returning();
      if (!done.length) throw new ConflictException(`${existing.displayName} is already on this event`);
      await this.changed(eventId);
      await this.auth.audit.record({ kind: 'event.person.added', subject: existing.email, detail: { eventId, event: eventName, role: req.role } });
      const added = await this.person(eventId, existing.id);
      if (by?.id === existing.id) return { added, invited: null, emailed: false, emailError: null };
      const url = `${this.auth.origin}/#/events/${eventId}`;
      const sent = await this.auth.trySend(simpleEmail({
        to: existing.email,
        subject: `You've been added to an event on ${site}`,
        heading: `You're on an event`,
        paragraphs: [`${by?.displayName ?? 'An operator'} has added you to the event “${eventName}” on ${site}, as ${req.role === 'lead' ? 'a lead' : 'an official'}.`],
        button: { label: 'Open the race', url },
        footer: `Sign in with your passkey as usual. You're getting this because you have an account on ${site}.`,
      }));
      return { added, invited: null, ...sent };
    }

    const email = req.email!.trim();
    await this.db.transaction(async (tx) => {
      await tx.delete(eventInvites).where(and(eq(eventInvites.eventId, eventId), sql`lower(${eventInvites.email}) = lower(${email})`));
      await tx.insert(eventInvites).values({ eventId, email, role: req.role, invitedBy: by?.id ?? null });
    });
    const intro = `${by?.displayName ?? 'A site admin'} has invited you to help run ${eventName} on ${site}, as ${req.role === 'lead' ? 'a lead' : 'an official'}.`;
    let url: string | null = null, sent: { emailed: boolean; emailError: string | null };
    if (!by || by.role === 'admin') {
      // Site admins (and scripts) can invite anyone and see the link, as on the People page.
      const r = await this.auth.invite({ email, role: 'user' }, by, { intro });
      url = r.url;
      sent = r;
    } else {
      sent = await this.auth.inviteForEvent(email, by, intro);
    }
    await this.changed(eventId);
    await this.auth.audit.record({ kind: 'event.invited', subject: email, detail: { eventId, event: eventName, role: req.role } });
    return { added: null, invited: { email, url, emailed: sent.emailed, emailError: sent.emailError }, emailed: sent.emailed, emailError: sent.emailError };
  }

  /**
   * Someone with an account the lead hasn't worked with: an invitation they
   * accept or decline. The answer looks the same as inviting an email with no
   * account, so it doesn't tell the lead whether the email has one.
   */
  private async inviteAccount(eventId: string, eventName: string, u: User & { removed?: boolean }, role: EventRole, by: User, email: string): Promise<AddPersonResponse> {
    const site = this.auth.siteName;
    if (!u.removed) {
      await this.db.transaction(async (tx) => {
        await tx.delete(eventInvites).where(and(eq(eventInvites.eventId, eventId), sql`lower(${eventInvites.email}) = lower(${email})`));
        await tx.insert(eventInvites).values({ eventId, email, role, invitedBy: by.id, userId: u.id });
      });
    }
    const sent = u.removed ? { emailed: true, emailError: null } : await this.auth.trySend(simpleEmail({
      to: u.email,
      subject: `${by.displayName} invited you to help run an event on ${site}`,
      heading: 'An invitation to help run an event',
      paragraphs: [
        `${by.displayName} has invited you to help run the event “${eventName}” on ${site}, as ${role === 'lead' ? 'a lead' : 'an official'}.`,
        `Open your events to accept or decline. If you don't know ${by.displayName}, decline it.`,
      ],
      button: { label: 'See the invitation', url: `${this.auth.origin}/#/` },
      footer: `Event names are written by whoever made the event. You're getting this because you have an account on ${site}.`,
    }));
    await this.changed(eventId);
    await this.auth.audit.record({ kind: 'event.invited', subject: email, detail: { eventId, event: eventName, role, account: true } });
    return { added: null, invited: { email, url: null, emailed: sent.emailed, emailError: sent.emailError }, emailed: sent.emailed, emailError: sent.emailError };
  }

  /** Invitations waiting for this person to accept. */
  async invitations(user: User): Promise<Invitation[]> {
    const inviter = alias(users, 'inviter');
    const rows = await this.db.select({ i: eventInvites, name: events.name, date: events.date, by: inviter.displayName }).from(eventInvites)
      .innerJoin(events, eq(events.id, eventInvites.eventId))
      .leftJoin(inviter, eq(inviter.id, eventInvites.invitedBy))
      .where(eq(eventInvites.userId, user.id)).orderBy(asc(eventInvites.createdAt));
    return rows.map((r) => ({
      id: r.i.id, eventId: r.i.eventId, eventName: r.name, eventDate: r.date, role: r.i.role, invitedBy: r.by ?? null, createdAt: r.i.createdAt.toISOString(),
    }));
  }

  /** Accept (join the event) or decline an invitation. */
  async answer(user: User, inviteId: string, accept: boolean): Promise<{ eventId: string }> {
    if (!/^[0-9a-f-]{36}$/i.test(inviteId)) throw new NotFoundException('No such invitation');
    const inv = await this.db.transaction(async (tx) => {
      const [i] = await tx.delete(eventInvites).where(and(eq(eventInvites.id, inviteId), eq(eventInvites.userId, user.id))).returning();
      if (!i) throw new NotFoundException('No such invitation (it may have been cancelled)');
      if (accept) await tx.insert(eventMembers).values({ eventId: i.eventId, userId: user.id, role: i.role, addedBy: i.invitedBy }).onConflictDoNothing();
      return i;
    });
    await this.changed(inv.eventId);
    await this.auth.audit.record({ kind: accept ? 'event.invite.accepted' : 'event.invite.declined', subject: user.email, detail: { eventId: inv.eventId, role: inv.role } });
    return { eventId: inv.eventId };
  }

  async setRole(eventId: string, userId: string, role: EventRole): Promise<EventPerson> {
    await this.db.transaction(async (tx) => {
      const [m] = await tx.select().from(eventMembers).where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId))).for('update');
      if (!m) throw new NotFoundException("That person isn't on this event");
      if (m.role === 'lead' && role !== 'lead') await this.keepALead(tx, eventId, userId);
      await tx.update(eventMembers).set({ role }).where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)));
    });
    await this.changed(eventId);
    const p = await this.person(eventId, userId);
    await this.auth.audit.record({ kind: 'event.person.role', subject: p.email, detail: { eventId, role } });
    return p;
  }

  async remove(eventId: string, userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [m] = await tx.select().from(eventMembers).where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId))).for('update');
      if (!m) throw new NotFoundException("That person isn't on this event");
      if (m.role === 'lead') await this.keepALead(tx, eventId, userId);
      await tx.delete(eventMembers).where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)));
    });
    await this.changed(eventId);
    const [u] = await this.db.select({ email: users.email }).from(users).where(eq(users.id, userId));
    await this.auth.audit.record({ kind: 'event.person.removed', subject: u?.email ?? userId, detail: { eventId } });
  }

  async cancelInvite(eventId: string, inviteId: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(inviteId)) throw new NotFoundException('No such invite');
    const r = await this.db.delete(eventInvites).where(and(eq(eventInvites.eventId, eventId), eq(eventInvites.id, inviteId))).returning();
    if (!r.length) throw new NotFoundException('No such invite (they may have joined already)');
    await this.changed(eventId);
    await this.auth.audit.record({ kind: 'event.invite.cancelled', subject: r[0]!.email, detail: { eventId } });
  }

  private async keepALead(tx: Parameters<Parameters<Db['transaction']>[0]>[0], eventId: string, userId: string): Promise<void> {
    const others = await tx.select({ u: eventMembers.userId }).from(eventMembers)
      .innerJoin(users, eq(users.id, eventMembers.userId))
      .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.role, 'lead'), ne(eventMembers.userId, userId), sql`${users.disabledAt} is null`));
    if (!others.length) throw new ConflictException(`An event needs a ${ROLE_TEXT.lead}. Make someone else lead first.`);
  }

  /** Wake open screens of this event, so they notice changes to who can see it. */
  private async changed(eventId: string): Promise<void> {
    await this.db.execute(sql`select pg_notify('console_action', ${eventId})`);
  }
}
