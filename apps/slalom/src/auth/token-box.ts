import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Locks a person's ledger token with the sign-in cookie of the browser they signed in on. This app
 * keeps only a hash of that cookie, so nothing stored here can unlock the token: not a copy of the
 * database, not a backup, not even the app itself until that browser asks for something.
 * AES-256-GCM, with the key made from the cookie's 32 random bytes and tied to its session's hash.
 */
const keyFor = (cookieToken: string) => Buffer.from(hkdfSync('sha256', cookieToken, '', 'apturo-slalom ledger token v1', 32));

export function lock(secret: string, cookieToken: string, sessionHash: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyFor(cookieToken), iv);
  c.setAAD(Buffer.from(sessionHash));
  const body = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}

/** The token, or null if it was locked with another cookie or has been altered. */
export function unlock(locked: string, cookieToken: string, sessionHash: string): string | null {
  try {
    const b = Buffer.from(locked, 'base64url');
    const d = createDecipheriv('aes-256-gcm', keyFor(cookieToken), b.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(sessionHash));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}
