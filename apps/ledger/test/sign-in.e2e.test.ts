import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, PUBLIC } from './browser.js';
import { startTestLedger, type TestLedger } from './helpers.js';

let t: TestLedger;
const ada = new Browser(); // operator
const bea = new Browser(); // ordinary user
const readToken = 'test-read-token-' + randomUUID();
const SLALOM = 'http://localhost:3200';
const HOSTED = 'https://slalom.example.org';
let key: string;
let clientId: string;
const issuer = `${PUBLIC}/v1/oauth`;

const b64u = (b: Buffer) => b.toString('base64url');
function pkce() {
  const verifier = b64u(randomBytes(32));
  return { verifier, challenge: b64u(createHash('sha256').update(verifier).digest()) };
}

/** An app sending someone to sign in: returns where the ledger sent them. */
async function authorize(params: Record<string, string>): Promise<{ status: number; location: string | null; text: string }> {
  const r = await fetch(`${t.url}/v1/oauth/authorize?${new URLSearchParams(params)}`, { redirect: 'manual' });
  return { status: r.status, location: r.headers.get('location'), text: await r.text() };
}

function form(body: Record<string, string>, auth?: { id: string; secret: string }) {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (auth) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(auth.id)}:${encodeURIComponent(auth.secret)}`).toString('base64')}`;
  return fetch(`${t.url}/v1/oauth/token`, { method: 'POST', headers, body: new URLSearchParams(body) });
}

/** The whole flow for one person: returns the code and what the app needs to swap it. */
async function signIn(who: Browser, over: Record<string, string> = {}) {
  const p = pkce();
  const state = b64u(randomBytes(12)), nonce = b64u(randomBytes(12));
  const a = await authorize({
    response_type: 'code', client_id: clientId, redirect_uri: `${SLALOM}/auth/callback`, scope: 'openid profile email',
    state, nonce, code_challenge: p.challenge, code_challenge_method: 'S256', ...over,
  });
  expect(a.status).toBe(302);
  const id = /^\/#\/sign-in-to\/([0-9a-f-]{36})$/.exec(a.location ?? '')?.[1];
  expect(id).toBeTruthy();
  const ok = await who.call('POST', `/v1/oauth/requests/${id}/approve`);
  expect(ok.status).toBe(200);
  const back = new URL(ok.json.redirect);
  expect(back.origin + back.pathname).toBe(`${SLALOM}/auth/callback`);
  expect(back.searchParams.get('state')).toBe(state);
  expect(back.searchParams.get('iss')).toBe(issuer);
  return { id: id!, code: back.searchParams.get('code')!, verifier: p.verifier, nonce };
}

beforeAll(async () => {
  t = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: PUBLIC, LEDGER_READ_TOKEN: readToken, READ_TOKEN_APP_URL: HOSTED, SIGNUP: 'open' });
  Browser.base = t.url;
  const setup = new URL((await t.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;
  await ada.register(new SoftAuthenticator(PUBLIC), { token: setup, displayName: 'Ada', email: 'ada@example.org' });
  await bea.call('POST', '/v1/auth/signup', { displayName: 'Bea', email: 'bea@example.org' });
  const token = t.mail.sent.map((m) => /#\/signup\/([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter(Boolean).pop()!;
  await bea.register(new SoftAuthenticator(PUBLIC), { token, displayName: 'Bea' });
  const r = await ada.call('POST', '/v1/console/read-keys', { name: 'Club slalom app', allUploaders: true, appUrl: `${SLALOM}/` });
  expect(r.status).toBe(201);
  expect(r.json.key.appUrl).toBe(SLALOM);
  key = r.json.secret;
  clientId = key.slice(0, 16);
});
afterAll(async () => t?.close());

describe('Sign in with Apturo', () => {
  it('publishes its discovery document and keys', async () => {
    const d = await (await fetch(`${t.url}/v1/oauth/.well-known/openid-configuration`)).json();
    expect(d).toMatchObject({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, code_challenge_methods_supported: ['S256'] });
    const jwks = await (await fetch(`${t.url}/v1/oauth/jwks`)).json() as any;
    expect(jwks.keys).toEqual([expect.objectContaining({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' })]);
    expect(jwks.keys[0].d).toBeUndefined();
  });

  it('refuses unknown apps and return addresses on the ledger, other mistakes back at the app', async () => {
    const p = pkce();
    const base = { response_type: 'code', client_id: clientId, redirect_uri: `${SLALOM}/auth/callback`, scope: 'openid', state: 's1', code_challenge: p.challenge, code_challenge_method: 'S256' };
    expect((await authorize({ ...base, client_id: 'ldr_000000000000' })).status).toBe(400);
    const elsewhere = await authorize({ ...base, redirect_uri: 'https://evil.example/auth/callback' });
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.text).toContain('isn&#39;t allowed');
    const noPkce = await authorize({ ...base, code_challenge_method: 'plain' });
    expect(noPkce.status).toBe(302);
    const u = new URL(noPkce.location!);
    expect(u.searchParams.get('error')).toBe('invalid_request');
    expect(u.searchParams.get('state')).toBe('s1');
    expect(u.searchParams.get('iss')).toBe(issuer);
    expect(new URL((await authorize({ ...base, scope: 'profile' })).location!).searchParams.get('error')).toBe('invalid_scope');
  });

  it('signs a person in: the console approves, the app swaps the code for a signed ID token', async () => {
    const s = await signIn(bea);
    expect((await fetch(`${t.url}/v1/oauth/requests/${s.id}`)).status).toBe(410); // used
    const bad = await form({ grant_type: 'authorization_code', code: s.code, redirect_uri: `${SLALOM}/auth/callback`, code_verifier: s.verifier }, { id: clientId, secret: key.slice(0, -1) + (key.endsWith('x') ? 'y' : 'x') });
    expect(bad.status).toBe(401);
    expect((await bad.json() as any).error).toBe('invalid_client');
    const r = await form({ grant_type: 'authorization_code', code: s.code, redirect_uri: `${SLALOM}/auth/callback`, code_verifier: s.verifier }, { id: clientId, secret: key });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const tok = await r.json() as any;
    expect(tok).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'openid profile email' });
    const jwks = createLocalJWKSet(await (await fetch(`${t.url}/v1/oauth/jwks`)).json() as any);
    const { payload } = await jwtVerify(tok.id_token, jwks, { issuer, audience: clientId, algorithms: ['ES256'] });
    expect(payload).toMatchObject({ name: 'Bea', email: 'bea@example.org', email_verified: true, apturo_role: 'user', nonce: s.nonce });
    // The same code never works twice.
    const again = await form({ grant_type: 'authorization_code', code: s.code, redirect_uri: `${SLALOM}/auth/callback`, code_verifier: s.verifier, client_id: clientId, client_secret: key });
    expect((await again.json() as any).error).toBe('invalid_grant');
    // userinfo with the access token.
    const me = await (await fetch(`${t.url}/v1/oauth/userinfo`, { headers: { authorization: `Bearer ${tok.access_token}` } })).json();
    expect(me).toEqual({ sub: payload.sub, name: 'Bea', apturo_role: 'user', email: 'bea@example.org', email_verified: true });
    expect((await fetch(`${t.url}/v1/oauth/userinfo`, { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
    // Codes and tokens are only kept as hashes.
    const { rows } = await t.sql('select code_hash from ledger.sign_in_requests union all select hash from ledger.sign_in_tokens');
    expect(JSON.stringify(rows)).not.toContain(s.code);
    expect(JSON.stringify(rows)).not.toContain(tok.access_token);
  });

  it('needs the right code verifier and return address', async () => {
    const s = await signIn(ada);
    const wrong = await form({ grant_type: 'authorization_code', code: s.code, redirect_uri: `${SLALOM}/auth/callback`, code_verifier: pkce().verifier, client_id: clientId, client_secret: key });
    expect((await wrong.json() as any).error).toBe('invalid_grant');
    const s2 = await signIn(ada);
    const elsewhere = await form({ grant_type: 'authorization_code', code: s2.code, redirect_uri: `${SLALOM}/other`, code_verifier: s2.verifier, client_id: clientId, client_secret: key });
    expect((await elsewhere.json() as any).error).toBe('invalid_grant');
  });

  it('only approves for someone signed in, from the console', async () => {
    const p = pkce();
    const a = await authorize({ response_type: 'code', client_id: clientId, redirect_uri: `${SLALOM}/auth/callback`, scope: 'openid', code_challenge: p.challenge, code_challenge_method: 'S256' });
    const id = a.location!.split('/').pop()!;
    expect(await (await fetch(`${t.url}/v1/oauth/requests/${id}`)).json() as any).toEqual({ app: 'Club slalom app', appUrl: SLALOM, uploaders: false, sites: false });
    expect((await new Browser().call('POST', `/v1/oauth/requests/${id}/approve`)).status).toBe(401);
    expect((await new Browser('https://evil.example').call('POST', `/v1/oauth/requests/${id}/approve`)).status).toBe(401);
    const forged = await fetch(`${t.url}/v1/oauth/requests/${id}/approve`, { method: 'POST', headers: { cookie: bea.cookie!, origin: 'https://evil.example' } });
    expect(forged.status).toBe(403);
    expect((await bea.call('POST', `/v1/oauth/requests/${id}/approve`)).status).toBe(200);
    expect((await bea.call('POST', `/v1/oauth/requests/${id}/approve`)).status).toBe(410);
  });

  it('lets the app using LEDGER_READ_TOKEN sign people in too', async () => {
    const p = pkce();
    const a = await authorize({ response_type: 'code', client_id: 'read-token', redirect_uri: `${HOSTED}/auth/callback`, scope: 'openid profile', code_challenge: p.challenge, code_challenge_method: 'S256' });
    const id = a.location!.split('/').pop()!;
    const code = new URL((await bea.call('POST', `/v1/oauth/requests/${id}/approve`)).json.redirect).searchParams.get('code')!;
    const r = await form({ grant_type: 'authorization_code', code, redirect_uri: `${HOSTED}/auth/callback`, code_verifier: p.verifier }, { id: 'read-token', secret: readToken });
    expect(r.status).toBe(200);
    const tok = await r.json() as any;
    const { payload } = await jwtVerify(tok.id_token, createLocalJWKSet(await (await fetch(`${t.url}/v1/oauth/jwks`)).json() as any), { issuer, audience: 'read-token' });
    expect(payload.name).toBe('Bea');
    expect(payload.email).toBeUndefined(); // no email scope
  });

  it('stops once the app is disconnected', async () => {
    const s = await signIn(bea);
    const keys = (await ada.call('GET', '/v1/console/read-keys')).json as { id: string; prefix: string }[];
    expect((await ada.call('DELETE', `/v1/console/read-keys/${keys.find((k) => k.prefix === clientId)!.id}`)).status).toBe(204);
    const r = await form({ grant_type: 'authorization_code', code: s.code, redirect_uri: `${SLALOM}/auth/callback`, code_verifier: s.verifier, client_id: clientId, client_secret: key });
    expect(r.status).toBe(401);
    const p = pkce();
    expect((await authorize({ response_type: 'code', client_id: clientId, redirect_uri: `${SLALOM}/auth/callback`, scope: 'openid', code_challenge: p.challenge, code_challenge_method: 'S256' })).status).toBe(400);
  });

  it('refuses http addresses other than localhost for apps', async () => {
    const r = await ada.call('POST', '/v1/console/read-keys', { name: 'Plain http', allUploaders: true, appUrl: 'http://slalom.example.org' });
    expect(r.status).toBe(400);
  });
});

describe('making an account on the way into an app', () => {
  let app: string;
  beforeAll(async () => {
    const r = await ada.call('POST', '/v1/console/read-keys', { name: 'Club slalom app', allUploaders: true, appUrl: SLALOM });
    app = r.json.secret.slice(0, 16);
  });
  const emailed = (to: string, kind: string) => t.mail.sent.filter((m) => m.to === to)
    .map((m) => new RegExp(`#/${kind}/([A-Za-z0-9_-]+)`).exec(m.text)?.[1]).filter(Boolean).pop()!;
  const request = async () => {
    const a = await authorize({
      response_type: 'code', client_id: app, redirect_uri: `${SLALOM}/auth/callback`, scope: 'openid', state: 's', code_challenge: pkce().challenge, code_challenge_method: 'S256',
    });
    return a.location!.split('/').pop()!;
  };
  const check = async (token: string) => (await new Browser().call('POST', '/v1/auth/links/check', { token })).json;

  it('the sign-up link says which app to go back to', async () => {
    await new Browser().call('POST', '/v1/auth/signup', { displayName: 'Cy', email: 'cy@example.org', signInRequest: await request() });
    const token = emailed('cy@example.org', 'signup');
    const l = await check(token);
    expect(l).toMatchObject({ kind: 'signup', app: { name: 'Club slalom app', url: SLALOM } });
    expect(l).not.toHaveProperty('appClientId');
    await new Browser().register(new SoftAuthenticator(PUBLIC), { token, displayName: 'Cy' });
  });

  it('so do a recovery link, and a sign-up by someone who has an account already', async () => {
    await new Browser().call('POST', '/v1/auth/recovery', { email: 'bea@example.org', signInRequest: await request() });
    expect(await check(emailed('bea@example.org', 'recover'))).toMatchObject({ kind: 'recovery', app: { url: SLALOM } });
    await new Browser().call('POST', '/v1/auth/signup', { displayName: 'Ada', email: 'ada@example.org', signInRequest: await request() });
    expect(await check(emailed('ada@example.org', 'recover'))).toMatchObject({ kind: 'recovery', app: { url: SLALOM } });
  });

  it('without an app, or with a made-up request, it stays on the ledger', async () => {
    await new Browser().call('POST', '/v1/auth/signup', { displayName: 'Di', email: 'di@example.org' });
    expect((await check(emailed('di@example.org', 'signup'))).app).toBeNull();
    const r = await new Browser().call('POST', '/v1/auth/signup', { displayName: 'Ed', email: 'ed@example.org', signInRequest: randomUUID() });
    expect(r.status).toBe(200);
    expect((await check(emailed('ed@example.org', 'signup'))).app).toBeNull();
    expect((await new Browser().call('POST', '/v1/auth/signup', { displayName: 'Ed', email: 'ed2@example.org', signInRequest: 'https://evil.example' })).status).toBe(400);
  });

  it('lists the connected apps for people signed in, until they\'re revoked', async () => {
    expect((await new Browser().call('GET', '/v1/oauth/apps')).status).toBe(401);
    expect((await bea.call('GET', '/v1/oauth/apps')).json).toEqual([{ name: 'Apturo Slalom', url: HOSTED }, { name: 'Club slalom app', url: SLALOM }]);
    const made = await ada.call('POST', '/v1/console/read-keys', { name: 'Old app', allUploaders: true, appUrl: 'http://localhost:3999' });
    const a = await authorize({
      response_type: 'code', client_id: made.json.secret.slice(0, 16), redirect_uri: 'http://localhost:3999/auth/callback', scope: 'openid', state: 's', code_challenge: pkce().challenge, code_challenge_method: 'S256',
    });
    await new Browser().call('POST', '/v1/auth/signup', { displayName: 'Flo', email: 'flo@example.org', signInRequest: a.location!.split('/').pop()! });
    const token = emailed('flo@example.org', 'signup');
    expect((await check(token)).app).toMatchObject({ name: 'Old app' });
    await ada.call('DELETE', `/v1/console/read-keys/${made.json.key.id}`);
    expect((await check(token)).app).toBeNull();
    expect((await bea.call('GET', '/v1/oauth/apps')).json).toHaveLength(2);
  });
});
