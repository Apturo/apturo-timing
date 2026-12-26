import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Browser, type Network, startNetwork } from './network.js';

let net: Network;
let bea: Browser, pat: Browser;
beforeAll(async () => {
  net = await startNetwork();
  bea = await net.person('Bea', 'bea@example.org');
  pat = await net.person('Pat', 'pat@example.org');
});
afterAll(async () => net?.close());

/** Sign in again, starting from a page: what the ledger is asked for, and where they end up. */
async function signIn(b: Browser, next?: string): Promise<{ scope: string; app: any; to: string }> {
  const go = await b.fetch(`${net.slalom.url}/auth/sign-in${next === undefined ? '' : `?next=${encodeURIComponent(next)}`}`);
  const scope = new URL(go.headers.get('location')!).searchParams.get('scope')!;
  const toConsole = await b.fetch(go.headers.get('location')!);
  const id = /([0-9a-f-]{36})$/.exec(toConsole.headers.get('location')!)![1];
  const app = (await b.ledger('GET', `/v1/oauth/requests/${id}`)).json;
  const back = new URL((await b.ledger('POST', `/v1/oauth/requests/${id}/approve`)).json.redirect);
  const done = await b.fetch(`${net.slalom.url}${back.pathname}${back.search}`);
  expect(done.status).toBe(302);
  return { scope, app, to: done.headers.get('location')! };
}

describe('the public side', () => {
  it('signs paddlers in without asking for their uploaders or sites', async () => {
    for (const place of ['/#/e/club-race-2027', '/#/e/club-race-2027/enter/1', '/#/events', '/#/paddlers']) {
      expect(await signIn(pat, place)).toMatchObject({ scope: 'openid profile email', app: { uploaders: false, sites: false }, to: place });
    }
    // Organisers' pages still ask, and so does signing in again from one.
    const look = async () => (await pat.fetch(`${net.slalom.url}/v1/uploaders`)).headers.get('x-uploaders-look-only');
    expect(await look()).toBe('sign-in');
    expect(await signIn(pat, '/#/uploaders')).toMatchObject({ scope: 'openid profile email uploaders sites', app: { uploaders: true }, to: '/#/uploaders' });
    expect(await look()).toBeNull();
  });

  it('brings someone who has just made an account to the events, not the organisers\' pages', async () => {
    expect(await signIn(pat)).toMatchObject({ scope: 'openid profile email', to: '/#/events' });
  });

  it('knows who runs or helps with a race', async () => {
    const is = async (b: Browser) => (await b.api('GET', '/v1/me')).json.person.organiser;
    expect([await is(bea), await is(pat)]).toEqual([false, false]);
    const race = (await bea.api('POST', '/v1/events', { name: 'Club race' })).json;
    expect([await is(bea), await is(pat)]).toEqual([true, false]);
    const link = await bea.api('POST', `/v1/events/${race.event.id}/link`);
    expect((await pat.api('POST', '/v1/join', { token: link.json.url.split('/').pop() })).status).toBeLessThan(300);
    expect(await is(pat)).toBe(true);
  });
});
