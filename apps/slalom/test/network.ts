/** A ledger and a slalom app in network mode, and people signed in to both with passkeys (for tests). */
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { expect } from 'vitest';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';

/** The slalom app believes it lives here (as behind a proxy); requests go to its real port. */
export const SLALOM = 'http://localhost:3998';

async function freePort(): Promise<number> {
  return new Promise((ok) => {
    const srv = createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => ok(port));
    });
  });
}

/** A browser: a cookie jar per site, and the Origin of the page it's on. */
export class Browser {
  jar = new Map<string, Map<string, string>>();
  constructor(readonly net: Network, readonly origin: string | null = null) {}

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const u = new URL(url);
    const cookies = this.jar.get(u.port) ?? new Map<string, string>();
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
    this.jar.set(u.port, cookies);
    return res;
  }

  /** The slalom API as this browser, from the app's own page. */
  async api(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const r = await this.fetch(`${this.net.slalom.url}${path}`, {
      method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), origin: SLALOM },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, json: text ? JSON.parse(text) : null };
  }

  /** The ledger's API as this browser. */
  async ledger(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const r = await this.fetch(`${this.net.ledgerUrl}${path}`, {
      method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, json: text ? JSON.parse(text) : null };
  }
}

export interface Network {
  ledger: TestLedger;
  ledgerUrl: string;
  slalom: TestSlalom;
  /** A new account on the ledger, signed in to the slalom app. */
  person(name: string, email: string): Promise<Browser>;
  close(): Promise<void>;
}

export async function startNetwork(env: Record<string, string> = {}): Promise<Network> {
  const port = await freePort();
  const ledgerUrl = `http://127.0.0.1:${port}`;
  const ledger = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: ledgerUrl, PORT: String(port), SIGNUP: 'open', LEDGER_ADMIN_TOKEN: 'test-admin-token-' + randomUUID(), DATABASE_POOL_MAX: '4' });
  const net = { ledger, ledgerUrl } as Network;
  const op = new Browser(net, ledgerUrl);
  const setup = new URL((await ledger.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;
  const start = (await op.ledger('POST', '/v1/auth/register/options', { token: setup, displayName: 'Op', email: 'op@example.org' })).json;
  await op.ledger('POST', '/v1/auth/register/verify', { flowId: start.flowId, response: new SoftAuthenticator(ledgerUrl).create(start.options) });
  const k = (await op.ledger('POST', '/v1/console/read-keys', { name: 'Club slalom', allUploaders: true, appUrl: SLALOM, manageUploaders: true })).json;
  net.slalom = await startTestSlalom({ LEDGER_URL: ledgerUrl, LEDGER_KEY: k.secret, SLALOM_MODE: 'network', SLALOM_PUBLIC_URL: SLALOM, ...env });
  net.person = async (name, email) => {
    const b = new Browser(net, ledgerUrl);
    await b.ledger('POST', '/v1/auth/signup', { displayName: name, email });
    const token = ledger.mail.sent.map((m) => /#\/signup\/([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter(Boolean).pop()!;
    const s = (await b.ledger('POST', '/v1/auth/register/options', { token, displayName: name })).json;
    await b.ledger('POST', '/v1/auth/register/verify', { flowId: s.flowId, response: new SoftAuthenticator(ledgerUrl).create(s.options) });
    // Sign in to the slalom app with Apturo: the whole round trip through the ledger.
    const go = await b.fetch(`${net.slalom.url}/auth/sign-in?next=/`);
    const toConsole = await b.fetch(go.headers.get('location')!);
    const id = /#\/sign-in-to\/([0-9a-f-]{36})$/.exec(toConsole.headers.get('location') ?? '')![1];
    const ok = await b.fetch(`${ledgerUrl}/v1/oauth/requests/${id}/approve`, { method: 'POST' });
    const back = new URL((await ok.json() as { redirect: string }).redirect);
    const done = await b.fetch(`${net.slalom.url}${back.pathname}${back.search}`);
    expect(done.status).toBe(302);
    return b;
  };
  net.close = async () => { await net.slalom?.close(); await ledger.close(); };
  return net;
}
