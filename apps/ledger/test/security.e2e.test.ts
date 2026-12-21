import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, PUBLIC } from './browser.js';
import { startTestLedger, type TestLedger } from './helpers.js';

const TOKEN = 'script-token-' + 'y'.repeat(24);
let t: TestLedger;
const admin = new Browser();
const adminKey = new SoftAuthenticator(PUBLIC);
const user = new Browser();
let userId = '';

const linkIn = (to: string) => t.mail.sent.filter((m) => m.to === to)
  .map((m) => /#\/(?:invite|recover)\/([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter(Boolean).pop()!;
/** Pretend to come from another address, through the trusted local proxy. */
const from = (ip: string, init: RequestInit = {}) => ({ ...init, headers: { ...init.headers as object, 'x-forwarded-for': ip, origin: PUBLIC } });
const post = (path: string, body: unknown, ip: string) =>
  fetch(`${t.url}${path}`, from(ip, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));

beforeAll(async () => {
  t = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: PUBLIC, SITE_NAME: 'Test club', LEDGER_ADMIN_TOKEN: TOKEN, RATE_LIMITS: 'on' });
  Browser.base = t.url;
  const setup = new URL((await t.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;
  await admin.register(adminKey, { token: setup, displayName: 'Ada', email: 'ada@example.org' });
  await admin.call('POST', '/v1/auth/invites', { email: 'uma@example.org' });
  userId = (await user.register(new SoftAuthenticator(PUBLIC), { token: linkIn('uma@example.org'), displayName: 'Uma' })).json.user.id;
});
afterAll(async () => t?.close());

describe('security headers', () => {
  it('sends them on the API and the console page', async () => {
    for (const path of ['/health', '/']) {
      const res = await fetch(`${t.url}${path}`);
      const h = res.headers;
      expect(h.get('content-security-policy')).toContain("script-src 'self'");
      expect(h.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(h.get('x-content-type-options')).toBe('nosniff');
      expect(h.get('x-frame-options')).toBe('DENY');
      expect(h.get('referrer-policy')).toBe('no-referrer');
      expect(h.get('x-powered-by')).toBeNull();
      // Plain http (localhost): no HSTS.
      expect(h.get('strict-transport-security')).toBeNull();
    }
    expect((await fetch(`${t.url}/health`)).headers.get('cache-control')).toBe('no-store');
  });
});

describe('rate limits', () => {
  it('limits sign-in attempts per address', async () => {
    let last: Response | null = null;
    for (let i = 0; i < 31; i++) last = await post('/v1/auth/login/options', {}, '203.0.113.1');
    expect(last!.status).toBe(429);
    expect(Number(last!.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await last!.json() as { message: string }).message).toMatch(/Too many attempts/);
    // Another address (through the trusted proxy) isn't affected.
    expect((await post('/v1/auth/login/options', {}, '203.0.113.2')).status).toBe(200);
  });

  it('limits recovery requests per address and per account', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await post('/v1/auth/recovery', { email: `nobody${i}@example.org` }, '203.0.113.3')).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it('turns wrong tokens and uploader keys into 429s after a while', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      statuses.push((await fetch(`${t.url}/v1/uploaders`, from('203.0.113.4', { headers: { authorization: 'Bearer wrong' } }))).status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(statuses[20]).toBe(429);
    // The right token still works from that address.
    expect((await fetch(`${t.url}/v1/uploaders`, from('203.0.113.4', { headers: { authorization: `Bearer ${TOKEN}` } }))).status).toBe(200);
  });
});

describe('audit log', () => {
  it('records sign-ins, invites, roles and Timy keys, with the address', async () => {
    const b = new Browser();
    await b.signIn(adminKey);
    await post('/v1/auth/login/verify', { flowId: '00000000-0000-4000-8000-000000000000', response: {} }, '198.51.100.7');
    await admin.call('PATCH', `/v1/auth/users/${userId}`, { role: 'admin' });
    await admin.call('PATCH', `/v1/auth/users/${userId}`, { role: 'user' });
    const src = (await admin.call('POST', '/v1/uploaders', { name: 'Shed Timy' })).json;
    await admin.call('DELETE', `/v1/uploaders/${src.uploader.id}/keys/${src.key.id}`);

    const log = (await admin.call('GET', '/v1/auth/audit')).json as { kind: string; actorName: string | null; subject: string | null; ip: string | null; detail: Record<string, unknown> | null }[];
    const kinds = log.map((e) => e.kind);
    for (const k of ['setup.link', 'account.created', 'passkey.added', 'invite.sent', 'signin', 'signin.failed', 'user.role', 'uploader.created', 'key.revoked']) {
      expect(kinds, k).toContain(k);
    }
    expect(log.find((e) => e.kind === 'signin.failed')).toMatchObject({ actorName: null, ip: '198.51.100.7' });
    expect(log.find((e) => e.kind === 'user.role')).toMatchObject({ actorName: 'Ada', subject: 'uma@example.org', detail: { from: 'admin', to: 'user' } });
    expect(log.find((e) => e.kind === 'uploader.created')).toMatchObject({ actorName: 'Ada', subject: 'Shed Timy' });
    expect((await user.call('GET', '/v1/auth/audit')).status).toBe(403);
  });

  it("can't be changed or deleted", async () => {
    await expect(t.sql('update auth.audit set kind = $1', ['x'])).rejects.toThrow(/append-only/);
    await expect(t.sql('delete from auth.audit')).rejects.toThrow(/append-only/);
  });
});

describe('review fixes', () => {
  it('needs user verification (fingerprint, face or PIN) on passkeys', async () => {
    await admin.call('POST', '/v1/auth/invites', { email: 'nouv@example.org' });
    const r = await new Browser().register(new SoftAuthenticator(PUBLIC, false), { token: linkIn('nouv@example.org'), displayName: 'No UV' });
    expect(r.status).toBe(400);
    expect(r.json.message).toMatch(/user (was not )?verif/i);
  });

  it('needs a recent sign-in to add a passkey', async () => {
    await t.sql(`update auth.sessions set created_at = now() - interval '20 minutes' where user_id = $1`, [userId]);
    const r = await user.call('POST', '/v1/auth/register/options', {});
    expect(r.status).toBe(403);
    expect(r.json.message).toMatch(/Sign in again/);
  });

  it('only takes the admin token in the URL for event streams', async () => {
    expect((await fetch(`${t.url}/v1/uploaders?access_token=${TOKEN}`)).status).toBe(401);
  });

  it('refuses ids that could break out of the page', async () => {
    const ev = (await admin.call('POST', '/v1/console/events', { name: 'Race' })).json.event.id;
    const bad = await admin.call('POST', `/v1/console/events/${ev}/actions`, { action: { type: 'set.add', setId: '"><svg onload=alert(1)>', name: 'x', rows: [] } });
    expect(bad.status).toBe(400);
    const badRow = await admin.call('POST', `/v1/console/events/${ev}/actions`, { action: { type: 'set.add', setId: 'heats', name: 'Heats', rows: [{ id: 'a"b', bib: '1' }] } });
    expect(badRow.status).toBe(400);
  });

  it("ends a signed-out browser's event stream", async () => {
    const ev = (await admin.call('POST', '/v1/console/events', { name: 'Stream race' })).json.event.id;
    const other = new Browser();
    await other.signIn(adminKey);
    const sid = (await other.call('GET', '/v1/auth/me')).json.sessionId;
    const ended = other.console().stream(ev, {}).then(() => 'ended', () => 'ended');
    expect(await Promise.race([ended, new Promise((r) => setTimeout(() => r('open'), 400))])).toBe('open');
    await admin.call('DELETE', `/v1/auth/sessions/${sid}`);
    await admin.call('POST', `/v1/console/events/${ev}/actions`, { action: { type: 'settings', keep: 2 } });
    expect(await Promise.race([ended, new Promise((r) => setTimeout(() => r('still open'), 3000))])).toBe('ended');
  });

  it('shows Timy keys to site admins only', async () => {
    const asUser = (await user.call('GET', '/v1/uploaders')).json as { keys: unknown[] }[];
    expect(asUser.length).toBeGreaterThan(0);
    expect(asUser.every((s) => s.keys.length === 0)).toBe(true);
    expect(((await admin.call('GET', '/v1/uploaders')).json as { keys: unknown[] }[]).some((s) => s.keys.length > 0)).toBe(true);
  });
});

describe('local mode', () => {
  let l: TestLedger;
  beforeAll(async () => { l = await startTestLedger(); });
  afterAll(async () => l?.close());

  it("has no people on events, and no HSTS", async () => {
    const ev = await (await fetch(`${l.url}/v1/console/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Race', actor: 'Sam' }) })).json() as { event: { id: string } };
    expect((await fetch(`${l.url}/v1/console/events/${ev.event.id}/people`)).status).toBe(404);
    expect((await fetch(`${l.url}/health`)).headers.get('strict-transport-security')).toBeNull();
  });
});
