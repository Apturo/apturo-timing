import { createHash, randomBytes } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { EventPeople, JoinResponse, NewOfficialsLink } from '@apturo-timing/slalom-client';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import type { Actor, Person } from '../common/actor.js';
import { SLALOM_CONFIG, type SlalomConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { eventLinks, eventPeople, events, people } from '../db/schema.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Who is on an event (network mode). Whoever makes an event is its lead. Leads share an
 * officials' link (by message, or as a QR code at the course): anyone signed in who opens it
 * joins as an official. Leads can make others leads or take people off; an event always keeps
 * at least one lead.
 */
@Injectable()
export class PeopleService {
  constructor(@Inject(DB) private readonly db: Db, @Inject(SLALOM_CONFIG) private readonly config: SlalomConfig) {}

  /** The events a person is on, or null for every event (operators). */
  async eventsOf(p: Person): Promise<string[] | null> {
    if (p.operator) return null;
    const rows = await this.db.select({ id: eventPeople.eventId }).from(eventPeople).where(eq(eventPeople.personId, p.id));
    return rows.map((r) => r.id);
  }

  async addLead(eventId: string, p: Person): Promise<void> {
    await this.db.insert(eventPeople).values({ eventId, personId: p.id, role: 'lead', addedBy: p.name }).onConflictDoNothing();
  }

  async list(eventId: string, me: Person): Promise<EventPeople> {
    const rows = await this.db.select({ e: eventPeople, p: people }).from(eventPeople).innerJoin(people, eq(people.id, eventPeople.personId))
      .where(eq(eventPeople.eventId, eventId)).orderBy(asc(eventPeople.addedAt));
    const [link] = await this.db.select().from(eventLinks).where(eq(eventLinks.eventId, eventId));
    const mine = rows.find((r) => r.p.id === me.id)?.e.role ?? null;
    return {
      people: rows.map((r) => ({ personId: r.p.id, name: r.p.name, role: r.e.role, addedAt: r.e.addedAt.toISOString(), addedBy: r.e.addedBy })),
      link: link ? { madeBy: link.madeBy, madeAt: link.madeAt.toISOString() } : null,
      myRole: mine,
      operator: me.operator,
    };
  }

  /** A new officials' link, replacing any earlier one (which stops working). The whole link is shown once. */
  async newLink(eventId: string, by: Actor): Promise<NewOfficialsLink> {
    const token = `sj_${randomBytes(18).toString('base64url')}`;
    await this.db.insert(eventLinks).values({ eventId, tokenHash: sha256(token), madeBy: by.name })
      .onConflictDoUpdate({ target: eventLinks.eventId, set: { tokenHash: sha256(token), madeBy: by.name, madeAt: new Date() } });
    return { url: `${this.config.SLALOM_PUBLIC_URL}/#/join/${token}` };
  }

  async removeLink(eventId: string): Promise<void> {
    await this.db.delete(eventLinks).where(eq(eventLinks.eventId, eventId));
  }

  /** Open an officials' link: join the event as an official (someone already on it keeps their role). */
  async join(token: string, p: Person): Promise<JoinResponse> {
    const [link] = /^sj_[A-Za-z0-9_-]{24}$/.test(token) ? await this.db.select().from(eventLinks).where(eq(eventLinks.tokenHash, sha256(token))) : [];
    if (!link) throw new NotFoundException('This link doesn\'t work any more. Ask the event\'s lead for a new one.');
    await this.db.insert(eventPeople).values({ eventId: link.eventId, personId: p.id, role: 'official', addedBy: `the officials' link (${link.madeBy})` }).onConflictDoNothing();
    const [e] = await this.db.select({ name: events.name }).from(events).where(eq(events.id, link.eventId));
    return { eventId: link.eventId, eventName: e?.name ?? '' };
  }

  /** Make someone a lead or an official. */
  async setRole(eventId: string, personId: string, role: 'lead' | 'official'): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.select({ id: events.id }).from(events).where(eq(events.id, eventId)).for('update');
      const [m] = await tx.select().from(eventPeople).where(and(eq(eventPeople.eventId, eventId), eq(eventPeople.personId, personId)));
      if (!m) throw new NotFoundException('They\'re not on this event');
      if (role === 'official' && m.role === 'lead') await this.keepALead(tx, eventId, personId);
      await tx.update(eventPeople).set({ role }).where(and(eq(eventPeople.eventId, eventId), eq(eventPeople.personId, personId)));
    });
  }

  /** Take someone off the event (a lead, or anyone leaving it themselves). */
  async remove(eventId: string, personId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.select({ id: events.id }).from(events).where(eq(events.id, eventId)).for('update');
      const [m] = await tx.select().from(eventPeople).where(and(eq(eventPeople.eventId, eventId), eq(eventPeople.personId, personId)));
      if (!m) throw new NotFoundException('They\'re not on this event');
      if (m.role === 'lead') await this.keepALead(tx, eventId, personId);
      await tx.delete(eventPeople).where(and(eq(eventPeople.eventId, eventId), eq(eventPeople.personId, personId)));
    });
  }

  private async keepALead(tx: Parameters<Parameters<Db['transaction']>[0]>[0], eventId: string, personId: string): Promise<void> {
    const others = await tx.select({ id: eventPeople.personId }).from(eventPeople)
      .where(and(eq(eventPeople.eventId, eventId), eq(eventPeople.role, 'lead'), ne(eventPeople.personId, personId)));
    if (!others.length) throw new ConflictException('An event needs at least one lead: make someone else a lead first.');
  }

  /** The role of each event in a list, for the events list. */
  async rolesOn(p: Person, ids: string[]): Promise<Map<string, 'lead' | 'official'>> {
    if (!ids.length) return new Map();
    const rows = await this.db.select().from(eventPeople).where(and(eq(eventPeople.personId, p.id), inArray(eventPeople.eventId, ids)));
    return new Map(rows.map((r) => [r.eventId, r.role]));
  }
}
