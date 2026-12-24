import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Browser, type Network, startNetwork } from './network.js';

let net: Network;
let mum: Browser;

beforeAll(async () => {
  net = await startNetwork({ RATE_LIMITS: 'on', PRIVACY_CONTACT: 'privacy@example.org' });
  mum = await net.person('Hine Ngata', 'hine@example.org');
});
afterAll(async () => { await net?.close(); });

describe('privacy and limits', () => {
  it('tells the privacy page who to ask, and that accounts are the ledger\'s', async () => {
    const info = await (await fetch(`${net.slalom.url}/v1/info`)).json() as { privacy: { ledgerPrivacyUrl: string } };
    expect(info.privacy).toMatchObject({ contact: 'privacy@example.org', privacyUrl: null, sessionDays: 14 });
    expect(info.privacy.ledgerPrivacyUrl).toMatch(/\/#\/privacy$/);
  });

  it('asks search engines not to index the API (entered lists and start lists name children)', async () => {
    const r = await fetch(`${net.slalom.url}/v1/public/events`);
    expect(r.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });

  it('limits guessing transfer codes: a wrong code costs a try', async () => {
    const tries = [];
    for (let i = 0; i < 11; i++) tries.push((await mum.api('POST', '/v1/me/paddlers/claim', { code: 'AAAA-AAAA' })).status);
    expect(tries.slice(0, 10).every((s) => s === 404 || s === 400)).toBe(true);
    const last = await mum.api('POST', '/v1/me/paddlers/claim', { code: 'AAAA-AAAA' });
    expect(last.status).toBe(429);
    expect(last.json.message).toMatch(/Too many tries/);
    // Other people aren't held up by it.
    const dad = await net.person('Rawiri Ngata', 'rawiri@example.org');
    expect((await dad.api('POST', '/v1/me/paddlers/claim', { code: 'AAAA-AAAA' })).status).not.toBe(429);
  });

  it('limits download links per address', async () => {
    let status = 0;
    for (let i = 0; i < 61 && status !== 429; i++) status = (await fetch(`${net.slalom.url}/v1/download/sd_${'a'.repeat(32)}`)).status;
    expect(status).toBe(429);
  });
});
