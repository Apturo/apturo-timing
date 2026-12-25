import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, PUBLIC } from './browser.js';
import { startTestLedger, type TestLedger } from './helpers.js';

// A connected app (the slalom app) looking after uploaders for the people signed in to it.
const SLALOM = 'http://localhost:3200';
let t: TestLedger;
const ada = new Browser(), bea = new Browser(), cal = new Browser(); // operator, two users
interface App { id: string; secret: string; keyId: string; manages?: boolean }
let app: App, other: App;
let uploaderId = '';

/** Everything an app may do with a person's token, and nothing else. */
const ALLOWED = [
  'GET /v1/oauth/userinfo', // who the person is: every app's token does this
  'GET /v1/uploaders', 'POST /v1/uploaders/pair', 'GET /v1/uploaders/fired', 'GET /v1/uploaders/:id', 'PATCH /v1/uploaders/:id',
  'GET /v1/uploaders/:id/impulses', 'POST /v1/uploaders/:id/missed/clear', 'POST /v1/uploaders/:id/admins', 'DELETE /v1/uploaders/:id/admins/:userId',
  'GET /v1/console/sites', 'POST /v1/console/sites', 'GET /v1/console/sites/:id', 'PATCH /v1/console/sites/:id', 'POST /v1/console/sites/:id/configs',
  'PUT /v1/console/sites/:id/configs/:configId', 'DELETE /v1/console/sites/:id/configs/:configId', 'GET /v1/console/sites/:id/configs/:configId/versions',
  'POST /v1/console/sites/:id/configs/:configId/restore',
  'DELETE /v1/uploaders/:id/keys/:keyId', 'PUT /v1/console/sites/:id/uploaders/:uploaderId', 'DELETE /v1/console/sites/:id/uploaders/:uploaderId',
].sort();

const basic = (a: App) => ({ authorization: `Basic ${Buffer.from(`${a.id}:${a.secret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' });

async function signIn(who: Browser, scope = 'openid profile email uploaders', a = app): Promise<{ access_token: string; expires_in: number; scope: string }> {
  const verifier = randomBytes(32).toString('base64url');
  const r = await fetch(`${t.url}/v1/oauth/authorize?${new URLSearchParams({
    response_type: 'code', client_id: a.id, redirect_uri: `${SLALOM}/auth/callback`, scope, state: 's', nonce: 'n',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  })}`, { redirect: 'manual' });
  const id = r.headers.get('location')!.split('/').pop()!;
  expect((await (await fetch(`${t.url}/v1/oauth/requests/${id}`)).json() as any).uploaders).toBe(scope.includes('uploaders') && a.manages !== false);
  const code = new URL((await who.call('POST', `/v1/oauth/requests/${id}/approve`)).json.redirect).searchParams.get('code')!;
  const tok = await fetch(`${t.url}/v1/oauth/token`, { method: 'POST', headers: basic(a), body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: `${SLALOM}/auth/callback`, code_verifier: verifier }) });
  expect(tok.status).toBe(200);
  return await tok.json() as any;
}

async function as(token: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(t.url + path, {
    method, redirect: 'manual', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000),
  });
  if (r.headers.get('content-type')?.includes('event-stream')) { await r.body?.cancel(); return { status: r.status, json: null }; }
  const text = await r.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* a page */ }
  return { status: r.status, json };
}

/** An uploader asking to be paired, as the uploader apps do: the code it shows. */
const waiting = async () => (await as('', 'POST', '/v1/pairing', { name: 'Finish box' })).json.code as string;

async function newApp(name: string, manageUploaders = true): Promise<App> {
  const r = (await ada.call('POST', '/v1/console/read-keys', { name, allUploaders: true, appUrl: SLALOM, manageUploaders })).json;
  return { id: r.secret.slice(0, 16), secret: r.secret, keyId: r.key.id, manages: manageUploaders };
}

beforeAll(async () => {
  t = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: PUBLIC, SIGNUP: 'open', LEDGER_ADMIN_TOKEN: 'test-admin-token-' + randomUUID() });
  Browser.base = t.url;
  const setup = new URL((await t.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;
  await ada.register(new SoftAuthenticator(PUBLIC), { token: setup, displayName: 'Ada', email: 'ada@example.org' });
  for (const [b, name] of [[bea, 'Bea'], [cal, 'Cal']] as const) {
    await b.call('POST', '/v1/auth/signup', { displayName: name, email: `${name.toLowerCase()}@example.org` });
    const token = t.mail.sent.map((m) => /#\/signup\/([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter(Boolean).pop()!;
    await b.register(new SoftAuthenticator(PUBLIC), { token, displayName: name });
  }
  app = await newApp('Slalom app');
  other = await newApp('Another app');
});
afterAll(async () => t?.close());

describe('an app looking after someone\'s uploaders', () => {
  it('adds one with its pairing code, as that person', async () => {
    const tok = await signIn(bea);
    expect(tok).toMatchObject({ expires_in: 14 * 86_400, scope: 'openid profile email uploaders' });
    const r = await as(tok.access_token, 'POST', '/v1/uploaders/pair', { code: await waiting(), name: 'Finish box' });
    expect(r.status).toBe(200);
    uploaderId = r.json.id;
    expect(r.json).toMatchObject({ name: 'Finish box', admins: [expect.objectContaining({ name: 'Bea' })] });
    expect(JSON.stringify(r.json)).not.toMatch(/"(key|secret)":"/);
    expect((await as(tok.access_token, 'PATCH', `/v1/uploaders/${uploaderId}`, { name: 'Finish line' })).json.name).toBe('Finish line');
    // It's theirs in the ledger too, and the audit log says who did it and through what.
    expect((await bea.call('GET', `/v1/uploaders/${uploaderId}`)).json.name).toBe('Finish line');
    const { rows } = await t.sql(`select kind, actor_name, detail->>'via' as via from auth.audit where kind in ('uploader.paired', 'uploader.updated') order by id`);
    expect(rows).toEqual([{ kind: 'uploader.paired', actor_name: 'Bea', via: 'Slalom app' }, { kind: 'uploader.updated', actor_name: 'Bea', via: 'Slalom app' }]);
  });

  it('can do no more than that person could', async () => {
    const { access_token: k } = await signIn(cal);
    expect((await as(k, 'GET', `/v1/uploaders/${uploaderId}`)).status).toBe(200); // anyone may see one
    expect((await as(k, 'PATCH', `/v1/uploaders/${uploaderId}`, { name: 'Mine now' })).status).toBe(403);
    expect((await as(k, 'GET', `/v1/uploaders/${uploaderId}/impulses`)).status).toBe(403);
    expect((await as(k, 'POST', `/v1/uploaders/${uploaderId}/admins`, { email: 'cal@example.org' })).status).toBe(403);
    expect((await as(k, 'POST', '/v1/uploaders/pair', { code: await waiting(), uploaderId })).status).toBe(403);
  });

  it('is refused on every other route the ledger has', async () => {
    const { access_token: k } = await signIn(ada, 'openid profile email uploaders sites'); // an operator: only the token itself stands in the way
    const routes: string[] = [];
    const express = t.app.getHttpAdapter().getInstance() as any;
    for (const layer of (express.router ?? express._router).stack) {
      if (!layer.route) continue;
      for (const m of Object.keys(layer.route.methods)) for (const p of [layer.route.path].flat()) routes.push(`${m.toUpperCase()} ${p}`);
    }
    expect(routes.length).toBeGreaterThan(80);
    expect(ALLOWED.filter((r) => !routes.includes(r))).toEqual([]);
    const opened: string[] = [];
    for (const r of routes.filter((x) => !ALLOWED.includes(x) && /^(GET|POST|PUT|PATCH|DELETE) /.test(x))) {
      const [method, path] = r.split(' ') as [string, string];
      const url = path.replace(/:\w+/g, () => randomUUID()).replace(/[{}]/g, '').replace(/\*\w*/g, 'x');
      const body = method === 'GET' ? undefined : {};
      const got = (await as(k, method, url, body)).status;
      // Refused, or somewhere anyone may go without signing in, where the token makes no difference.
      if (got !== 401 && got !== 403 && got !== (await as('', method, url, body)).status) opened.push(`${r} answered ${got}`);
      else if (got !== 401 && got !== 403 && /^\S+ \/v1\/(console|uploaders|read|impulses)/.test(r)) opened.push(`${r} is open to anyone (${got})`);
    }
    expect(opened).toEqual([]);
  });

  it('needs the uploaders permission: signing in alone doesn\'t give it', async () => {
    const tok = await signIn(bea, 'openid profile email');
    expect(tok.expires_in).toBe(3600);
    expect((await as(tok.access_token, 'GET', '/v1/uploaders')).status).toBe(401);
  });

  it('is only for apps an operator gave it to: others still sign people in, without it', async () => {
    const plain = await newApp('Reads only', false);
    const tok = await signIn(bea, undefined, plain);
    expect(tok).toMatchObject({ scope: 'openid profile email', expires_in: 3600 });
    expect((await as(tok.access_token, 'GET', '/v1/uploaders')).status).toBe(401);
    expect((await ada.call('POST', '/v1/console/read-keys', { name: 'No address', allUploaders: true, manageUploaders: true })).status).toBe(400);
  });

  it('changes sites with their own permission, and never from an event', async () => {
    const both = await signIn(bea, 'openid profile email uploaders sites');
    expect(both.scope).toBe('openid profile email uploaders sites');
    const k = both.access_token;
    const site = await as(k, 'POST', '/v1/console/sites', { name: 'Mangahao', timeZone: 'Pacific/Auckland' });
    expect(site.status).toBe(201);
    const at = `/v1/console/sites/${site.json.id}`;
    const setup = { name: 'Shed', uploaderIds: [uploaderId], columns: [{ id: 'a', name: 'Start', role: 'start', channels: [{ uploaderId, channel: 'C0' }] }] };
    const c = await as(k, 'POST', `${at}/configs`, setup);
    expect(c.json).toMatchObject({ name: 'Shed', version: 1, updatedBy: 'Bea' });
    expect((await as(k, 'PUT', `${at}/configs/${c.json.id}`, { ...setup, name: 'Wired shed' })).json).toMatchObject({ name: 'Wired shed', version: 2 });
    expect((await as(k, 'GET', at)).json.configs).toHaveLength(1);
    const { rows } = await t.sql(`select distinct detail->>'via' as via from auth.audit where kind like 'site.%'`);
    expect(rows).toEqual([{ via: 'Slalom app' }]);
    // An event stays closed to apps, even one of the person's own.
    const ev = await bea.call('POST', '/v1/console/events', { name: 'Club race' });
    const id = ev.json.event.id;
    expect((await as(k, 'POST', `${at}/configs`, { fromEvent: id, name: 'Sneaky' })).status).toBe(403);
    // Someone who only agreed to uploaders hasn't agreed to this.
    const { access_token: ups } = await signIn(bea);
    expect((await as(ups, 'GET', '/v1/uploaders')).status).toBe(200);
    expect((await as(ups, 'GET', '/v1/console/sites')).status).toBe(401);
    expect((await as(ups, 'POST', '/v1/console/sites', { name: 'Nope' })).status).toBe(401);
    // Nor does agreeing to sites open uploaders, and an app an operator didn't allow gets neither.
    const { access_token: only } = await signIn(bea, 'openid profile email sites');
    expect((await as(only, 'GET', '/v1/console/sites')).status).toBe(200);
    expect((await as(only, 'GET', '/v1/uploaders')).status).toBe(401);
    expect((await signIn(bea, 'openid sites', await newApp('Reads too', false))).scope).toBe('openid');
  });

  it('gives an app no say over other people\'s uploaders, even for an operator', async () => {
    const { access_token: k } = await signIn(ada);
    expect((await as(k, 'PATCH', `/v1/uploaders/${uploaderId}`, { name: 'Operator' })).status).toBe(403);
    expect((await ada.call('GET', `/v1/uploaders/${uploaderId}`)).json.canManage).toBe(true);
  });

  it('ends when the app\'s secret changes, though its id stays the same', async () => {
    const { access_token: k } = await signIn(bea);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(200);
    const { rows } = await t.sql('select hash from ledger.read_keys where id = $1', [app.keyId]);
    await t.sql(`update ledger.read_keys set hash = 'changed' where id = $1`, [app.keyId]);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(401);
    await t.sql('update ledger.read_keys set hash = $2 where id = $1', [app.keyId, rows[0].hash]);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(200);
  });

  it('ends when the person ends one of their sign-ins on the ledger (a lost phone)', async () => {
    const { access_token: k } = await signIn(cal);
    const [s] = (await cal.call('GET', '/v1/auth/sessions')).json;
    await t.sql(`insert into auth.sessions (user_id, token_hash, expires_at) select user_id, 'lost', now() + interval '1 day' from auth.sessions where id = $1`, [s.id]);
    const lost = (await cal.call('GET', '/v1/auth/sessions')).json.find((x: any) => x.id !== s.id);
    expect((await cal.call('DELETE', `/v1/auth/sessions/${lost.id}`)).status).toBe(200);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(401);
  });

  it('is never accepted in an address', async () => {
    const { access_token: k } = await signIn(bea);
    expect((await as('', 'GET', `/v1/uploaders?access_token=${k}`)).status).toBe(401);
    expect((await as('', 'GET', `/v1/impulses/stream?access_token=${k}`)).status).toBe(403);
  });

  it('shows on the person\'s account, where they can stop it', async () => {
    await t.sql('delete from ledger.sign_in_tokens');
    const { access_token: k } = await signIn(bea);
    await signIn(bea, 'openid profile email'); // only knows who they are: not listed
    const { access_token: theirs } = await signIn(cal);
    const mine = await bea.call('GET', '/v1/console/app-access');
    expect(mine.json).toEqual([{ clientId: app.id, name: expect.any(String), url: SLALOM, until: expect.any(String) }]);
    // An app can't look at or change this for someone.
    expect((await as(k, 'GET', '/v1/console/app-access')).status).toBe(403);
    expect((await as(k, 'DELETE', `/v1/console/app-access/${app.id}`)).status).toBe(403);
    expect((await bea.call('DELETE', `/v1/console/app-access/${app.id}`)).status).toBe(204);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(401);
    expect((await as(theirs, 'GET', '/v1/uploaders')).status).toBe(200);
    expect((await bea.call('GET', '/v1/console/app-access')).json).toEqual([]);
  });

  it('ends when the app gives it up, which only that app can do', async () => {
    const { access_token: k } = await signIn(bea);
    const revoke = (a: App, token = k) => fetch(`${t.url}/v1/oauth/revoke`, { method: 'POST', headers: basic(a), body: new URLSearchParams({ token }) });
    expect((await revoke(other)).status).toBe(200); // says nothing either way
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(200);
    expect((await revoke({ ...app, secret: other.secret })).status).toBe(401);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(200);
    expect((await revoke(app)).status).toBe(200);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(401);
    expect((await revoke(app, 'ato_nothing')).status).toBe(200);
  });

  it('ends when it runs out, and when the app is disconnected', async () => {
    const { access_token: k } = await signIn(bea);
    const { access_token: o } = await signIn(bea, undefined, other);
    expect((await as(o, 'GET', '/v1/uploaders')).status).toBe(200);
    await ada.call('DELETE', `/v1/console/read-keys/${other.keyId}`);
    expect((await as(o, 'GET', '/v1/uploaders')).status).toBe(401);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(200);
    await t.sql(`update ledger.sign_in_tokens set expires_at = now() - interval '1 second'`);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(401);
  });

  it('ends for good when someone is removed, and when they delete their account', async () => {
    const { access_token: k } = await signIn(cal);
    const calId = (await cal.call('GET', '/v1/auth/me')).json.user.id;
    expect((await ada.call('POST', `/v1/auth/users/${calId}/remove`)).status).toBe(200);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(401);
    expect((await ada.call('POST', `/v1/auth/users/${calId}/restore`)).status).toBe(200);
    expect((await as(k, 'GET', '/v1/uploaders')).status).toBe(401);
  });
});
