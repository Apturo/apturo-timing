import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AuthService, type User } from '@apturo-timing/auth';
import { MAX_PERSONAL_KEYS, type PersonalKey } from '@apturo-timing/race-sheet';
import { and, asc, count, eq, isNull, lt, or } from 'drizzle-orm';
import { generatePersonalKey, personalKeyPrefix, sameHash, sha256 } from '../auth/keys.js';
import { DB, type Db } from '../db/db.module.js';
import { personalKeys, users } from '../db/schema.js';

type KeyRow = typeof personalKeys.$inferSelect;
const toKey = (k: KeyRow): PersonalKey => ({
  id: k.id, name: k.name, prefix: `apt_${k.prefix}`, readOnly: k.readOnly,
  createdAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
});

/** Who a key belongs to, for the MCP server. */
export interface KeyHolder {
  user: User;
  keyId: string;
  keyName: string;
  readOnly: boolean;
}

/** "Last used" is only written once a minute per key, so busy clients don't write on every call. */
const TOUCH_MS = 60_000;

/**
 * People's keys for AI assistants (MCP clients). A key acts as its person
 * through the MCP tools and nothing else; it can't sign in to the console or
 * manage keys. Only a hash is stored, and the whole key is shown once.
 */
@Injectable()
export class PersonalKeysService {
  constructor(@Inject(DB) private readonly db: Db, private readonly auth: AuthService) {}

  async list(userId: string): Promise<PersonalKey[]> {
    const rows = await this.db.select().from(personalKeys)
      .where(and(eq(personalKeys.userId, userId), isNull(personalKeys.revokedAt))).orderBy(asc(personalKeys.createdAt));
    return rows.map(toKey);
  }

  async create(me: User, req: { name: string; readOnly: boolean }): Promise<{ key: PersonalKey; secret: string }> {
    const [n] = await this.db.select({ n: count() }).from(personalKeys).where(and(eq(personalKeys.userId, me.id), isNull(personalKeys.revokedAt)));
    if ((n?.n ?? 0) >= MAX_PERSONAL_KEYS) throw new ConflictException(`You have ${MAX_PERSONAL_KEYS} keys, the most one person can. Revoke one you no longer use first.`);
    const k = generatePersonalKey();
    const [row] = await this.db.insert(personalKeys).values({ userId: me.id, name: req.name, prefix: k.prefix, hash: k.hash, readOnly: req.readOnly }).returning();
    await this.auth.audit.record({ kind: 'key.created', subject: req.name, detail: { keyId: row!.id, prefix: `apt_${k.prefix}`, readOnly: req.readOnly } });
    return { key: toKey(row!), secret: k.key };
  }

  async revoke(userId: string, id: string): Promise<void> {
    const r = await this.db.update(personalKeys).set({ revokedAt: new Date() })
      .where(and(eq(personalKeys.id, id), eq(personalKeys.userId, userId), isNull(personalKeys.revokedAt)))
      .returning({ name: personalKeys.name, prefix: personalKeys.prefix });
    if (!r.length) throw new NotFoundException('No such key');
    await this.auth.audit.record({ kind: 'key.revoked', subject: r[0]!.name, detail: { keyId: id, prefix: `apt_${r[0]!.prefix}` } });
  }

  /** Every key of a person, e.g. when their account is deleted or turned off. */
  async revokeAll(userId: string, db: Db = this.db): Promise<void> {
    await db.update(personalKeys).set({ revokedAt: new Date() }).where(and(eq(personalKeys.userId, userId), isNull(personalKeys.revokedAt)));
  }

  /** The person behind a key, or null if it's unknown, revoked, or their account is turned off. */
  async holder(key: string): Promise<KeyHolder | null> {
    const prefix = personalKeyPrefix(key);
    if (!prefix) return null;
    const [row] = await this.db
      .select({ k: personalKeys, u: users }).from(personalKeys)
      .innerJoin(users, eq(users.id, personalKeys.userId))
      .where(and(eq(personalKeys.prefix, prefix), isNull(personalKeys.revokedAt), isNull(users.disabledAt)));
    if (!row || !sameHash(row.k.hash, sha256(key))) return null;
    const now = new Date();
    if (!row.k.lastUsedAt || now.getTime() - row.k.lastUsedAt.getTime() > TOUCH_MS) {
      await this.db.update(personalKeys).set({ lastUsedAt: now })
        .where(and(eq(personalKeys.id, row.k.id), or(isNull(personalKeys.lastUsedAt), lt(personalKeys.lastUsedAt, new Date(now.getTime() - TOUCH_MS)))));
    }
    return {
      user: { id: row.u.id, displayName: row.u.displayName, email: row.u.email, role: row.u.role },
      keyId: row.k.id, keyName: row.k.name, readOnly: row.k.readOnly,
    };
  }
}
