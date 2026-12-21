import { randomInt } from 'node:crypto';
import { Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { User } from '@apturo-timing/auth';
import {
  type CheckInRequest, type CheckInResponse, normalisePairingCode, PAIRING_ALPHABET, type PairingStatus,
  type StartPairingRequest, type StartPairingResponse,
} from '@apturo-timing/ledger-client';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { z } from 'zod';
import { generateKey, keyPrefix, sameHash, sha256 } from '../auth/keys.js';
import { LEDGER_CONFIG, type LedgerConfig } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { pairings, uploaderAdmins, uploaderKeys, uploaders, uploaderStatus } from '../db/schema.js';

type PairingRow = typeof pairings.$inferSelect;

/** How long a pairing code can be typed in. */
export const PAIRING_TTL_MS = 15 * 60_000;
const CODE_LENGTH = 6;

/** K7P4QX → K7P-4QX */
export const showCode = (c: string) => (c ? `${c.slice(0, 3)}-${c.slice(3)}` : '');

function newCode(): string {
  let c = '';
  for (let i = 0; i < CODE_LENGTH; i++) c += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
  return c;
}

/**
 * Uploaders getting their keys by themselves. Network mode: the uploader gets
 * a key and shows a code; the key starts working when a signed-in person types
 * the code into the console, who becomes the uploader's admin. Local mode: the
 * uploader is registered straight away (local mode trusts the course network).
 */
@Injectable()
export class PairingService {
  constructor(@Inject(DB) private readonly db: Db, @Inject(LEDGER_CONFIG) private readonly config: LedgerConfig) {}

  async start(req: z.output<typeof StartPairingRequest>): Promise<StartPairingResponse & { registered: boolean }> {
    // Codes nobody typed in are kept a day (so a late "expired" answer still works), then dropped.
    await this.db.delete(pairings).where(and(isNull(pairings.claimedAt), lt(pairings.expiresAt, new Date(Date.now() - 86_400_000))));
    const g = generateKey();
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);
    if (this.config.LEDGER_MODE === 'local') {
      const name = req.name ?? 'New uploader';
      const id = await this.db.transaction(async (tx) => {
        const [u] = await tx.insert(uploaders).values({ name, kind: 'timer', device: req.device ?? null }).returning();
        await tx.insert(uploaderKeys).values({ uploaderId: u!.id, prefix: g.prefix, hash: g.hash });
        return u!.id;
      });
      return { status: 'paired', code: '', expiresAt: expiresAt.toISOString(), uploader: { id, name }, key: g.key, registered: true };
    }
    for (let attempt = 0; ; attempt++) {
      const code = newCode();
      const done = await this.db.insert(pairings)
        .values({ code, keyPrefix: g.prefix, keyHash: g.hash, name: req.name ?? null, device: req.device ?? null, expiresAt })
        .onConflictDoNothing().returning({ id: pairings.id });
      if (done.length) return { status: 'waiting', code: showCode(code), expiresAt: expiresAt.toISOString(), uploader: null, key: g.key, registered: false };
      if (attempt > 5) throw new Error('Could not choose a free pairing code');
    }
  }

  /** The uploader asks, with the key it was given, whether its code has been typed in. */
  async status(key: string | null): Promise<PairingStatus> {
    const prefix = key && keyPrefix(key);
    if (!key || !prefix) throw new UnauthorizedException('Send the key from POST /v1/pairing as the bearer token');
    const [p] = await this.db.select({ p: pairings, name: uploaders.name }).from(pairings)
      .leftJoin(uploaders, eq(uploaders.id, pairings.uploaderId))
      .where(eq(pairings.keyPrefix, prefix));
    if (p && sameHash(p.p.keyHash, sha256(key))) {
      const uploader = p.p.uploaderId ? { id: p.p.uploaderId, name: p.name ?? '' } : null;
      const status = p.p.claimedAt ? 'paired' : p.p.expiresAt < new Date() ? 'expired' : 'waiting';
      return { status, code: showCode(p.p.code), expiresAt: p.p.expiresAt.toISOString(), uploader };
    }
    // Registered by itself in local mode (no pairing row): the key is already an uploader's.
    const [k] = await this.db.select({ id: uploaders.id, name: uploaders.name, hash: uploaderKeys.hash }).from(uploaderKeys)
      .innerJoin(uploaders, eq(uploaders.id, uploaderKeys.uploaderId))
      .where(and(eq(uploaderKeys.prefix, prefix), isNull(uploaderKeys.revokedAt)));
    if (k && sameHash(k.hash, sha256(key))) return { status: 'paired', code: '', expiresAt: new Date().toISOString(), uploader: { id: k.id, name: k.name } };
    throw new UnauthorizedException('Unknown key');
  }

  /** A code that's waiting, or 404. */
  async waiting(code: string): Promise<PairingRow> {
    const c = normalisePairingCode(code);
    const [p] = c.length === CODE_LENGTH
      ? await this.db.select().from(pairings).where(and(eq(pairings.code, c), isNull(pairings.claimedAt), gt(pairings.expiresAt, new Date())))
      : [];
    if (!p) throw new NotFoundException('No uploader is showing that code. Check it, or restart the uploader for a new one (codes last 15 minutes).');
    return p;
  }

  /**
   * A person typed the code in. Either a new uploader (they're its first admin)
   * or, with uploaderId, a new key for an uploader they look after (the caller checks that).
   */
  async claim(p: PairingRow, by: User | null, req: { name?: string; device?: string; uploaderId?: string }): Promise<{ uploaderId: string; created: boolean; keyPrefix: string }> {
    return this.db.transaction(async (tx) => {
      // Lock the code so two people typing it at once can't both have it.
      const [still] = await tx.select().from(pairings).where(and(eq(pairings.id, p.id), isNull(pairings.claimedAt))).for('update');
      if (!still) throw new NotFoundException('That code has just been used.');
      let uploaderId = req.uploaderId;
      if (!uploaderId) {
        const [u] = await tx.insert(uploaders).values({
          name: req.name ?? p.name ?? 'New uploader', kind: 'timer', device: req.device ?? p.device ?? null,
        }).returning();
        uploaderId = u!.id;
        if (by) await tx.insert(uploaderAdmins).values({ uploaderId, userId: by.id });
      }
      await tx.insert(uploaderKeys).values({ uploaderId, prefix: p.keyPrefix, hash: p.keyHash });
      await tx.update(pairings).set({ claimedAt: new Date(), claimedBy: by?.id ?? null, uploaderId }).where(eq(pairings.id, p.id));
      return { uploaderId, created: !req.uploaderId, keyPrefix: p.keyPrefix };
    });
  }

  async checkIn(uploaderId: string, req: z.output<typeof CheckInRequest>): Promise<CheckInResponse> {
    const row = {
      checkedInAt: new Date(),
      deviceConnected: req.deviceConnected ?? null,
      clockOffsetMs: req.clockOffsetMs ?? null,
      computerOffsetMs: req.computerOffsetMs ?? null,
      queued: req.queued ?? null,
      software: req.software ?? null,
      missed: req.missed?.length ? req.missed : null,
    };
    await this.db.insert(uploaderStatus).values({ uploaderId, ...row })
      .onConflictDoUpdate({ target: uploaderStatus.uploaderId, set: row });
    const [u] = await this.db.select({ id: uploaders.id, name: uploaders.name }).from(uploaders).where(eq(uploaders.id, uploaderId));
    return { serverTime: new Date().toISOString(), uploader: u! };
  }
}
