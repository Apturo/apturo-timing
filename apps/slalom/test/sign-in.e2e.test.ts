import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { LedgerClient } from '@apturo-timing/ledger-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';

// The slalom app believes it lives here (as behind a proxy); requests go to its real port.
const SLALOM = 'http://localhost:3998';

let ledger: TestLedger;
let s: TestSlalom;
let LEDGER = '';

async function freePort(): Promise<number> {
  return new Promise((ok) => {
    const srv = createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => ok(port));
    });
  });
}

/** A browser: a cookie jar per site, and the Origin of the page it's on. */
class Browser {
  jar = new Map<string, Map<string, string>>();
  constructor(readonly origin: string | null = null) {}

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const u = new URL(url);
    const site = u.port;
    const cookies = this.jar.get(site) ?? new Map<string, string>();
    const headers = new Headers(init.headers);
    if (cookies.size) headers.set('cookie', [...cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    if (this.origin && init.method && init.method !== 'GET' && !headers.has('origin') && u.origin === this.origin) headers.set('origin', this.origin);
    const res = await fetch(url, { ...init, headers, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair!.indexOf('=');
      const k = pair!.slice(0, i), v = pair!.slice(i + 1);
      if (v && !/Max-Age=0/.test(c)) cookies.set(k, v); else cookies.delete(k);
    }
    this.jar.set(site, cookies);
    return res;
  }

  /** The slalom API as this browser, from the app's own page. */
  async api(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const r = await this.fetch(`${s.url}${path}`, {
      method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), origin: SLALOM },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, json: text ? JSON.parse(text) : null };
  }
}

/** A person with an account on the ledger, signed in there with a passkey. */
async function ledgerUser(name: string, email: string): Promise<Browser> {
  const b = new Browser(LEDGER);
  const call = async (path: string, body: unknown) => (await (await b.fetch(`${LEDGER}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as any;
  await b.fetch(`${LEDGER}/v1/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ displayName: name, email }) });
  const token = ledger.mail.sent.map((m) => /#\/signup\/([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter(Boolean).pop()!;
  const start = await call('/v1/auth/register/options', { token, displayName: name });
  await call('/v1/auth/register/verify', { flowId: start.flowId, response: new SoftAuthenticator(LEDGER).create(start.options) });
  return b;
}

/** Sign in to the slalom app with Apturo: the whole round trip through the ledger. */
async function signIn(b: Browser, next = '/#/'): Promise<string> {
  const start = await b.fetch(`${s.url}/auth/sign-in?next=${encodeURIComponent(next)}`);
  expect(start.status).toBe(302);
  const authorize = start.headers.get('location')!;
  expect(authorize.startsWith(`${LEDGER}/v1/oauth/authorize?`)).toBe(true);
  const toConsole = await b.fetch(authorize);
  const id = /#\/sign-in-to\/([0-9a-f-]{36})$/.exec(toConsole.headers.get('location') ?? '')![1];
  const ok = await b.fetch(`${LEDGER}/v1/oauth/requests/${id}/approve`, { method: 'POST' });
  const back = new URL((await ok.json() as { redirect: string }).redirect);
  expect(back.origin).toBe(SLALOM);
  const done = await b.fetch(`${s.url}${back.pathname}${back.search}`);
  expect(done.status).toBe(302);
  return done.headers.get('location')!;
}

let ann: Browser, bea: Browser;
let uploaderId: string;

beforeAll(async () => {
  const port = await freePort();
  LEDGER = `http://127.0.0.1:${port}`;
  ledger = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: LEDGER, PORT: String(port), SIGNUP: 'open', LEDGER_ADMIN_TOKEN: 'test-admin-token-' + randomUUID() });
  // The first account is made with the setup link; it's the operator who connects the app.
  const op = new Browser(LEDGER);
  const setup = new URL((await ledger.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;
  const start = await (await op.fetch(`${LEDGER}/v1/auth/register/options`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: setup, displayName: 'Op', email: 'op@example.org' }) })).json() as any;
  await op.fetch(`${LEDGER}/v1/auth/register/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flowId: start.flowId, response: new SoftAuthenticator(LEDGER).create(start.options) }) });
  const k = await (await op.fetch(`${LEDGER}/v1/console/read-keys`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Club slalom', allUploaders: true, appUrl: SLALOM }) })).json() as any;
  const up = await new LedgerClient({ baseUrl: LEDGER, token: ledger.config.LEDGER_ADMIN_TOKEN }).createUploader({ name: 'Shed Timy' });
  uploaderId = up.uploader.id;
  s = await startTestSlalom({ LEDGER_URL: LEDGER, LEDGER_KEY: k.secret, SLALOM_MODE: 'network', SLALOM_PUBLIC_URL: SLALOM });
  ann = await ledgerUser('Ann', 'ann@example.org');
  bea = await ledgerUser('Bea', 'bea@example.org');
});
afterAll(async () => { await s?.close(); await ledger?.close(); });

describe('Sign in with Apturo (network mode)', () => {
  it('asks for sign-in, then knows who you are', async () => {
    expect((await ann.api('GET', '/v1/me')).json).toEqual({ mode: 'network', person: null });
    expect((await ann.api('GET', '/v1/events')).status).toBe(401);
    expect(await signIn(ann, '/#/events')).toBe('/#/events');
    expect((await ann.api('GET', '/v1/me')).json.person).toMatchObject({ name: 'Ann', email: 'ann@example.org', operator: false });
    // The session token is only kept as a hash.
    const cookie = ann.jar.get(new URL(s.url).port)!.get('apturo_slalom')!;
    expect(JSON.stringify((await s.sql('select token_hash from slalom.sessions')).rows)).not.toContain(cookie);
  });

  it('never goes back anywhere but this app', async () => {
    expect(await signIn(bea, 'https://evil.example/')).toBe('/');
    expect(await signIn(bea, '//evil.example/')).toBe('/');
  });

  it('refuses an answer that wasn\'t started on this browser (login CSRF)', async () => {
    const eve = await ledgerUser('Eve', 'eve@example.org');
    const start = await eve.fetch(`${s.url}/auth/sign-in`);
    const toConsole = await eve.fetch(start.headers.get('location')!);
    const id = /([0-9a-f-]{36})$/.exec(toConsole.headers.get('location')!)![1];
    const back = new URL((await (await eve.fetch(`${LEDGER}/v1/oauth/requests/${id}/approve`, { method: 'POST' })).json() as { redirect: string }).redirect);
    // Eve sends her link to someone else's browser.
    const victim = new Browser();
    const r = await victim.fetch(`${s.url}${back.pathname}${back.search}`);
    expect(r.status).toBe(400);
    expect(await r.text()).toContain('wasn&#39;t started on this browser');
    expect((await victim.api('GET', '/v1/me')).json.person).toBeNull();
  });

  it('shows people only the events they\'re on, until they join with the officials\' link', async () => {
    const made = await ann.api('POST', '/v1/events', { name: 'Club race' });
    expect(made.status).toBe(201);
    const id = made.json.event.id as string;
    expect((await ann.api('GET', '/v1/events')).json).toEqual([expect.objectContaining({ id, myRole: 'lead' })]);
    // The race itself says so too, so the page shows only the tabs you can open.
    expect((await ann.api('GET', `/v1/events/${id}`)).json).toMatchObject({ event: { myRole: 'lead' } });
    expect((await bea.api('GET', '/v1/events')).json).toEqual([]);
    expect((await bea.api('GET', `/v1/events/${id}`)).status).toBe(404);
    expect((await bea.api('POST', `/v1/events/${id}/points`, { name: 'Start', role: 'start' })).status).toBe(404);
    // Nor through another of its ids.
    const set = (await ann.api('POST', `/v1/events/${id}/sets`, { name: 'Run 1', course: { gates: 4, sections: [] } })).json.set;
    await ann.api('POST', `/v1/sets/${set.id}/runs`, { text: 'Bib\tName\n11\tAroha Ngata' });
    const run = (await ann.api('GET', `/v1/events/${id}`)).json.runs[0];
    expect((await bea.api('POST', '/v1/marks', { runId: run.id, gate: 1, value: 2, version: 0 })).status).toBe(404);
    expect((await bea.api('POST', '/v1/events', { name: 'Copy', copyFrom: id })).status).toBe(404);

    // Only leads make the link; it's shown once.
    const link = await ann.api('POST', `/v1/events/${id}/link`);
    expect(link.json.url).toMatch(new RegExp(`^${SLALOM}/#/join/sj_`));
    const token = link.json.url.split('/').pop();
    expect((await bea.api('POST', '/v1/join', { token: 'sj_' + 'x'.repeat(24) })).status).toBe(404);
    expect((await bea.api('POST', '/v1/join', { token })).json).toEqual({ eventId: id, eventName: 'Club race' });
    // An official helps run it, but locking it is for its leads.
    for (const what of ['lock', 'unlock']) expect((await bea.api('POST', `/v1/events/${id}/${what}`, { markMissing: false })).status).toBe(403);
    expect((await bea.api('GET', '/v1/events')).json).toEqual([expect.objectContaining({ id, myRole: 'official' })]);
    expect((await bea.api('GET', `/v1/events/${id}`)).json).toMatchObject({ event: { myRole: 'official' } });
    // Officials run the race, but the event's people and details are the leads'.
    expect((await bea.api('POST', '/v1/marks', { runId: run.id, gate: 1, value: 2, version: 0 })).status).toBe(200);
    expect((await bea.api('POST', `/v1/events/${id}/link`)).status).toBe(403);
    expect((await bea.api('PATCH', `/v1/events/${id}`, { field: 'name', value: 'Mine', version: 1 })).status).toBe(403);
    expect((await bea.api('DELETE', `/v1/sets/${set.id}?version=1`)).status).toBe(403);
    const people = (await ann.api('GET', `/v1/events/${id}/people`)).json;
    expect(people.people.map((p: { name: string; role: string }) => [p.name, p.role])).toEqual([['Ann', 'lead'], ['Bea', 'official']]);
    expect(people.link).toMatchObject({ madeBy: 'Ann' });
    // A new link replaces the old one.
    await ann.api('POST', `/v1/events/${id}/link`);
    expect((await bea.api('POST', '/v1/join', { token })).status).toBe(404);
    // There's always a lead.
    const annId = people.people[0].personId, beaId = people.people[1].personId;
    expect((await ann.api('DELETE', `/v1/events/${id}/people/${annId}`)).status).toBe(409);
    expect((await ann.api('PATCH', `/v1/events/${id}/people/${beaId}`, { role: 'lead' })).status).toBe(204);
    expect((await ann.api('DELETE', `/v1/events/${id}/people/${annId}`)).status).toBe(204);
    expect((await ann.api('GET', `/v1/events/${id}`)).status).toBe(404);
  });

  it('tells people apart by account, not name, for marks and undo', async () => {
    const sam1 = await ledgerUser('Sam', 'sam1@example.org');
    const sam2 = await ledgerUser('Sam', 'sam2@example.org');
    await signIn(sam1);
    await signIn(sam2);
    const id = (await sam1.api('POST', '/v1/events', { name: 'Two Sams' })).json.event.id;
    const set = (await sam1.api('POST', `/v1/events/${id}/sets`, { name: 'Run 1', course: { gates: 2, sections: [] } })).json.set;
    await sam1.api('POST', `/v1/sets/${set.id}/runs`, { text: 'Bib\tName\n11\tAroha Ngata' });
    const token = (await sam1.api('POST', `/v1/events/${id}/link`)).json.url.split('/').pop();
    await sam2.api('POST', '/v1/join', { token });
    // Both marks count with crowd judging, which only a lead can turn on.
    expect((await sam2.api('PATCH', `/v1/events/${id}`, { field: 'crowdJudging', value: true, version: 1 })).status).toBe(403);
    expect((await sam1.api('PATCH', `/v1/events/${id}`, { field: 'crowdJudging', value: true, version: 1 })).status).toBe(200);
    const run = (await sam1.api('GET', `/v1/events/${id}`)).json.runs[0];
    expect((await sam1.api('POST', '/v1/marks', { runId: run.id, gate: 1, value: 50, version: 0 })).status).toBe(200);
    expect((await sam2.api('POST', '/v1/marks', { runId: run.id, gate: 1, value: 2, version: 0 })).status).toBe(200);
    expect((await sam1.api('GET', `/v1/events/${id}`)).json.gates).toEqual([expect.objectContaining({ gate: 1, value: 2, votes: { 0: 0, 2: 1, 50: 1 }, tie: true })]);
    // Sam 2's undo takes back Sam 2's mark, not Sam 1's.
    expect((await sam2.api('POST', `/v1/events/${id}/undo`)).status).toBe(200);
    expect((await sam1.api('GET', `/v1/events/${id}`)).json.gates).toEqual([expect.objectContaining({ gate: 1, value: 50 })]);
  });

  it('lets only a lead delete a race, with everything in it, and not while it\'s live', async () => {
    const lead = await ledgerUser('Lea', 'lea@example.org');
    const off = await ledgerUser('Olly', 'olly@example.org');
    await signIn(lead);
    await signIn(off);
    const make = async (name: string) => {
      const id = (await lead.api('POST', '/v1/events', { name })).json.event.id as string;
      const set = (await lead.api('POST', `/v1/events/${id}/sets`, { name: 'Run 1', course: { gates: 2, sections: [] } })).json.set;
      await lead.api('POST', `/v1/sets/${set.id}/runs`, { text: 'Bib\tName\tClass\n11\tAroha Ngata\tK1W\n12\tBen Carter\tK1M' });
      const run = (await lead.api('GET', `/v1/events/${id}`)).json.runs[0];
      await lead.api('POST', '/v1/marks', { runId: run.id, gate: 1, value: 2, version: 0 });
      return { id, setId: set.id as string };
    };
    const ghost = await make('Ghosts'), real = await make('Club race');
    const token = (await lead.api('POST', `/v1/events/${ghost.id}/link`)).json.url.split('/').pop();
    expect((await off.api('DELETE', `/v1/events/${ghost.id}`)).status).toBe(404);
    await off.api('POST', '/v1/join', { token });
    expect((await off.api('DELETE', `/v1/events/${ghost.id}`)).status).toBe(403);
    await lead.api('POST', `/v1/events/${ghost.id}/live`, { setId: ghost.setId, version: 1 });
    expect((await lead.api('DELETE', `/v1/events/${ghost.id}`)).status).toBe(409);
    await lead.api('POST', `/v1/events/${ghost.id}/live`, { setId: null, version: 2 });
    expect((await lead.api('DELETE', `/v1/events/${ghost.id}`)).status).toBe(204);
    expect((await off.api('GET', `/v1/events/${ghost.id}`)).status).toBe(404);
    // Nothing of it is left, the names on its start list included; the other race is untouched.
    for (const t of ['events where id', 'sets where event_id', 'runs where event_id', 'classes where event_id', 'penalty_marks where event_id', 'cell_history where event_id', 'event_people where event_id']) {
      expect((await s.sql(`select count(*)::int as n from slalom.${t} = $1`, [ghost.id])).rows[0].n, t).toBe(0);
    }
    expect((await s.sql(`select count(*)::int as n from slalom.paddlers where event_id is null and person_id is null and name in ('Aroha Ngata', 'Ben Carter')`)).rows[0].n).toBe(0);
    const d = (await lead.api('GET', `/v1/events/${real.id}`)).json;
    expect(d.runs.map((r: { name: string }) => r.name)).toEqual(['Aroha Ngata', 'Ben Carter']);
    expect(d.marks).toHaveLength(1);
  });

  it('takes changes only from the app\'s own pages', async () => {
    const id = (await ann.api('POST', '/v1/events', { name: 'Origin check' })).json.event.id;
    const r = await ann.fetch(`${s.url}/v1/events/${id}/points`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ name: 'Start', role: 'start' }) });
    expect(r.status).toBe(403);
    const none = await ann.fetch(`${s.url}/v1/events/${id}/points`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Start', role: 'start' }) });
    expect(none.status).toBe(403);
    // Reading the ledger's uploaders needs a sign-in, nothing more.
    expect((await ann.api('GET', '/v1/info/uploaders')).json).toEqual([expect.objectContaining({ id: uploaderId })]);
    expect((await new Browser().api('GET', '/v1/info/uploaders')).status).toBe(401);
  });

  it('signs out', async () => {
    expect((await ann.api('POST', '/auth/sign-out')).status).toBe(204);
    expect((await ann.api('GET', '/v1/me')).json.person).toBeNull();
    expect((await ann.api('GET', '/v1/events')).status).toBe(401);
  });
});
