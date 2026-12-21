import type { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { ConsoleClient } from '@apturo-timing/race-sheet';

// Passkeys are tied to the site's public address; the test server is reached on
// 127.0.0.1 but believes it lives here, as it would behind a proxy.
export const PUBLIC = 'http://localhost:3999';

/** A browser: keeps the session cookie and sends the console's Origin. */
export class Browser {
  /** The test ledger's address. */
  static base = '';
  cookie: string | null = null;
  constructor(readonly origin = PUBLIC) {}

  fetch = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('origin', this.origin);
    if (this.cookie) headers.set('cookie', this.cookie);
    const res = await fetch(url, { ...init, headers });
    const set = res.headers.get('set-cookie');
    if (set) {
      const [pair] = set.split(';');
      this.cookie = /=$/.test(pair!) ? null : pair!;
    }
    return res;
  };

  async call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const res = await this.fetch(`${Browser.base}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  }

  console() {
    return new ConsoleClient({ baseUrl: Browser.base, fetch: this.fetch as typeof fetch, actor: 'Typed name' });
  }

  async register(a: SoftAuthenticator, body: Record<string, unknown>, passkeyName?: string) {
    const start = await this.call('POST', '/v1/auth/register/options', body);
    if (start.status !== 200) return start;
    return this.call('POST', '/v1/auth/register/verify', { flowId: start.json.flowId, response: a.create(start.json.options), passkeyName });
  }

  async signIn(a: SoftAuthenticator, pick?: number) {
    const start = await this.call('POST', '/v1/auth/login/options', {});
    return this.call('POST', '/v1/auth/login/verify', { flowId: start.json.flowId, response: a.get(start.json.options, pick) });
  }
}

