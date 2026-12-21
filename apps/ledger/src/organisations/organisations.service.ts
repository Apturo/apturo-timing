import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AuthService, type User } from '@apturo-timing/auth';
import type { Organisation, OrganisationDetail } from '@apturo-timing/race-sheet';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Limits } from '../common/limits.js';
import { DB, type Db } from '../db/db.module.js';
import { organisationMembers, organisations, uploaderAdmins, users } from '../db/schema.js';

type OrgRow = typeof organisations.$inferSelect;
const isOperator = (u: User) => u.role === 'admin';
const unique = (e: unknown) => (e as { code?: string; cause?: { code?: string } }).code === '23505' || (e as { cause?: { code?: string } }).cause?.code === '23505';

/**
 * Organisations are tags for finding things (a club's uploaders), never
 * permissions. Anyone can create one or tag themselves in and out. Only its
 * creator can rename it; operators can rename, merge and delete, to tidy up
 * misspellings and rogue names.
 */
@Injectable()
export class OrganisationsService {
  constructor(@Inject(DB) private readonly db: Db, private readonly auth: AuthService, private readonly limits: Limits) {}

  async list(me: User, ids?: string[]): Promise<Organisation[]> {
    const rows = await this.db
      .select({
        o: organisations,
        creator: users.displayName,
        members: sql<number>`(select count(*)::int from ${organisationMembers} m where m.organisation_id = ${organisations.id})`,
        uploaders: sql<number>`(select count(distinct a.uploader_id)::int from ${uploaderAdmins} a join ${organisationMembers} m on m.user_id = a.user_id where m.organisation_id = ${organisations.id})`,
        mine: sql<boolean>`exists (select 1 from ${organisationMembers} m where m.organisation_id = ${organisations.id} and m.user_id = ${me.id})`,
      })
      .from(organisations)
      .leftJoin(users, eq(users.id, organisations.createdBy))
      .where(ids ? inArray(organisations.id, ids) : undefined)
      .orderBy(sql`lower(${organisations.name})`);
    return rows.map((r) => ({
      id: r.o.id, name: r.o.name, createdBy: r.creator, createdAt: r.o.createdAt.toISOString(),
      memberCount: Number(r.members), uploaderCount: Number(r.uploaders), mine: !!r.mine,
      canRename: isOperator(me) || r.o.createdBy === me.id,
    }));
  }

  async one(id: string, me: User): Promise<Organisation> {
    const [o] = await this.list(me, [await this.rowId(id)]);
    return o!;
  }

  async detail(id: string, me: User): Promise<OrganisationDetail> {
    const organisation = await this.one(id, me);
    const members = await this.db.select({ id: users.id, name: users.displayName }).from(organisationMembers)
      .innerJoin(users, eq(users.id, organisationMembers.userId))
      .where(and(eq(organisationMembers.organisationId, id), isNull(users.disabledAt)))
      .orderBy(sql`lower(${users.displayName})`);
    const ups = await this.db.selectDistinct({ id: uploaderAdmins.uploaderId }).from(uploaderAdmins)
      .innerJoin(organisationMembers, eq(organisationMembers.userId, uploaderAdmins.userId))
      .where(eq(organisationMembers.organisationId, id));
    return { organisation, members, uploaderIds: ups.map((u) => u.id) };
  }

  private async row(id: string): Promise<OrgRow> {
    const [o] = /^[0-9a-f-]{36}$/i.test(id) ? await this.db.select().from(organisations).where(eq(organisations.id, id)) : [];
    if (!o) throw new NotFoundException('No such organisation');
    return o;
  }

  private async rowId(id: string): Promise<string> {
    return (await this.row(id)).id;
  }

  private async taken(name: string, except?: string): Promise<void> {
    const [o] = await this.db.select({ id: organisations.id, name: organisations.name }).from(organisations)
      .where(sql`lower(${organisations.name}) = lower(${name})${except ? sql` and ${organisations.id} <> ${except}` : sql``}`);
    if (o) throw new ConflictException(`There's already an organisation called ${o.name}. Tag yourself into it instead.`);
  }

  /** Create an organisation and tag yourself in. */
  async create(name: string, me: User): Promise<Organisation> {
    await this.limits.check('organisations', me);
    await this.taken(name);
    let id: string;
    try {
      id = await this.db.transaction(async (tx) => {
        const [o] = await tx.insert(organisations).values({ name, createdBy: me.id }).returning();
        await tx.insert(organisationMembers).values({ organisationId: o!.id, userId: me.id });
        return o!.id;
      });
    } catch (e) {
      if (unique(e)) await this.taken(name);
      throw e;
    }
    await this.auth.audit.record({ kind: 'organisation.created', subject: name });
    return this.one(id, me);
  }

  async rename(id: string, name: string, me: User): Promise<Organisation> {
    const o = await this.row(id);
    if (!isOperator(me) && o.createdBy !== me.id) throw new ForbiddenException('Only the person who created an organisation can rename it. Ask an operator if the name is wrong.');
    await this.taken(name, id);
    await this.db.update(organisations).set({ name }).where(eq(organisations.id, id));
    await this.auth.audit.record({ kind: 'organisation.renamed', subject: name, detail: { from: o.name } });
    return this.one(id, me);
  }

  async join(id: string, me: User): Promise<void> {
    await this.row(id);
    await this.db.insert(organisationMembers).values({ organisationId: id, userId: me.id }).onConflictDoNothing();
  }

  async leave(id: string, me: User): Promise<void> {
    await this.row(id);
    await this.db.delete(organisationMembers).where(and(eq(organisationMembers.organisationId, id), eq(organisationMembers.userId, me.id)));
  }

  /** Operators: everyone in `id` is tagged into `into` instead, and `id` goes. */
  async merge(id: string, into: string, me: User): Promise<void> {
    if (!isOperator(me)) throw new ForbiddenException('Only operators can merge organisations');
    if (id === into) throw new ConflictException('Choose a different organisation to merge into');
    const from = await this.row(id), to = await this.row(into);
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`insert into ${organisationMembers} (organisation_id, user_id, joined_at)
        select ${into}, user_id, joined_at from ${organisationMembers} where organisation_id = ${id} on conflict do nothing`);
      await tx.delete(organisations).where(eq(organisations.id, id));
    });
    await this.auth.audit.record({ kind: 'organisation.merged', subject: to.name, detail: { from: from.name } });
  }

  async remove(id: string, me: User): Promise<void> {
    if (!isOperator(me)) throw new ForbiddenException('Only operators can delete organisations');
    const o = await this.row(id);
    await this.db.delete(organisations).where(eq(organisations.id, id));
    await this.auth.audit.record({ kind: 'organisation.deleted', subject: o.name });
  }
}
