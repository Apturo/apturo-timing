import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { describe, expect, it } from 'vitest';
import { clearSessionCookie, sessionCookie, setSessionCookie } from './cookies.js';
import { guessDevice } from './service.js';
import { SoftAuthenticator } from './testing.js';

describe('session cookie', () => {
  it('is HttpOnly and Lax, Secure over https, and reads back', () => {
    const c = setSessionCookie('abc_DEF-123', { secure: true, maxAgeSeconds: 60 });
    expect(c).toBe('apturo_session=abc_DEF-123; Path=/; HttpOnly; SameSite=Lax; Max-Age=60; Secure');
    expect(setSessionCookie('x', { secure: false, maxAgeSeconds: 1 })).not.toMatch(/Secure/);
    expect(sessionCookie('theme=dark; apturo_session=abc_DEF-123; other=1')).toBe('abc_DEF-123');
    expect(sessionCookie('theme=dark')).toBeNull();
    expect(sessionCookie(undefined)).toBeNull();
    expect(clearSessionCookie({ secure: false })).toMatch(/Max-Age=0/);
  });
});

describe('device names', () => {
  it('names a passkey after the device', () => {
    expect(guessDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)')).toBe('iPhone');
    expect(guessDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('Mac');
    expect(guessDevice(undefined)).toBe('Passkey');
  });
});

describe('the test authenticator', () => {
  it('makes passkeys that SimpleWebAuthn accepts, and signs in with them', async () => {
    const origin = 'https://timing.example.org', rpID = 'timing.example.org';
    const a = new SoftAuthenticator(origin);
    const reg = await generateRegistrationOptions({ rpName: 'Test', rpID, userName: 'sam@example.org', attestationType: 'none' });
    const v = await verifyRegistrationResponse({ response: a.create(reg) as never, expectedChallenge: reg.challenge, expectedOrigin: origin, expectedRPID: rpID });
    expect(v.verified).toBe(true);
    const cred = v.registrationInfo!.credential;
    for (const expectCounter of [1, 2]) {
      const opts = await generateAuthenticationOptions({ rpID });
      const r = await verifyAuthenticationResponse({
        response: a.get(opts) as never, expectedChallenge: opts.challenge, expectedOrigin: origin, expectedRPID: rpID, credential: cred,
      });
      expect(r).toMatchObject({ verified: true, authenticationInfo: { newCounter: expectCounter } });
      cred.counter = r.authenticationInfo.newCounter;
    }
    // Another site's challenge is refused by the browser side too.
    await expect(verifyRegistrationResponse({ response: new SoftAuthenticator('https://evil.example').create(reg) as never, expectedChallenge: reg.challenge, expectedOrigin: origin, expectedRPID: rpID })).rejects.toThrow();
  });
});
