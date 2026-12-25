import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { User } from '@apturo-timing/auth';
import {
  type CreateUploaderRequest, type FiredResponse, type Impulse, type NewUploaderKey, ONLINE_WITHIN_MS, type UpdateUploaderRequest, type Uploader,
  type UploaderKey, type UploaderStatus, type UploaderWithKeys,
} from '@apturo-timing/ledger-client';
import { and, asc, desc, eq, gt, inArray, isNull, lt, max, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { generateKey } from '../auth/keys.js';
import { toImpulse } from '../impulses/impulses.service.js';
import { DB, type Db } from '../db/db.module.js';
import {
  impulses, organisationMembers, organisations, siteUploaders, uploaderAdmins, uploaderKeys, uploaders, uploaderStatus, users,
} from '../db/schema.js';

type UploaderRow = typeof uploaders.$inferSelect;
type KeyRow = typeof uploaderKeys.$inferSelect;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Who is asking. local: local mode (anyone on the LAN can do anything).
 * token: a script with the admin token. user: a signed-in person.
 */
export type Viewer = { kind: 'local' } | { kind: 'token' } | { kind: 'user'; user: User };

type StatusRow = typeof uploaderStatus.$inferSelect;
export const toStatus = (r: StatusRow, now = Date.now()): UploaderStatus => ({
  checkedInAt: r.checkedInAt.toISOString(),
  online: now - r.checkedInAt.getTime() < ONLINE_WITHIN_MS,
  deviceConnected: r.deviceConnected,
  // Device minus the uploader's computer, plus that computer minus the ledger: device minus the ledger.
  // Not known until both are (an uploader's first check-in can't say how its computer compares yet).
  clockOffsetMs: r.clockOffsetMs === null || r.computerOffsetMs === null ? null : r.clockOffsetMs + r.computerOffsetMs,
  queued: r.queued,
  software: r.software,
  // Gaps noticed before someone cleared the warnings are left out. noticedAt is on the uploader
  // computer's clock, so it's put on the ledger's (that computer's offset) before comparing.
  missed: (r.missed ?? []).filter((m) => !r.missedClearedAt || Date.parse(m.noticedAt) - (r.computerOffsetMs ?? 0) > r.missedClearedAt.getTime()),
  missedCleared: r.missedClearedAt ? { at: r.missedClearedAt.toISOString(), by: r.missedClearedBy } : null,
});

const toKey = (k: KeyRow): UploaderKey => ({
  id: k.id, prefix: k.prefix, createdAt: k.createdAt.toISOString(), revokedAt: k.revokedAt?.toISOString() ?? null,
});

/** Operators, scripts and local mode can manage every uploader. */
const manageAll = (v: Viewer) => v.kind !== 'user' || v.user.role === 'admin';

/** How many impulses an uploader's page starts with. */
const RECENT = 50;

@Injectable()
export class UploadersService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Register an uploader. A signed-in person becomes its first admin. */
  async create(req: z.output<typeof CreateUploaderRequest>, by: User | null): Promise<{ uploader: Uploader; key: NewUploaderKey }> {
    const id = await this.db.transaction(async (tx) => {
      const [s] = await tx
        .insert(uploaders)
        .values({ name: req.name, kind: req.kind, description: req.description ?? null, device: req.device ?? null })
        .returning();
      if (by) await tx.insert(uploaderAdmins).values({ uploaderId: s!.id, userId: by.id });
      return s!.id;
    });
    const key = await this.newKey(this.db, id);
    return { uploader: await this.one(id, by ? { kind: 'user', user: by } : { kind: 'token' }), key };
  }

  /**
   * Anyone can clone an uploader: same name (with "copy"), notes, device and
   * sites, but its own key and the person cloning as its admin. Impulses and
   * keys are never shared.
   */
  async clone(id: string, by: User | null): Promise<{ uploader: Uploader; key: NewUploaderKey }> {
    const from = await this.row(id);
    if (from.kind === 'manual') throw new ConflictException("The race sheet's own uploader can't be cloned");
    const newId = await this.db.transaction(async (tx) => {
      const [s] = await tx.insert(uploaders).values({
        name: `${from.name} (copy)`.slice(0, 100), kind: from.kind, description: from.description, device: from.device, clonedFrom: from.id,
      }).returning();
      if (by) await tx.insert(uploaderAdmins).values({ uploaderId: s!.id, userId: by.id });
      const sites = await tx.select({ siteId: siteUploaders.siteId }).from(siteUploaders).where(eq(siteUploaders.uploaderId, id));
      if (sites.length) await tx.insert(siteUploaders).values(sites.map((x) => ({ siteId: x.siteId, uploaderId: s!.id, addedBy: by?.id ?? null })));
      return s!.id;
    });
    const key = await this.newKey(this.db, newId);
    return { uploader: await this.one(newId, by ? { kind: 'user', user: by } : { kind: 'token' }), key };
  }

  /** Every uploader. Keys only for the ones the viewer can manage. */
  async list(viewer: Viewer, ids?: string[]): Promise<UploaderWithKeys[]> {
    const rows = await this.db.select().from(uploaders)
      .where(ids ? inArray(uploaders.id, ids) : undefined)
      .orderBy(asc(uploaders.createdAt));
    if (!rows.length) return [];
    const rowIds = rows.map((r) => r.id);
    const [admins, keys, last, orgs, statuses] = await Promise.all([
      this.db.select({ uploaderId: uploaderAdmins.uploaderId, id: users.id, name: users.displayName })
        .from(uploaderAdmins).innerJoin(users, eq(users.id, uploaderAdmins.userId))
        .where(and(inArray(uploaderAdmins.uploaderId, rowIds), isNull(users.disabledAt)))
        .orderBy(sql`lower(${users.displayName})`),
      this.db.select().from(uploaderKeys).where(inArray(uploaderKeys.uploaderId, rowIds)).orderBy(asc(uploaderKeys.createdAt)),
      this.db.select({ uploaderId: impulses.uploaderId, at: max(impulses.receivedAt) })
        .from(impulses).where(inArray(impulses.uploaderId, rowIds)).groupBy(impulses.uploaderId),
      this.db.selectDistinct({ uploaderId: uploaderAdmins.uploaderId, id: organisations.id, name: organisations.name })
        .from(uploaderAdmins)
        .innerJoin(organisationMembers, eq(organisationMembers.userId, uploaderAdmins.userId))
        .innerJoin(organisations, eq(organisations.id, organisationMembers.organisationId))
        .where(inArray(uploaderAdmins.uploaderId, rowIds))
        .orderBy(organisations.name),
      this.db.select().from(uploaderStatus).where(inArray(uploaderStatus.uploaderId, rowIds)),
    ]);
    return rows.map((s) => {
      const mine = admins.filter((a) => a.uploaderId === s.id).map((a) => ({ id: a.id, name: a.name }));
      const canManage = manageAll(viewer) || (viewer.kind === 'user' && mine.some((a) => a.id === viewer.user.id));
      return {
        id: s.id, name: s.name, kind: s.kind, description: s.description, device: s.device, createdAt: s.createdAt.toISOString(),
        admins: mine, canManage, organisations: orgs.filter((o) => o.uploaderId === s.id).map((o) => ({ id: o.id, name: o.name })),
        lastImpulseAt: last.find((l) => l.uploaderId === s.id)?.at?.toISOString() ?? null,
        status: ((st) => (st ? toStatus(st) : null))(statuses.find((x) => x.uploaderId === s.id)),
        keys: canManage ? keys.filter((k) => k.uploaderId === s.id).map(toKey) : [],
      };
    });
  }

  /** Fire to identify: impulses after `after` from real devices (not keyed in), from the last two minutes. */
  async fired(after: bigint | null): Promise<FiredResponse> {
    const [m] = await this.db.select({ m: max(impulses.seq) }).from(impulses);
    const top = m?.m ?? 0n;
    if (after === null) return { fired: [], lastSeq: top.toString() };
    const rows = await this.db.select({ seq: impulses.seq, uploaderId: impulses.uploaderId, channel: impulses.channel, receivedAt: impulses.receivedAt })
      .from(impulses).innerJoin(uploaders, eq(uploaders.id, impulses.uploaderId))
      .where(and(gt(impulses.seq, after), ne(uploaders.kind, 'manual'), gt(impulses.receivedAt, new Date(Date.now() - 120_000))))
      .orderBy(asc(impulses.seq)).limit(100);
    return {
      fired: rows.map((r) => ({ seq: r.seq.toString(), uploaderId: r.uploaderId, channel: r.channel, receivedAt: r.receivedAt.toISOString() })),
      lastSeq: (rows.length === 100 ? rows.at(-1)!.seq : [after, top, rows.at(-1)?.seq ?? 0n].reduce((a, b) => (b > a ? b : a))).toString(),
    };
  }

  /**
   * An uploader's impulses, for its page in the console: without afterSeq the latest
   * RECENT (oldest first), otherwise what arrived after it; with before, the RECENT that
   * arrived before that (for looking further back). Only its admins see them.
   */
  async impulses(id: string, after: bigint | null, before: bigint | null = null): Promise<{ impulses: Impulse[]; nextAfterSeq: string | null }> {
    await this.row(id);
    const rows = after === null
      ? (await this.db.select().from(impulses).where(before === null ? eq(impulses.uploaderId, id) : and(eq(impulses.uploaderId, id), lt(impulses.seq, before)))
        .orderBy(desc(impulses.seq)).limit(RECENT)).reverse()
      : await this.db.select().from(impulses).where(and(eq(impulses.uploaderId, id), gt(impulses.seq, after))).orderBy(asc(impulses.seq)).limit(200);
    return { impulses: rows.map(toImpulse), nextAfterSeq: (rows.at(-1)?.seq ?? after)?.toString() ?? null };
  }

  async one(id: string, viewer: Viewer): Promise<UploaderWithKeys> {
    const [u] = await this.list(viewer, [id]);
    if (!u) throw new NotFoundException('No uploader with that id');
    return u;
  }

  /** Throws unless the viewer may see this uploader's times: the same people who can change it. */
  async mustSee(id: string, viewer: Viewer): Promise<void> {
    try {
      await this.mustManage(id, viewer);
    } catch (e) {
      if (e instanceof ForbiddenException) throw new ForbiddenException("Only this uploader's admins can see its times.");
      throw e;
    }
  }

  /** Throws unless the viewer can change this uploader (one of its admins, an operator, the token, local mode). */
  async mustManage(id: string, viewer: Viewer): Promise<void> {
    await this.row(id);
    if (manageAll(viewer)) return;
    const [a] = await this.db.select().from(uploaderAdmins)
      .where(and(eq(uploaderAdmins.uploaderId, id), eq(uploaderAdmins.userId, (viewer as { user: User }).user.id)));
    if (!a) throw new ForbiddenException("Only this uploader's admins can change it. You can clone it to make your own.");
  }

  async update(id: string, patch: z.output<typeof UpdateUploaderRequest>): Promise<void> {
    const r = await this.row(id);
    if (r.kind === 'manual') throw new ConflictException("The race sheet's own uploader can't be changed");
    if (Object.keys(patch).length) await this.db.update(uploaders).set(patch).where(eq(uploaders.id, id));
  }

  /** Clear the missed-impulse warnings: gaps noticed up to now stop showing; new ones still do. */
  async clearMissed(id: string, by: string | null): Promise<boolean> {
    const r = await this.db.update(uploaderStatus).set({ missedClearedAt: new Date(), missedClearedBy: by })
      .where(eq(uploaderStatus.uploaderId, id)).returning({ id: uploaderStatus.uploaderId });
    return r.length > 0;
  }

  async addAdmin(id: string, user: User): Promise<void> {
    await this.db.insert(uploaderAdmins).values({ uploaderId: id, userId: user.id }).onConflictDoNothing();
  }

  /** An uploader always keeps at least one admin. */
  async removeAdmin(id: string, userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const all = await tx.select({ userId: uploaderAdmins.userId }).from(uploaderAdmins)
        .innerJoin(users, eq(users.id, uploaderAdmins.userId))
        .where(and(eq(uploaderAdmins.uploaderId, id), isNull(users.disabledAt)))
        .for('update');
      if (!all.some((a) => a.userId === userId)) throw new NotFoundException('They are not an admin of this uploader');
      if (all.length === 1) throw new ConflictException('An uploader always keeps at least one admin. Add another first.');
      await tx.delete(uploaderAdmins).where(and(eq(uploaderAdmins.uploaderId, id), eq(uploaderAdmins.userId, userId)));
    });
  }

  async createKey(uploaderId: string): Promise<NewUploaderKey> {
    await this.row(uploaderId);
    return this.newKey(this.db, uploaderId);
  }

  async revokeKey(uploaderId: string, keyId: string): Promise<void> {
    const done = await this.db
      .update(uploaderKeys)
      .set({ revokedAt: new Date() })
      .where(and(eq(uploaderKeys.id, keyId), eq(uploaderKeys.uploaderId, uploaderId), isNull(uploaderKeys.revokedAt)))
      .returning({ id: uploaderKeys.id });
    if (!done.length) throw new NotFoundException('No active key with that id on this uploader');
  }

  private async newKey(db: Db | Tx, uploaderId: string): Promise<NewUploaderKey> {
    const g = generateKey();
    const [k] = await db.insert(uploaderKeys).values({ uploaderId, prefix: g.prefix, hash: g.hash }).returning();
    return { ...toKey(k!), key: g.key };
  }

  private async row(id: string): Promise<UploaderRow> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('No uploader with that id');
    const [s] = await this.db.select().from(uploaders).where(eq(uploaders.id, id));
    if (!s) throw new NotFoundException('No uploader with that id');
    return s;
  }
}
