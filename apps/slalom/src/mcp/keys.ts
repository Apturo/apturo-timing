import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { type AssistantKey, AssistantKeyRequest, MAX_ASSISTANT_KEYS, type NewAssistantKey } from '@apturo-timing/slalom-client';
import { and, asc, count, eq, isNull, lt, or } from 'drizzle-orm';
import type { z } from 'zod';
import type { Person, SlalomRequest } from '../common/actor.js';
import { LIMITS, RateLimit } from '../common/rate-limit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { DB, type Db } from '../db/db.module.js';
import { assistantKeys, people } from '../db/schema.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const KEY = /^aps_([0-9a-f]{12})_[A-Za-z0-9_-]{32}$/;
/** "Last used" is written once a minute at most, so a busy assistant doesn't write on every call. */
const TOUCH_MS = 60_000;
/** A key rests once its person hasn't signed in for this long: this app only hears about closed accounts when people sign in. */
export const RESTS_AFTER_DAYS = 90;

type Row = typeof assistantKeys.$inferSelect;
const view = (k: Row): AssistantKey => ({ id: k.id, name: k.name, prefix: `aps_${k.prefix}`, readOnly: k.readOnly, createdAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null });

export interface KeyHolder { person: Person; keyId: string; keyName: string; readOnly: boolean; rested: boolean }

/** People's keys for AI assistants. A key works at /mcp and nowhere else. Only a hash is kept. */
@Injectable()
export class AssistantKeys {
  constructor(@Inject(DB) private readonly db: Db) {}

  async list(personId: string): Promise<AssistantKey[]> {
    return (await this.db.select().from(assistantKeys).where(and(eq(assistantKeys.personId, personId), isNull(assistantKeys.revokedAt))).orderBy(asc(assistantKeys.createdAt))).map(view);
  }

  async create(personId: string, req: { name: string; readOnly: boolean }): Promise<NewAssistantKey> {
    const prefix = randomBytes(6).toString('hex'), secret = `aps_${prefix}_${randomBytes(24).toString('base64url')}`;
    return this.db.transaction(async (tx) => {
      // One at a time per person, so two presses can't pass the limit.
      await tx.select({ id: people.id }).from(people).where(eq(people.id, personId)).for('update');
      const [n] = await tx.select({ n: count() }).from(assistantKeys).where(and(eq(assistantKeys.personId, personId), isNull(assistantKeys.revokedAt)));
      if (n!.n >= MAX_ASSISTANT_KEYS) throw new ConflictException({ message: `You have ${MAX_ASSISTANT_KEYS} keys, the most one person can. Remove one you no longer use first.` });
      const [k] = await tx.insert(assistantKeys).values({ personId, name: req.name, readOnly: req.readOnly, prefix, hash: sha256(secret) }).returning();
      return { key: view(k!), secret };
    });
  }

  async revoke(personId: string, id: string): Promise<void> {
    const r = await this.db.update(assistantKeys).set({ revokedAt: new Date() })
      .where(and(eq(assistantKeys.id, id), eq(assistantKeys.personId, personId), isNull(assistantKeys.revokedAt))).returning({ id: assistantKeys.id });
    if (!r.length) throw new NotFoundException('No such key. It may have been removed already.');
  }

  /** Whose key this is, or null if it's unknown or removed. */
  async holder(secret: string): Promise<KeyHolder | null> {
    const prefix = KEY.exec(secret)?.[1];
    if (!prefix) return null;
    const [r] = await this.db.select({ k: assistantKeys, p: people }).from(assistantKeys).innerJoin(people, eq(people.id, assistantKeys.personId))
      .where(and(eq(assistantKeys.prefix, prefix), isNull(assistantKeys.revokedAt)));
    if (!r || !timingSafeEqual(Buffer.from(r.k.hash, 'hex'), Buffer.from(sha256(secret), 'hex'))) return null;
    const now = Date.now(), stale = new Date(now - TOUCH_MS);
    const rested = now - r.p.lastSignInAt.getTime() > RESTS_AFTER_DAYS * 86_400_000;
    if (!rested && (!r.k.lastUsedAt || r.k.lastUsedAt < stale)) {
      await this.db.update(assistantKeys).set({ lastUsedAt: new Date(now) }).where(and(eq(assistantKeys.id, r.k.id), or(isNull(assistantKeys.lastUsedAt), lt(assistantKeys.lastUsedAt, stale))));
    }
    // Never an operator through a key: an assistant reaches only the races its person is on.
    return { person: { id: r.p.id, name: r.p.name, email: null, operator: false }, keyId: r.k.id, keyName: r.k.name, readOnly: r.k.readOnly, rested };
  }
}

/** Your keys (network mode). In local mode there are no accounts, and /mcp needs no key. */
@Controller('v1/me/assistant-keys')
export class AssistantKeysController {
  constructor(private readonly keys: AssistantKeys) {}

  private me(req: SlalomRequest): string {
    if (!req.person) throw new NotFoundException('Keys are only used in network mode: on this network an assistant connects without one');
    return req.person.id;
  }

  @Get()
  list(@Req() req: SlalomRequest) { return this.keys.list(this.me(req)); }

  @Post()
  @RateLimit(LIMITS.assistantKeys)
  create(@Req() req: SlalomRequest, @Body(new ZodPipe(AssistantKeyRequest)) b: z.output<typeof AssistantKeyRequest>) { return this.keys.create(this.me(req), b); }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Req() req: SlalomRequest, @Param('id', ParseUUIDPipe) id: string) { await this.keys.revoke(this.me(req), id); }
}
