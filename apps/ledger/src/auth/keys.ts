import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Uploader keys look like `ldg_<prefix>_<secret>`. The prefix is stored in the
 * clear so a key can be found and shown in lists; only a SHA-256 hash of the
 * whole key is stored, so a database leak doesn't reveal working keys.
 */
const KEY_RE = /^ldg_([0-9a-f]{12})_([A-Za-z0-9_-]{32})$/;

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export function generateKey(): { key: string; prefix: string; hash: string } {
  const prefix = randomBytes(6).toString('hex');
  const key = `ldg_${prefix}_${randomBytes(24).toString('base64url')}`;
  return { key, prefix, hash: sha256(key) };
}

/** A person's key for MCP clients: `apt_<prefix>_<secret>`, stored as a hash like uploader keys. */
const PERSONAL_RE = /^apt_([0-9a-f]{12})_([A-Za-z0-9_-]{32})$/;

export function generatePersonalKey(): { key: string; prefix: string; hash: string } {
  const prefix = randomBytes(6).toString('hex');
  const key = `apt_${prefix}_${randomBytes(24).toString('base64url')}`;
  return { key, prefix, hash: sha256(key) };
}

/** A read-only key for an app that follows the ledger: `ldr_<prefix>_<secret>`. */
const READ_RE = /^ldr_([0-9a-f]{12})_([A-Za-z0-9_-]{32})$/;

export function generateReadKey(): { key: string; prefix: string; hash: string } {
  const prefix = randomBytes(6).toString('hex');
  const key = `ldr_${prefix}_${randomBytes(24).toString('base64url')}`;
  return { key, prefix, hash: sha256(key) };
}

export function readKeyPrefix(key: string): string | null {
  return READ_RE.exec(key)?.[1] ?? null;
}

export function personalKeyPrefix(key: string): string | null {
  return PERSONAL_RE.exec(key)?.[1] ?? null;
}

export function keyPrefix(key: string): string | null {
  return KEY_RE.exec(key)?.[1] ?? null;
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Constant-time comparison of two secrets of any length. */
export function sameSecret(a: string, b: string): boolean {
  return sameHash(sha256(a), sha256(b));
}

export function bearer(header: string | undefined): string | null {
  const m = header ? /^Bearer\s+(\S+)$/i.exec(header) : null;
  return m?.[1] ?? null;
}
