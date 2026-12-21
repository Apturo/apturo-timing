import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, PUBLIC } from './browser.js';
import { startTestLedger, type TestLedger } from './helpers.js';

let t: TestLedger;
const ada = new Browser(); // operator (first account)
const adaKey = new SoftAuthenticator(PUBLIC);

const linkIn = (t: TestLedger, to: string, kind = 'signup|invite|recover') => t.mail.sent.filter((m) => m.to === to)
  .map((m) => new RegExp(`#/(?:${kind})/([A-Za-z0-9_-]+)`).exec(m.text)?.[1]).filter(Boolean).pop();

/** Sign up from the sign-in page and finish with the emailed link. */
async function signUp(t: TestLedger, name: string, email: string) {
  const b = new Browser(), key = new SoftAuthenticator(PUBLIC);
  expect((await b.call('POST', '/v1/auth/signup', { displayName: name, email })).status).toBe(200);
  const token = linkIn(t, email, 'signup')!;
  const r = await b.register(key, { token, displayName: name });
  expect(r.status).toBe(200);
  return { b, key, id: r.json.user.id as string };
}

async function startNetwork(env: Record<string, string> = {}) {
  const l = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: PUBLIC, SITE_NAME: 'Test club', ...env });
  Browser.base = l.url;
  return l;
}

beforeAll(async () => {
  t = await startNetwork({ SIGNUP: 'open', LIMIT_UPLOADERS: '2', LIMIT_EVENTS_PER_MONTH: '2', LIMIT_ORGANISATIONS: '1', LIMIT_INVITES_PER_DAY: '2' });
  const setup = new URL((await t.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;
  await ada.register(adaKey, { token: setup, displayName: 'Ada', email: 'ada@example.org' });
});
afterAll(async () => t?.close());

describe('open sign-up', () => {
  it('says whether sign-up is open', async () => {
    expect((await new Browser().call('GET', '/v1/auth/me')).json).toMatchObject({ mode: 'network', user: null, signup: 'open' });
  });

  it('emails a link; the account uses that address and the name given', async () => {
    const b = new Browser();
    await b.call('POST', '/v1/auth/signup', { displayName: 'Sam Taylor', email: 'sam@example.org' });
    const token = linkIn(t, 'sam@example.org', 'signup')!;
    expect(token).toBeTruthy();
    expect((await b.call('POST', '/v1/auth/links/check', { token })).json).toMatchObject({ kind: 'signup', email: 'sam@example.org', displayName: 'Sam Taylor' });
    // The address is the one the link went to, whatever the page sends.
    const r = await b.register(new SoftAuthenticator(PUBLIC), { token, displayName: 'Sam', email: 'other@example.org' });
    expect(r.json.user).toMatchObject({ displayName: 'Sam', email: 'sam@example.org', role: 'user' });
    expect((await b.call('GET', '/v1/auth/me')).json.user.email).toBe('sam@example.org');
    // The link works once.
    expect((await new Browser().register(new SoftAuthenticator(PUBLIC), { token, displayName: 'Again' })).status).toBe(410);
  });

  it("doesn't say whether an address has an account; an existing one gets a way back in", async () => {
    const before = t.mail.sent.length;
    const r = await new Browser().call('POST', '/v1/auth/signup', { displayName: 'Imposter', email: 'SAM@example.org' });
    expect(r).toMatchObject({ status: 200, json: { ok: true } });
    const m = t.mail.sent.slice(before);
    expect(m).toHaveLength(1);
    expect(m[0]!.text).toMatch(/already have an account/);
    expect(m[0]!.text).toMatch(/#\/recover\//);
  });

  it("isn't repeated within a minute for one address", async () => {
    await new Browser().call('POST', '/v1/auth/signup', { displayName: 'Jo', email: 'jo@example.org' });
    const n = t.mail.sent.filter((m) => m.to === 'jo@example.org').length;
    await new Browser().call('POST', '/v1/auth/signup', { displayName: 'Jo', email: 'jo@example.org' });
    expect(t.mail.sent.filter((m) => m.to === 'jo@example.org')).toHaveLength(n);
  });

  it('is refused on an invite-only site', async () => {
    const closed = await startNetwork();
    try {
      expect((await new Browser().call('GET', '/v1/auth/me')).json.signup).toBe('invite');
      const r = await new Browser().call('POST', '/v1/auth/signup', { displayName: 'Jo', email: 'jo@example.org' });
      expect(r.status).toBe(403);
      expect(closed.mail.sent).toHaveLength(0);
    } finally {
      await closed.close();
      Browser.base = t.url;
    }
  });
});

describe('limits per person', () => {
  it('stops at the limit, with a clear message; operators are not limited', async () => {
    const { b } = await signUp(t, 'Lim', 'lim@example.org');
    expect((await b.call('POST', '/v1/uploaders', { name: 'One' })).status).toBe(201);
    const two = await b.call('POST', '/v1/uploaders', { name: 'Two' });
    expect(two.status).toBe(201);
    const three = await b.call('POST', `/v1/uploaders/${two.json.uploader.id}/clone`);
    expect(three.status).toBe(403);
    expect(three.json.message).toMatch(/look after 2 uploaders, the most one person can/);

    const ev = await b.call('POST', '/v1/console/events', { name: 'A' });
    await b.call('POST', '/v1/console/events', { name: 'B' });
    expect((await b.call('POST', '/v1/console/events', { name: 'C' })).status).toBe(403);

    for (const email of ['p1@example.org', 'p2@example.org']) {
      expect((await b.call('POST', `/v1/console/events/${ev.json.event.id}/people`, { email, role: 'official' })).status).toBe(200);
    }
    expect((await b.call('POST', `/v1/console/events/${ev.json.event.id}/people`, { email: 'p3@example.org', role: 'official' })).status).toBe(403);

    expect((await b.call('POST', '/v1/console/organisations', { name: 'Lim club' })).status).toBe(201);
    expect((await b.call('POST', '/v1/console/organisations', { name: 'Lim club two' })).status).toBe(403);

    for (const n of ['X', 'Y', 'Z']) expect((await ada.call('POST', '/v1/uploaders', { name: n })).status).toBe(201);
  });
});

describe('organisations', () => {
  let kim: Awaited<ReturnType<typeof signUp>>, lee: Awaited<ReturnType<typeof signUp>>;
  let wcc = '';

  beforeAll(async () => {
    kim = await signUp(t, 'Kim', 'kim@example.org');
    lee = await signUp(t, 'Lee', 'lee@example.org');
  });

  it('anyone creates one and is tagged in; names are unique', async () => {
    const r = await kim.b.call('POST', '/v1/console/organisations', { name: 'Wellington Canoe Club' });
    expect(r.status).toBe(201);
    wcc = r.json.id;
    expect(r.json).toMatchObject({ name: 'Wellington Canoe Club', createdBy: 'Kim', memberCount: 1, mine: true, canRename: true });
    const dup = await lee.b.call('POST', '/v1/console/organisations', { name: 'wellington canoe club' });
    expect(dup.status).toBe(409);
    expect(dup.json.message).toMatch(/Tag yourself into it/);
  });

  it('anyone tags themselves in and out; only the creator (or an operator) renames', async () => {
    expect((await lee.b.call('PUT', `/v1/console/organisations/${wcc}/me`)).status).toBe(200);
    const seen = (await lee.b.call('GET', `/v1/console/organisations/${wcc}`)).json;
    expect(seen.organisation).toMatchObject({ memberCount: 2, mine: true, canRename: false });
    expect(seen.members.map((m: { name: string }) => m.name)).toEqual(['Kim', 'Lee']);
    expect((await lee.b.call('PATCH', `/v1/console/organisations/${wcc}`, { name: 'Lee club' })).status).toBe(403);
    expect((await kim.b.call('PATCH', `/v1/console/organisations/${wcc}`, { name: 'Wellington CC' })).json.name).toBe('Wellington CC');
    expect((await ada.call('PATCH', `/v1/console/organisations/${wcc}`, { name: 'Wellington Canoe Club' })).status).toBe(200);
    await lee.b.call('DELETE', `/v1/console/organisations/${wcc}/me`);
    expect((await lee.b.call('GET', `/v1/console/organisations/${wcc}`)).json.organisation).toMatchObject({ memberCount: 1, mine: false });
  });

  it("finds an organisation's uploaders through its people", async () => {
    const u = await kim.b.call('POST', '/v1/uploaders', { name: 'Kim start box' });
    const seen = (await lee.b.call('GET', `/v1/uploaders/${u.json.uploader.id}`)).json;
    expect(seen.organisations).toEqual([{ id: wcc, name: 'Wellington Canoe Club' }]);
    const d = (await lee.b.call('GET', `/v1/console/organisations/${wcc}`)).json;
    expect(d.uploaderIds).toContain(u.json.uploader.id);
    expect(d.organisation.uploaderCount).toBe(1);
  });

  it('operators merge and delete; others cannot', async () => {
    const typo = (await lee.b.call('POST', '/v1/console/organisations', { name: 'Welington Canoe Club' })).json.id;
    expect((await lee.b.call('POST', `/v1/console/organisations/${typo}/merge`, { into: wcc })).status).toBe(403);
    expect((await lee.b.call('DELETE', `/v1/console/organisations/${typo}`)).status).toBe(403);
    expect((await ada.call('POST', `/v1/console/organisations/${typo}/merge`, { into: wcc })).status).toBe(200);
    expect((await lee.b.call('GET', `/v1/console/organisations/${typo}`)).status).toBe(404);
    expect((await lee.b.call('GET', `/v1/console/organisations/${wcc}`)).json.organisation).toMatchObject({ memberCount: 2, mine: true });
    const junk = (await lee.b.call('POST', '/v1/console/organisations', { name: 'Rude name' })).json.id;
    expect((await ada.call('DELETE', `/v1/console/organisations/${junk}`)).status).toBe(200);
  });

  it("aren't used in local mode", async () => {
    const local = await startTestLedger();
    try {
      expect((await fetch(`${local.url}/v1/console/organisations`)).status).toBe(404);
    } finally {
      await local.close();
      Browser.base = t.url;
    }
  });
});

describe('operators: your events and all events', () => {
  it('lists only your events unless you ask for all', async () => {
    const { b } = await signUp(t, 'Ola', 'ola@example.org');
    const theirs = (await b.call('POST', '/v1/console/events', { name: 'Ola race' })).json.event.id;
    const mine = (await ada.call('POST', '/v1/console/events', { name: 'Ada race' })).json.event.id;
    const ids = (r: { json: { id: string }[] }) => r.json.map((e) => e.id);
    expect(ids(await ada.call('GET', '/v1/console/events'))).toContain(mine);
    expect(ids(await ada.call('GET', '/v1/console/events'))).not.toContain(theirs);
    expect(ids(await ada.call('GET', '/v1/console/events?all=1'))).toEqual(expect.arrayContaining([mine, theirs]));
    // Asking for all changes nothing for everyone else.
    expect(ids(await b.call('GET', '/v1/console/events?all=1'))).toEqual([theirs]);
    // Operators can still open any event.
    expect((await ada.call('GET', `/v1/console/events/${theirs}`)).status).toBe(200);
  });
});

describe('deleting your account', () => {
  it("is blocked while you're the only admin of an uploader or lead of an event", async () => {
    const { b, key } = await signUp(t, 'Dee', 'dee@example.org');
    const up = (await b.call('POST', '/v1/uploaders', { name: 'Dee box' })).json.uploader.id;
    const ev = (await b.call('POST', '/v1/console/events', { name: 'Dee race' })).json.event.id;
    await b.console().act(ev, { type: 'set.add', setId: 's1', name: 'Heats', rows: [] });
    const blocked = await b.call('DELETE', '/v1/auth/me');
    expect(blocked.status).toBe(409);
    expect(blocked.json.message).toMatch(/only admin of Dee box.*only lead of Dee race/);

    // Hand both over, then it works.
    // (Dee hasn't worked with Ada, so Ada has to accept the event first.)
    expect((await b.call('POST', `/v1/uploaders/${up}/admins`, { email: 'ada@example.org' })).status).toBe(404);
    await b.call('POST', `/v1/console/events/${ev}/people`, { email: 'ada@example.org', role: 'lead' });
    const inv = (await ada.call('GET', '/v1/console/invitations')).json.find((i: { eventId: string }) => i.eventId === ev);
    await ada.call('POST', `/v1/console/invitations/${inv.id}/accept`);
    expect((await b.call('POST', `/v1/uploaders/${up}/admins`, { email: 'ada@example.org' })).status).toBe(201);

    // A stale sign-in has to confirm first.
    await t.sql(`update auth.sessions set created_at = now() - interval '1 hour' where user_id = (select id from auth.users where display_name = 'Dee')`);
    expect((await b.call('DELETE', '/v1/auth/me')).status).toBe(403);
    await b.signIn(key);
    const ok = await b.call('DELETE', '/v1/auth/me');
    expect(ok.status).toBe(200);

    // Signed out, can't sign in again, and the address is free.
    expect((await b.call('GET', '/v1/auth/me')).json.user).toBeNull();
    expect((await new Browser().signIn(key)).status).toBe(401);
    const people = (await ada.call('GET', '/v1/auth/users')).json as { email: string; displayName: string }[];
    expect(people.find((p) => p.displayName === 'Dee')).toBeUndefined();
    expect(people.some((p) => p.email === 'dee@example.org')).toBe(false);
    const row = (await t.sql(`select id, email, deleted_at from auth.users where display_name = 'Dee'`)).rows[0];
    expect(row.email).not.toMatch(/dee@example\.org/);
    expect(row.deleted_at).not.toBeNull();

    // Their name stays on what they did; the uploader and event keep their other people.
    const d = await ada.console().get(ev);
    expect(d.actions.some((a) => a.actor === 'Dee')).toBe(true);
    expect((await ada.call('GET', `/v1/uploaders/${up}`)).json.admins.map((a: { name: string }) => a.name)).toEqual(['Ada']);
    const audit = (await ada.call('GET', '/v1/auth/audit')).json as { kind: string; subject: string }[];
    expect(audit.find((a) => a.kind === 'account.deleted')?.subject).toBe('Dee');

    // They can sign up again with the same address, as a new account.
    const again = await signUp(t, 'Dee again', 'dee@example.org');
    expect(again.id).not.toBe(row.id);
  });

  it("the last operator can't delete their account", async () => {
    const r = await ada.call('DELETE', '/v1/auth/me');
    expect(r.status).toBe(409);
    expect(r.json.message).toMatch(/only operator/);
  });
});
