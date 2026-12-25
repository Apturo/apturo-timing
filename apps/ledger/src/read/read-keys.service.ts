import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AuthService, type User } from '@apturo-timing/auth';
import type { CreateReadKeyRequest, NewReadKey, ReadKey } from '@apturo-timing/race-sheet';
import { and, asc, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import type { z } from 'zod';
import { generateReadKey, readKeyPrefix, sameHash, sha256 } from '../auth/keys.js';
import { DB, type Db } from '../db/db.module.js';
import { readKeys, readKeyUploaders, uploaders, users } from '../db/schema.js';

/** What a read-only key may read: every uploader, or only these. */
export type ReadScope = 'all' | ReadonlySet<string>;

/** "Last used" is only written once a minute per key, so a busy app doesn't write on every call. */
const TOUCH_MS = 60_000;

/** The most read keys at once, across the ledger. */
export const MAX_READ_KEYS = 50;

/**
 * Read-only keys for apps that follow the ledger (the slalom app). A key reads impulses and
 * uploaders, all of them or chosen ones, and can do nothing else: not the console, not MCP,
 * not post impulses. Operators make and revoke them; the whole key is shown once.
 */
@Injectable()
export class ReadKeysService {
  constructor(@Inject(DB) private readonly db: Db, private readonly auth: AuthService) {}

  async list(): Promise<ReadKey[]> {
    const rows = await this.db
      .select({ k: readKeys, by: users.displayName }).from(readKeys)
      .leftJoin(users, eq(users.id, readKeys.createdBy))
      .where(isNull(readKeys.revokedAt)).orderBy(asc(readKeys.createdAt));
    const ids = rows.map((r) => r.k.id);
    const links = ids.length
      ? await this.db.select({ keyId: readKeyUploaders.keyId, id: uploaders.id, name: uploaders.name })
        .from(readKeyUploaders).innerJoin(uploaders, eq(uploaders.id, readKeyUploaders.uploaderId))
        .where(inArray(readKeyUploaders.keyId, ids)).orderBy(asc(uploaders.name))
      : [];
    return rows.map(({ k, by }) => ({
      id: k.id, name: k.name, prefix: `ldr_${k.prefix}`, allUploaders: k.allUploaders,
      uploaders: links.filter((l) => l.keyId === k.id).map((l) => ({ id: l.id, name: l.name })),
      createdBy: by, createdAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null, appUrl: k.appUrl,
      manageUploaders: k.manageUploaders,
    }));
  }

  async create(by: User | undefined, req: z.output<typeof CreateReadKeyRequest>): Promise<NewReadKey> {
    const live = await this.db.$count(readKeys, isNull(readKeys.revokedAt));
    if (live >= MAX_READ_KEYS) throw new ConflictException(`There are ${MAX_READ_KEYS} read keys, the most a ledger can have. Revoke one you no longer use first.`);
    const wanted = [...new Set(req.uploaderIds)];
    if (!req.allUploaders) {
      const found = await this.db.select({ id: uploaders.id }).from(uploaders).where(inArray(uploaders.id, wanted));
      if (found.length !== wanted.length) throw new NotFoundException('One of those uploaders no longer exists');
    }
    const k = generateReadKey();
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx.insert(readKeys)
        .values({ name: req.name, prefix: k.prefix, hash: k.hash, allUploaders: req.allUploaders, createdBy: by?.id ?? null, appUrl: req.appUrl ?? null, manageUploaders: req.manageUploaders })
        .returning({ id: readKeys.id });
      if (!req.allUploaders) await tx.insert(readKeyUploaders).values(wanted.map((u) => ({ keyId: row!.id, uploaderId: u })));
      return row!.id;
    });
    await this.auth.audit.record({
      kind: 'read-key.created', subject: req.name,
      detail: { keyId: id, prefix: `ldr_${k.prefix}`, allUploaders: req.allUploaders, uploaderIds: req.allUploaders ? [] : wanted, appUrl: req.appUrl ?? null, manageUploaders: req.manageUploaders },
    });
    const key = (await this.list()).find((x) => x.id === id)!;
    return { key, secret: k.key };
  }

  async revoke(id: string): Promise<void> {
    const r = await this.db.update(readKeys).set({ revokedAt: new Date() })
      .where(and(eq(readKeys.id, id), isNull(readKeys.revokedAt)))
      .returning({ name: readKeys.name, prefix: readKeys.prefix });
    if (!r.length) throw new NotFoundException('No such key');
    await this.auth.audit.record({ kind: 'read-key.revoked', subject: r[0]!.name, detail: { keyId: id, prefix: `ldr_${r[0]!.prefix}` } });
  }

  /** What a key may read, or null if it's unknown or revoked. */
  async scope(key: string): Promise<ReadScope | null> {
    const prefix = readKeyPrefix(key);
    if (!prefix) return null;
    const [row] = await this.db.select().from(readKeys).where(and(eq(readKeys.prefix, prefix), isNull(readKeys.revokedAt)));
    if (!row || !sameHash(row.hash, sha256(key))) return null;
    const now = new Date();
    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > TOUCH_MS) {
      await this.db.update(readKeys).set({ lastUsedAt: now })
        .where(and(eq(readKeys.id, row.id), or(isNull(readKeys.lastUsedAt), lt(readKeys.lastUsedAt, new Date(now.getTime() - TOUCH_MS)))));
    }
    if (row.allUploaders) return 'all';
    const ups = await this.db.select({ id: readKeyUploaders.uploaderId }).from(readKeyUploaders).where(eq(readKeyUploaders.keyId, row.id));
    return new Set(ups.map((u) => u.id));
  }
}
