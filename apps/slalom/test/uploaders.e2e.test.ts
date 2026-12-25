import { randomBytes } from 'node:crypto';
import { startTestLedger } from '@apturo-timing/ledger/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lock, unlock } from '../src/auth/token-box.js';
import { startTestSlalom } from '../src/testing.js';
import { type Browser, type Network, startNetwork } from './network.js';

/** An id nothing has. */
const NOBODY = '00000000-0000-4000-8000-000000000000';
let net: Network;
let bea: Browser, cal: Browser;

beforeAll(async () => {
  net = await startNetwork();
  bea = await net.person('Bea', 'bea@example.org');
  cal = await net.person('Cal', 'cal@example.org');
});
afterAll(async () => net?.close());

/** An uploader asking to be paired: the code it shows. */
const waiting = async () => (await (await fetch(`${net.ledgerUrl}/v1/pairing`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Box' }) })).json() as any).code as string;
const until = async (f: () => Promise<boolean>) => { for (let i = 0; i < 100 && !(await f()); i++) await new Promise((r) => setTimeout(r, 20)); };

describe('looking after uploaders from the slalom app', () => {
  it('adds one with its code, and it belongs to the person signed in', async () => {
    const r = await bea.api('POST', '/v1/uploaders/pair', { code: await waiting(), name: 'Finish box' });
    expect(r.status).toBe(200);
    const id = r.json.id;
    expect((await bea.api('PATCH', `/v1/uploaders/${id}`, { name: 'Finish line' })).json.name).toBe('Finish line');
    expect((await bea.ledger('GET', `/v1/uploaders/${id}`)).json).toMatchObject({ name: 'Finish line', admins: [expect.objectContaining({ name: 'Bea' })] });
    expect((await bea.api('GET', '/v1/uploaders')).json.map((u: any) => u.name)).toEqual(['Finish line']);
    expect((await bea.api('GET', `/v1/uploaders/${id}/impulses`)).json.impulses).toEqual([]);
    expect((await bea.api('GET', '/v1/uploaders/fired')).json.fired).toEqual([]);
    // The ledger decides: someone else sees it but can't change it, and is told why.
    expect((await cal.api('GET', `/v1/uploaders/${id}`)).status).toBe(200);
    const no = await cal.api('PATCH', `/v1/uploaders/${id}`, { name: 'Mine' });
    expect(no.status).toBe(403);
    expect(no.json.signInAgain).toBeUndefined();
    expect(no.json.message).toBeTruthy();
    // The ledger only adds people you've worked with: its refusal comes through in its own words.
    const stranger = await bea.api('POST', `/v1/uploaders/${id}/admins`, { email: 'cal@example.org' });
    expect(stranger.status).toBeGreaterThanOrEqual(400);
    expect(stranger.json.message).toBeTruthy();
    const both = (await bea.api('POST', '/v1/uploaders/pair', { code: await waiting(), name: 'Shared box' })).json.id;
    await net.ledger.sql(`insert into ledger.uploader_admins (uploader_id, user_id) select $1, id from auth.users where email = 'cal@example.org'`, [both]);
    // Shared with Cal by email, then taken back.
    const shared = await bea.api('POST', `/v1/uploaders/${id}/admins`, { email: 'cal@example.org' });
    expect(shared.json.admins).toHaveLength(2);
    expect((await cal.api('PATCH', `/v1/uploaders/${id}`, { name: 'Ours' })).status).toBe(200);
    const calId = shared.json.admins.find((a: any) => a.name === 'Cal').id;
    expect((await bea.api('DELETE', `/v1/uploaders/${id}/admins/${calId}`)).json.admins).toHaveLength(1);
    // Its key can be stopped from here.
    const key = (await bea.api('GET', `/v1/uploaders/${id}`)).json.keys[0].id;
    expect((await bea.api('DELETE', `/v1/uploaders/${id}/keys/${key}`)).status).toBe(204);
    expect((await bea.api('POST', '/v1/uploaders/pair', { code: 'ZZZZ-ZZZZ' })).status).toBeGreaterThanOrEqual(400);
  });

  it('says where an uploader is used', async () => {
    const id = (await bea.api('POST', '/v1/uploaders/pair', { code: await waiting(), name: 'Start box' })).json.id;
    const site = (await bea.ledger('POST', '/v1/console/sites', { name: 'Mangahao', location: 'Shannon', timeZone: 'Pacific/Auckland' })).json.id;
    const used = async () => Number((await net.ledger.sql('select count(*) n from console.site_uploaders where uploader_id = $1', [id])).rows[0].n);
    expect((await bea.api('PUT', `/v1/console/sites/${site}/uploaders/${id}`)).status).toBe(204);
    expect(await used()).toBe(1);
    expect((await bea.api('GET', '/v1/info/sites')).json.find((s: any) => s.id === site).linkedUploaderIds).toEqual([id]);
    expect((await bea.api('DELETE', `/v1/console/sites/${site}/uploaders/${id}`)).status).toBe(204);
    expect(await used()).toBe(0);
  });

  it('needs signing in, from this app\'s own pages', async () => {
    expect((await fetch(`${net.slalom.url}/v1/uploaders`)).status).toBe(401);
    const evil = await bea.fetch(`${net.slalom.url}/v1/uploaders/pair`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{"code":"ABCD-EFGH"}' });
    expect(evil.status).toBe(403);
  });

  it('never shows the ledger\'s token to the browser, and keeps it locked with the cookie', async () => {
    const { rows } = await net.slalom.sql('select token_hash, ledger_token from slalom.sessions');
    for (const r of rows) {
      expect(r.ledger_token).toBeTruthy();
      expect(Buffer.from(r.ledger_token, 'base64url').toString('latin1')).not.toContain('ato_');
      expect(unlock(r.ledger_token, r.token_hash, r.token_hash)).toBeNull();
    }
    expect(JSON.stringify((await bea.api('GET', '/v1/me')).json)).not.toContain('ato_');
    // One person's locked token moved onto another's sign-in is no use.
    const calHash = rows[1].token_hash, before = rows[1].ledger_token;
    await net.slalom.sql('update slalom.sessions set ledger_token = $1 where token_hash = $2', [rows[0].ledger_token, calHash]);
    expect((await cal.api('PATCH', `/v1/uploaders/${NOBODY}`, { name: 'x' })).json.signInAgain).toBe(true);
    await net.slalom.sql('update slalom.sessions set ledger_token = $1 where token_hash = $2', [before, calHash]);
    expect((await cal.api('GET', '/v1/uploaders')).status).toBe(200);
  });

  it('asks people who signed in before this, or whose permission ended, to sign in again', async () => {
    const dee = await net.person('Dee', 'dee@example.org');
    await net.ledger.sql(`delete from ledger.sign_in_tokens where user_id = (select id from auth.users where email = 'dee@example.org')`);
    // They can still look: what the app's own key may read, theirs marked as theirs, nothing to change.
    for (let i = 0; i < 2; i++) {
      const r = await dee.fetch(`${net.slalom.url}/v1/uploaders`);
      expect(r.status).toBe(200);
      expect(r.headers.get('x-uploaders-look-only')).toBe('sign-in');
      const list = await r.json() as any[];
      expect(list.length).toBeGreaterThan(0);
      expect(list.every((u) => !u.canManage && !u.keys.length && !u.admins.length)).toBe(true);
      const one = await dee.api('GET', `/v1/uploaders/${list[0].id}`);
      expect(one.json).toMatchObject({ id: list[0].id, canManage: false });
      expect((await dee.api('GET', '/v1/uploaders/fired')).status).toBe(200);
      for (const [m, p, b] of [['PATCH', `/v1/uploaders/${list[0].id}`, { name: 'x' }], ['POST', '/v1/uploaders/pair', { code: 'ABCD-EFGH' }], ['GET', `/v1/uploaders/${list[0].id}/impulses`]] as const) {
        expect(await dee.api(m, p, b)).toMatchObject({ status: 403, json: { signInAgain: true } });
      }
    }
    expect((await dee.api('GET', '/v1/me')).json.person.name).toBe('Dee'); // still signed in for everything else
    expect((await dee.api('GET', '/v1/events')).status).toBe(200);
  });

  it('ends the permission on the ledger when they sign out', async () => {
    const eve = await net.person('Eve', 'eve@example.org');
    const tokens = async () => Number((await net.ledger.sql(`select count(*) n from ledger.sign_in_tokens where user_id = (select id from auth.users where email = 'eve@example.org')`)).rows[0].n);
    expect(await tokens()).toBe(1);
    expect((await eve.api('POST', '/auth/sign-out')).status).toBe(204);
    await until(async () => (await tokens()) === 0);
    expect(await tokens()).toBe(0);
    expect((await net.slalom.sql('select ledger_token from slalom.sessions where ended_at is not null')).rows).toEqual([{ ledger_token: null }]);
  });

  it('signing in again replaces the browser\'s old sign-in and its permission', async () => {
    const fay = await net.person('Fay', 'fay@example.org');
    const go = await fay.fetch(`${net.slalom.url}/auth/sign-in?next=/`);
    const id = (await fay.fetch(go.headers.get('location')!)).headers.get('location')!.split('/').pop()!;
    const back = new URL((await fay.ledger('POST', `/v1/oauth/requests/${id}/approve`)).json.redirect);
    expect((await fay.fetch(`${net.slalom.url}${back.pathname}${back.search}`)).status).toBe(302);
    expect((await fay.api('GET', '/v1/uploaders')).status).toBe(200);
    const live = async () => Number((await net.ledger.sql(`select count(*) n from ledger.sign_in_tokens where user_id = (select id from auth.users where email = 'fay@example.org')`)).rows[0].n);
    await until(async () => (await live()) === 1);
    expect(await live()).toBe(1);
    expect((await net.slalom.sql(`select count(*)::int n from slalom.sessions s join slalom.people p on p.id = s.person_id where p.name = 'Fay' and s.ended_at is null`)).rows[0].n).toBe(1);
  });

  it('says when the ledger doesn\'t let the app change uploaders, instead of sending people to sign in again', async () => {
    await net.ledger.sql('update ledger.read_keys set manage_uploaders = false');
    try {
      const gus = await net.person('Gus', 'gus@example.org');
      const r = await gus.fetch(`${net.slalom.url}/v1/uploaders`);
      expect([r.status, r.headers.get('x-uploaders-look-only')]).toEqual([200, 'not-given']);
      const no = await gus.api('POST', '/v1/uploaders/pair', { code: 'ABCD-EFGH' });
      expect(no.status).toBe(403);
      expect(no.json.signInAgain).toBeUndefined();
      expect(no.json.message).toContain('Connected apps');
    } finally { await net.ledger.sql('update ledger.read_keys set manage_uploaders = true'); }
  });

  it('only looks in local mode with an online ledger, where nobody is signed in to it', async () => {
    const s = await startTestSlalom({ LEDGER_URL: net.ledgerUrl, LEDGER_KEY: net.slalom.config.LEDGER_KEY! });
    const h = { 'x-actor': 'Ann', 'content-type': 'application/json' };
    try {
      const r = await fetch(`${s.url}/v1/uploaders`, { headers: h });
      expect([r.status, r.headers.get('x-uploaders-look-only')]).toEqual([200, 'online-ledger']);
      const [u] = await r.json() as any[];
      const no = await fetch(`${s.url}/v1/uploaders/${u.id}`, { method: 'PATCH', headers: h, body: '{"name":"x"}' });
      expect(no.status).toBe(403);
      expect((await no.json() as any).message).toContain('Nobody is signed in');
    } finally { await s.close(); }
  });

  it('looks after a local ledger\'s uploaders in local mode, once a name is typed', async () => {
    const ledger = await startTestLedger();
    const s = await startTestSlalom({ LEDGER_URL: ledger.url });
    const json = { 'content-type': 'application/json' };
    try {
      // Uploaders on the network register themselves.
      await fetch(`${ledger.url}/v1/pairing`, { method: 'POST', headers: json, body: '{"name":"Shed"}' });
      const r = await fetch(`${s.url}/v1/uploaders`);
      expect([r.status, r.headers.get('x-uploaders-look-only')]).toEqual([200, null]);
      const u = (await r.json() as any[]).find((x) => x.name === 'Shed');
      expect(u.canManage).toBe(true);
      const rename = (headers: Record<string, string>) => fetch(`${s.url}/v1/uploaders/${u.id}`, { method: 'PATCH', headers: { ...json, ...headers }, body: '{"name":"Timing shed"}' });
      expect((await rename({})).status).toBe(400);
      const ok = await rename({ 'x-actor': 'Ann' });
      expect([ok.status, (await ok.json() as any).name]).toEqual([200, 'Timing shed']);
    } finally { await s.close(); await ledger.close(); }
  });
});

describe('locking the token', () => {
  it('opens only with the same cookie and session, unaltered', () => {
    const cookie = randomBytes(32).toString('base64url');
    const a = lock('ato_secret', cookie, 'h1');
    expect(unlock(a, cookie, 'h1')).toBe('ato_secret');
    expect(lock('ato_secret', cookie, 'h1')).not.toBe(a);
    expect(unlock(a, cookie, 'h2')).toBeNull();
    expect(unlock(a, randomBytes(32).toString('base64url'), 'h1')).toBeNull();
    const b = Buffer.from(a, 'base64url'); b[b.length - 1]! ^= 1;
    expect(unlock(b.toString('base64url'), cookie, 'h1')).toBeNull();
    expect(unlock('', cookie, 'h1')).toBeNull();
  });
});
