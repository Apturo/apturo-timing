import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, PUBLIC } from './browser.js';
import { startTestLedger, type TestLedger } from './helpers.js';

const TOKEN = 'script-token-' + 'x'.repeat(24);

let t: TestLedger;

const setupToken = async () => new URL((await t.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;

beforeAll(async () => {
  t = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: PUBLIC, LEDGER_ADMIN_TOKEN: TOKEN, SITE_NAME: 'Test club' });
  Browser.base = t.url;
});
afterAll(async () => t?.close());

describe('network mode sign-in', () => {
  const phone = new SoftAuthenticator(PUBLIC);
  const key = new SoftAuthenticator(PUBLIC);
  const a = new Browser();

  it('keeps everything behind sign-in', async () => {
    expect((await a.call('GET', '/v1/auth/me')).json).toEqual({ mode: 'network', user: null, sessionId: null, signup: 'invite' });
    expect((await a.call('GET', '/v1/console/events')).status).toBe(401);
    expect((await a.call('GET', '/v1/uploaders')).status).toBe(401);
    expect((await a.call('GET', '/health')).status).toBe(200);
  });

  it('creates the first account, an admin, from the setup link', async () => {
    const token = await setupToken();
    expect((await a.call('POST', '/v1/auth/links/check', { token })).json).toEqual({ kind: 'setup', email: null, displayName: null, invitedBy: null, app: null });
    expect((await a.call('POST', '/v1/auth/links/check', { token: 'nonsense-token-123' })).status).toBe(404);
    expect((await a.call('POST', '/v1/auth/register/options', { token })).status).toBe(400);

    const r = await a.register(phone, { token, displayName: 'Sam Taylor', email: 'sam@example.org' });
    expect(r.status).toBe(200);
    expect(r.json.user).toMatchObject({ displayName: 'Sam Taylor', email: 'sam@example.org', role: 'admin' });
    expect(a.cookie).toMatch(/^apturo_session=/);
    expect((await a.call('GET', '/v1/auth/me')).json.user).toMatchObject({ displayName: 'Sam Taylor' });

    // The link worked once, and no more setup links can be made.
    expect((await new Browser().register(phone, { token, displayName: 'Eve', email: 'eve@example.org' })).status).toBe(410);
    await expect(setupToken()).rejects.toThrow(/already has users/);
  });

  it('records changes against the signed-in person, not a typed name', async () => {
    const c = a.console();
    const d = await c.create({ name: 'Club race' });
    expect(d.actions.every((x) => x.actor === 'Sam Taylor')).toBe(true);
    const entries = await c.act(d.event.id, { type: 'settings', autoHide: true });
    expect(entries[0]!.actor).toBe('Sam Taylor');
    // Admins manage Timys.
    expect((await a.call('POST', '/v1/uploaders', { name: 'Shed Timy' })).status).toBe(201);
  });

  it('refuses changes from other sites', async () => {
    const evil = new Browser('https://evil.example');
    evil.cookie = a.cookie;
    expect((await evil.call('POST', '/v1/console/events', { name: 'Nope' })).status).toBe(403);
    expect((await evil.call('GET', '/v1/console/events')).status).toBe(200);
  });

  it('signs in with a passkey on another browser, and out again', async () => {
    const b = new Browser();
    const r = await b.signIn(phone);
    expect(r.status).toBe(200);
    expect(r.json.user.displayName).toBe('Sam Taylor');
    expect((await b.call('GET', '/v1/console/events')).status).toBe(200);
    // A challenge can't be answered twice.
    const start = await b.call('POST', '/v1/auth/login/options', {});
    const answer = phone.get(start.json.options);
    expect((await b.call('POST', '/v1/auth/login/verify', { flowId: start.json.flowId, response: answer })).status).toBe(200);
    expect((await b.call('POST', '/v1/auth/login/verify', { flowId: start.json.flowId, response: answer })).status).toBe(400);

    expect((await b.call('POST', '/v1/auth/logout', {})).status).toBe(200);
    expect(b.cookie).toBeNull();
    expect((await b.call('GET', '/v1/auth/me')).json.user).toBeNull();
  });

  it('adds a second passkey, and never removes the last one', async () => {
    const r = await a.register(key, {}, 'Security key');
    expect(r.status).toBe(200);
    let list = (await a.call('GET', '/v1/auth/passkeys')).json;
    expect(list.map((p: { name: string }) => p.name)).toEqual(['Passkey', 'Security key']);
    // The same authenticator can't register twice.
    await expect(a.register(phone, {})).rejects.toThrow(/already registered/);

    expect((await new Browser().signIn(key)).status).toBe(200);
    const renamed = await a.call('PATCH', `/v1/auth/passkeys/${list[0].id}`, { name: 'Phone' });
    expect(renamed.json.name).toBe('Phone');

    expect((await a.call('DELETE', `/v1/auth/passkeys/${list[1].id}`)).status).toBe(200);
    list = (await a.call('GET', '/v1/auth/passkeys')).json;
    expect(list).toHaveLength(1);
    expect((await a.call('DELETE', `/v1/auth/passkeys/${list[0].id}`)).status).toBe(409);
    // A removed passkey no longer signs in.
    expect((await new Browser().signIn(key)).status).toBe(401);
  });

  it('lists signed-in browsers and signs one out remotely', async () => {
    const other = new Browser();
    await other.signIn(phone);
    const sessions = (await a.call('GET', '/v1/auth/sessions')).json as { id: string; current: boolean }[];
    expect(sessions.filter((s) => s.current)).toHaveLength(1);
    const mine = (await other.call('GET', '/v1/auth/me')).json.sessionId;
    expect((await a.call('DELETE', `/v1/auth/sessions/${mine}`)).status).toBe(200);
    expect((await other.call('GET', '/v1/console/events')).status).toBe(401);
    expect((await a.call('GET', '/v1/console/events')).status).toBe(200);
  });

  it('still lets scripts in with the admin token', async () => {
    const res = await fetch(`${t.url}/v1/uploaders`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    expect((await fetch(`${t.url}/v1/uploaders`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
  });
});

/** The link token in the last email sent to this address. */
const linkIn = (to: string) => {
  const m = t.mail.last(to);
  if (!m) throw new Error(`No email to ${to}`);
  return /#\/(?:invite|recover)\/([A-Za-z0-9_-]+)/.exec(m.text)![1]!;
};

describe('invites, recovery and people', () => {
  const admin = new Browser();
  const adminKey = new SoftAuthenticator(PUBLIC);
  const jo = new Browser();
  const joPhone = new SoftAuthenticator(PUBLIC);

  it('only admins manage people', async () => {
    expect((await new Browser().call('GET', '/v1/auth/users')).status).toBe(401);
    const res = await fetch(`${t.url}/v1/auth/users`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
  });

  it('invites by email; the link makes an account with a passkey', async () => {
    // The script token invites the admin used for the rest of this block.
    const inv = await fetch(`${t.url}/v1/auth/invites`, {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'Alex@Example.org', role: 'admin' }),
    }).then((r) => r.json() as Promise<any>);
    expect(inv).toMatchObject({ emailed: true, emailError: null, invite: { email: 'Alex@Example.org', role: 'admin', invitedBy: null } });
    const mail = t.mail.last('alex@example.org')!;
    expect(mail.subject).toBe("You're invited to Test club");
    expect(mail.html).toContain('as an operator');
    expect(inv.url).toBe(`${PUBLIC}/#/invite/${linkIn('alex@example.org')}`);
    expect((await admin.register(adminKey, { token: linkIn('alex@example.org'), displayName: 'Alex Admin' })).json.user)
      .toMatchObject({ email: 'Alex@Example.org', role: 'admin' });

    // Alex invites Jo, a user.
    const r = await admin.call('POST', '/v1/auth/invites', { email: 'jo@example.org' });
    expect(r.json).toMatchObject({ emailed: true, invite: { role: 'user', invitedBy: 'Alex Admin', expired: false } });
    const token = linkIn('jo@example.org');
    expect((await jo.call('POST', '/v1/auth/links/check', { token })).json)
      .toEqual({ kind: 'invite', email: 'jo@example.org', displayName: null, invitedBy: 'Alex Admin', app: null });
    expect((await admin.call('GET', '/v1/auth/invites')).json.map((i: { email: string }) => i.email)).toEqual(['jo@example.org']);

    // The invite's email is used, whatever is typed.
    const made = await jo.register(joPhone, { token, displayName: 'Jo Bloggs', email: 'other@example.org' });
    expect(made.json.user).toMatchObject({ displayName: 'Jo Bloggs', email: 'jo@example.org', role: 'user' });
    expect((await jo.call('GET', '/v1/console/events')).status).toBe(200);
    // Used once; no longer pending.
    expect((await new Browser().register(new SoftAuthenticator(PUBLIC), { token, displayName: 'X' })).status).toBe(410);
    expect((await admin.call('GET', '/v1/auth/invites')).json).toEqual([]);
    // Users can't manage people or Timys.
    expect((await jo.call('GET', '/v1/auth/users')).status).toBe(403);
    expect((await jo.call('POST', '/v1/auth/invites', { email: 'z@example.org' })).status).toBe(403);
  });

  it("won't invite someone who already has an account", async () => {
    expect((await admin.call('POST', '/v1/auth/invites', { email: 'JO@example.org' })).status).toBe(409);
  });

  it('resends and revokes invites; a resent invite replaces the old link', async () => {
    const first = (await admin.call('POST', '/v1/auth/invites', { email: 'kim@example.org' })).json;
    const oldToken = linkIn('kim@example.org');
    const again = (await admin.call('POST', `/v1/auth/invites/${first.invite.id}/resend`, {})).json;
    expect(again.invite.id).not.toBe(first.invite.id);
    expect((await new Browser().call('POST', '/v1/auth/links/check', { token: oldToken })).status).toBe(410);
    expect((await admin.call('GET', '/v1/auth/invites')).json).toHaveLength(1);
    expect((await admin.call('DELETE', `/v1/auth/invites/${again.invite.id}`)).status).toBe(200);
    expect((await new Browser().call('POST', '/v1/auth/links/check', { token: linkIn('kim@example.org') })).status).toBe(410);
    expect((await admin.call('GET', '/v1/auth/invites')).json).toEqual([]);
  });

  it('still makes the invite when the email fails, and says why', async () => {
    t.mail.failWith = new Error('SES said no');
    try {
      const r = (await admin.call('POST', '/v1/auth/invites', { email: 'lee@example.org' })).json;
      expect(r).toMatchObject({ emailed: false, emailError: 'SES said no' });
      expect(r.url).toMatch(/#\/invite\//);
    } finally {
      t.mail.failWith = null;
    }
  });

  it('emails a recovery link that adds a passkey and signs in', async () => {
    const before = t.mail.sent.length;
    // Unknown addresses get the same answer, and no email.
    expect((await new Browser().call('POST', '/v1/auth/recovery', { email: 'nobody@example.org' })).json).toEqual({ ok: true });
    expect(t.mail.sent.length).toBe(before);

    const b = new Browser();
    expect((await b.call('POST', '/v1/auth/recovery', { email: 'Jo@Example.org' })).json).toEqual({ ok: true });
    const mail = t.mail.last('jo@example.org')!;
    expect(mail.subject).toBe('Add a new passkey to your Test club account');
    // Not sent again straight away.
    await b.call('POST', '/v1/auth/recovery', { email: 'jo@example.org' });
    expect(t.mail.sent.length).toBe(before + 1);

    const token = linkIn('jo@example.org');
    expect((await b.call('POST', '/v1/auth/links/check', { token })).json)
      .toEqual({ kind: 'recovery', email: 'jo@example.org', displayName: 'Jo Bloggs', invitedBy: null, app: null });
    const laptop = new SoftAuthenticator(PUBLIC);
    const r = await b.register(laptop, { token }, 'Laptop');
    expect(r.json.user.displayName).toBe('Jo Bloggs');
    expect((await b.call('GET', '/v1/auth/passkeys')).json.map((p: { name: string }) => p.name)).toEqual(['Passkey', 'Laptop']);
    expect((await new Browser().signIn(laptop)).status).toBe(200);
    expect((await b.register(new SoftAuthenticator(PUBLIC), { token })).status).toBe(410);
  });

  it('lets an admin send a recovery link', async () => {
    const jid = (await jo.call('GET', '/v1/auth/me')).json.user.id;
    const r = (await admin.call('POST', `/v1/auth/users/${jid}/recovery`, {})).json;
    expect(r).toMatchObject({ emailed: true });
    expect(t.mail.last('jo@example.org')!.text).toContain('Alex Admin sent you this link');
  });

  it('changes names and roles, and always keeps an admin', async () => {
    const meId = (await admin.call('GET', '/v1/auth/me')).json.user.id;
    expect((await admin.call('PATCH', '/v1/auth/me', { displayName: 'Alex A.' })).json.displayName).toBe('Alex A.');
    const list = (await admin.call('GET', '/v1/auth/users')).json as { id: string; displayName: string; passkeys: number }[];
    expect(list.find((u) => u.id === meId)).toMatchObject({ displayName: 'Alex A.', passkeys: 1 });
    const jid = list.find((u) => u.displayName === 'Jo Bloggs')!.id;
    expect((await admin.call('PATCH', `/v1/auth/users/${jid}`, { role: 'admin' })).json.role).toBe('admin');
    expect((await jo.call('GET', '/v1/auth/users')).status).toBe(200);
    expect((await admin.call('PATCH', `/v1/auth/users/${jid}`, { role: 'user' })).json.role).toBe('user');

    // Sam (from the setup link) and Alex are both admins; demoting Sam is fine, then Alex is the last one.
    const sam = list.find((u) => u.displayName === 'Sam Taylor')!;
    expect((await admin.call('PATCH', `/v1/auth/users/${sam.id}`, { role: 'user' })).status).toBe(200);
    const last = await admin.call('PATCH', `/v1/auth/users/${meId}`, { role: 'user' });
    expect(last.status).toBe(409);
    expect(last.json.message).toMatch(/only operator/);
    expect((await admin.call('POST', `/v1/auth/users/${meId}/remove`, {})).status).toBe(409);
  });

  it('removes someone: signed out everywhere, no sign-in, links stop; restore undoes it', async () => {
    const jid = (await jo.call('GET', '/v1/auth/me')).json.user.id;
    await admin.call('POST', `/v1/auth/users/${jid}/recovery`, {});
    const pending = linkIn('jo@example.org');
    const removed = await admin.call('POST', `/v1/auth/users/${jid}/remove`, {});
    expect(removed.json.removedAt).not.toBeNull();
    expect((await jo.call('GET', '/v1/console/events')).status).toBe(401);
    expect((await new Browser().signIn(joPhone)).status).toBe(403);
    expect((await new Browser().call('POST', '/v1/auth/links/check', { token: pending })).status).toBe(410);
    expect((await admin.call('POST', `/v1/auth/users/${jid}/recovery`, {})).status).toBe(409);
    const before = t.mail.sent.length;
    await new Browser().call('POST', '/v1/auth/recovery', { email: 'jo@example.org' });
    expect(t.mail.sent.length).toBe(before);
    expect((await admin.call('POST', '/v1/auth/invites', { email: 'jo@example.org' })).json.message).toMatch(/Restore them/);

    expect((await admin.call('POST', `/v1/auth/users/${jid}/restore`, {})).json.removedAt).toBeNull();
    expect((await jo.signIn(joPhone)).status).toBe(200);
  });
});

describe('local mode', () => {
  let l: TestLedger;
  beforeAll(async () => { l = await startTestLedger(); });
  afterAll(async () => l?.close());

  it('has no sign-in', async () => {
    expect(await (await fetch(`${l.url}/v1/auth/me`)).json()).toEqual({ mode: 'local', user: null, sessionId: null, signup: 'invite' });
    const res = await fetch(`${l.url}/v1/auth/login/options`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(404);
  });
});
