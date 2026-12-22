import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, PUBLIC } from './browser.js';
import { startTestLedger, type TestLedger } from './helpers.js';

let t: TestLedger;
const ada = new Browser(); // site admin
const lee = new Browser(); // creates the event, so leads it
const max = new Browser(); // another user
let eventId = '';
const ids: Record<string, string> = {};

/** The link in the newest email to this address that has one. */
const tokenIn = (to: string) => t.mail.sent.filter((m) => m.to.toLowerCase() === to.toLowerCase())
  .map((m) => /#\/(?:invite|recover)\/([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter(Boolean).pop()!;

async function join(b: Browser, email: string, name: string) {
  const r = await b.register(new SoftAuthenticator(PUBLIC), { token: tokenIn(email), displayName: name });
  expect(r.status).toBe(200);
  ids[name] = r.json.user.id;
}

beforeAll(async () => {
  t = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: PUBLIC, SITE_NAME: 'Test club' });
  Browser.base = t.url;
  const setup = new URL((await t.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;
  const r = await ada.register(new SoftAuthenticator(PUBLIC), { token: setup, displayName: 'Ada', email: 'ada@example.org' });
  ids.Ada = r.json.user.id;
  for (const [b, email, name] of [[lee, 'lee@example.org', 'Lee'], [max, 'max@example.org', 'Max']] as const) {
    await ada.call('POST', '/v1/auth/invites', { email });
    await join(b, email, name);
  }
});
afterAll(async () => t?.close());

describe('event access', () => {
  it('makes the creator the lead, and hides the event from others', async () => {
    const d = (await lee.call('POST', '/v1/console/events', { name: 'Club race' })).json;
    eventId = d.event.id;
    expect(d.event.myRole).toBe('lead');
    expect(d.actions.length).toBe(0);
    expect((await lee.call('GET', '/v1/console/events')).json.map((e: { name: string }) => e.name)).toEqual(['Club race']);

    expect((await max.call('GET', '/v1/console/events')).json).toEqual([]);
    for (const [m, p, body] of [
      ['GET', `/v1/console/events/${eventId}`],
      ['GET', `/v1/console/events/${eventId}/impulses`],
      ['GET', `/v1/console/events/${eventId}/stream`],
      ['GET', `/v1/console/events/${eventId}/people`],
      ['POST', `/v1/console/events/${eventId}/actions`, { action: { type: 'settings', autoHide: true } }],
      ['POST', '/v1/console/events', { name: 'Copy', copyFrom: eventId }],
    ] as const) {
      const r = await max.call(m, p, body);
      expect(r.status, `${m} ${p}`).toBe(403);
      expect(r.json.message).toMatch(/aren't on this event/);
    }
    expect((await max.call('GET', '/v1/console/events/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('lets operators open every event', async () => {
    // Operators list their own events unless they ask for all of them.
    expect((await ada.call('GET', '/v1/console/events')).json).toHaveLength(0);
    const list = (await ada.call('GET', '/v1/console/events?all=1')).json;
    expect(list).toHaveLength(1);
    expect(list[0].myRole).toBeNull();
    expect((await ada.call('POST', `/v1/console/events/${eventId}/actions`, { action: { type: 'settings', keep: 4 } })).status).toBe(200);
  });

  it('records who made each change', async () => {
    const r = await lee.call('POST', `/v1/console/events/${eventId}/actions`, { action: { type: 'settings', autoHide: true }, actor: 'Someone else' });
    expect(r.json.entries[0]).toMatchObject({ actor: 'Lee', actorId: ids.Lee });
  });

  it("only offers people you've worked with, and asks anyone else to accept", async () => {
    const people = (await lee.call('GET', `/v1/console/events/${eventId}/people`)).json;
    expect(people.people.map((p: { displayName: string; role: string }) => `${p.displayName}:${p.role}`)).toEqual(['Lee:lead']);
    // Lee hasn't worked with anyone yet, so can't list or pick other people's accounts.
    expect(people.others).toEqual([]);
    expect((await lee.call('POST', `/v1/console/events/${eventId}/people`, { userId: ids.Max })).status).toBe(404);

    // By email: an invitation Max has to accept. The answer looks the same as for an email with no account.
    const r = (await lee.call('POST', `/v1/console/events/${eventId}/people`, { email: 'MAX@example.org' })).json;
    const nobody = (await lee.call('POST', `/v1/console/events/${eventId}/people`, { email: 'nobody-here@example.org' })).json;
    expect(r).toMatchObject({ added: null, invited: { email: 'MAX@example.org', url: null, emailed: true } });
    expect(Object.keys(r).sort()).toEqual(Object.keys(nobody).sort());
    expect(Object.keys(r.invited).sort()).toEqual(Object.keys(nobody.invited).sort());
    const stray = (await lee.call('GET', `/v1/console/events/${eventId}/people`)).json.invites.find((i: { email: string }) => i.email === 'nobody-here@example.org');
    await lee.call('DELETE', `/v1/console/events/${eventId}/invites/${stray.id}`);
    const mail = t.mail.last('max@example.org')!;
    expect(mail.subject).toBe('Lee invited you to help run an event on Test club');
    expect(mail.text).toContain('If you don\'t know Lee, decline it.');
    expect((await max.call('GET', `/v1/console/events/${eventId}`)).status).toBe(403);

    const inv = (await max.call('GET', '/v1/console/invitations')).json;
    expect(inv).toMatchObject([{ eventId, eventName: 'Club race', role: 'official', invitedBy: 'Lee' }]);
    expect((await lee.call('POST', `/v1/console/invitations/${inv[0].id}/accept`)).status).toBe(404);
    expect((await max.call('POST', `/v1/console/invitations/${inv[0].id}/accept`)).json).toEqual({ eventId });
    expect((await max.call('GET', '/v1/console/invitations')).json).toEqual([]);

    expect((await max.call('GET', '/v1/console/events')).json[0]).toMatchObject({ name: 'Club race', myRole: 'official' });
    expect((await max.call('GET', `/v1/console/events/${eventId}`)).json.event.myRole).toBe('official');
    // Now they've worked together, Lee can pick Max for other events straight away.
    const other = (await lee.call('POST', '/v1/console/events', { name: 'Second race' })).json.event.id;
    expect((await lee.call('GET', `/v1/console/events/${other}/people`)).json.others.map((o: { displayName: string }) => o.displayName)).toEqual(['Max']);
    const added = (await lee.call('POST', `/v1/console/events/${other}/people`, { userId: ids.Max })).json;
    expect(added).toMatchObject({ added: { displayName: 'Max', role: 'official' }, invited: null });
    expect(t.mail.last('max@example.org')!.subject).toBe("You've been added to an event on Test club");
    expect((await lee.call('POST', `/v1/console/events/${eventId}/people`, { email: 'MAX@example.org' })).status).toBe(409);
  });

  it('lets people decline invitations', async () => {
    const ev = (await max.call('POST', '/v1/console/events', { name: 'Spam race' })).json.event.id;
    await max.call('POST', `/v1/console/events/${ev}/people`, { email: 'ada@example.org', role: 'lead' });
    const inv = (await ada.call('GET', '/v1/console/invitations')).json;
    expect(inv.map((i: { eventName: string }) => i.eventName)).toEqual(['Spam race']);
    await ada.call('POST', `/v1/console/invitations/${inv[0].id}/decline`);
    expect((await ada.call('GET', '/v1/console/invitations')).json).toEqual([]);
    expect((await max.call('GET', `/v1/console/events/${ev}/people`)).json.people.map((p: { displayName: string }) => p.displayName)).toEqual(['Max']);
  });

  it('lets officials run the sheet but not finish the event or manage people', async () => {
    expect((await max.call('POST', `/v1/console/events/${eventId}/actions`, { action: { type: 'set.add', setId: 'h', name: 'Heats', rows: [] } })).status).toBe(200);
    const fin = await max.call('POST', `/v1/console/events/${eventId}/actions`, { action: { type: 'status', finished: true } });
    expect(fin.status).toBe(403);
    expect(fin.json.message).toMatch(/Only the event lead/);
    expect((await max.call('POST', `/v1/console/events/${eventId}/people`, { email: 'x@example.org' })).status).toBe(403);
    expect((await max.call('GET', `/v1/console/events/${eventId}/people`)).json.others).toEqual([]);
    // The ledger's raw impulses are for site admins; events have their own feed.
    expect((await max.call('GET', '/v1/impulses')).status).toBe(403);
    expect((await max.call('GET', `/v1/console/events/${eventId}/impulses`)).status).toBe(200);
    expect((await ada.call('GET', '/v1/impulses')).status).toBe(200);
  });

  it('lets only the lead delete a set, on its own, in a batch or by undoing its creation', async () => {
    const act = (who: typeof lee, action: unknown) => who.call('POST', `/v1/console/events/${eventId}/actions`, { action });
    const add = await act(max, { type: 'set.add', setId: 'semis', name: 'Semi-finals', rows: [] });
    expect(add.status).toBe(200);
    const addSeq = add.json.entries[0].seq;
    const del = await act(max, { type: 'set.delete', setId: 'semis' });
    expect(del.status).toBe(403);
    expect(del.json.message).toMatch(/Only the event lead/);
    expect((await act(max, { type: 'many', actions: [{ type: 'set.rename', setId: 'semis', name: 'Semis' }, { type: 'set.delete', setId: 'semis' }] })).status).toBe(403);
    expect((await act(max, { type: 'undo', target: addSeq })).status).toBe(403);
    // Officials can still undo everything else, and leads can delete.
    expect((await act(max, { type: 'set.rename', setId: 'semis', name: 'Semis' })).status).toBe(200);
    expect((await act(lee, { type: 'set.delete', setId: 'semis' })).status).toBe(200);
    // Nothing refused was recorded: the log has the add, the rename and the lead's delete.
    const log = (await lee.call('GET', `/v1/console/events/${eventId}`)).json.actions as { actor: string; action: { type: string; setId?: string } }[];
    expect(log.filter((x) => x.action.setId === 'semis').map((x) => `${x.actor} ${x.action.type}`)).toEqual(['Max set.add', 'Max set.rename', 'Lee set.delete']);
  });

  it('invites someone new by email; they join the event when they make an account', async () => {
    const r = (await lee.call('POST', `/v1/console/events/${eventId}/people`, { email: 'new@example.org', role: 'official' })).json;
    expect(r).toMatchObject({ added: null, invited: { email: 'new@example.org', url: null, emailed: true }, emailed: true });
    const mail = t.mail.last('new@example.org')!;
    expect(mail.subject).toBe("You're invited to Test club");
    expect(mail.text).toContain('Lee has invited you to help run Club race on Test club, as an official.');
    expect((await lee.call('GET', `/v1/console/events/${eventId}/people`)).json.invites)
      .toMatchObject([{ email: 'new@example.org', role: 'official', invitedBy: 'Lee' }]);

    const nia = new Browser();
    await join(nia, 'new@example.org', 'Nia');
    expect((await nia.call('GET', '/v1/console/events')).json[0]).toMatchObject({ name: 'Club race', myRole: 'official' });
    expect((await lee.call('GET', `/v1/console/events/${eventId}/people`)).json.invites).toEqual([]);
  });

  it("never gives a lead the link, or replaces someone else's invite", async () => {
    await ada.call('POST', '/v1/auth/invites', { email: 'boss@example.org', role: 'admin' });
    const adminLink = tokenIn('boss@example.org');
    const r = (await lee.call('POST', `/v1/console/events/${eventId}/people`, { email: 'boss@example.org' })).json;
    expect(r.invited).toMatchObject({ email: 'boss@example.org', url: null, emailed: true });
    // The admin's invite still works and is still the only link; Boss got a note about the race.
    expect(tokenIn('boss@example.org')).toBe(adminLink);
    expect(t.mail.last('boss@example.org')!.text).toContain('You already have an invitation');
    const boss = new Browser();
    await join(boss, 'boss@example.org', 'Boss');
    expect((await boss.call('GET', '/v1/auth/me')).json.user.role).toBe('admin');
    expect((await boss.call('GET', '/v1/console/events')).json[0].myRole).toBe('official');
  });

  it('cancels an email invite', async () => {
    await lee.call('POST', `/v1/console/events/${eventId}/people`, { email: 'gone@example.org' });
    const inv = (await lee.call('GET', `/v1/console/events/${eventId}/people`)).json.invites[0];
    expect((await lee.call('DELETE', `/v1/console/events/${eventId}/invites/${inv.id}`)).status).toBe(200);
    expect((await lee.call('GET', `/v1/console/events/${eventId}/people`)).json.invites).toEqual([]);
  });

  it('always keeps a lead', async () => {
    const own = await lee.call('PATCH', `/v1/console/events/${eventId}/people/${ids.Lee}`, { role: 'official' });
    expect(own.status).toBe(409);
    expect((await lee.call('DELETE', `/v1/console/events/${eventId}/people/${ids.Lee}`)).status).toBe(409);
    expect((await lee.call('PATCH', `/v1/console/events/${eventId}/people/${ids.Max}`, { role: 'lead' })).json.role).toBe('lead');
    expect((await lee.call('PATCH', `/v1/console/events/${eventId}/people/${ids.Lee}`, { role: 'official' })).json.role).toBe('official');
    // Now Max leads: he can finish and reopen; Lee can't.
    expect((await lee.call('POST', `/v1/console/events/${eventId}/actions`, { action: { type: 'status', finished: true } })).status).toBe(403);
    expect((await max.call('POST', `/v1/console/events/${eventId}/actions`, { action: { type: 'status', finished: true } })).status).toBe(200);
    expect((await max.call('POST', `/v1/console/events/${eventId}/actions`, { action: { type: 'status', finished: false } })).status).toBe(200);
  });

  it('closes the live stream of someone taken off the event', async () => {
    const c = lee.console();
    const ended = c.stream(eventId, {}).then(() => 'ended', () => 'ended');
    expect(await Promise.race([ended, new Promise((r) => setTimeout(() => r('open'), 500))])).toBe('open');
    expect((await max.call('DELETE', `/v1/console/events/${eventId}/people/${ids.Lee}`)).status).toBe(200);
    const result = await Promise.race([ended, new Promise((r) => setTimeout(() => r('still open'), 3000))]);
    expect(result).toBe('ended');
    expect((await lee.call('GET', `/v1/console/events/${eventId}`)).status).toBe(403);
  });
});

describe('event details', () => {
  it('lets leads (not officials or others) rename an event and change its date and time zone', async () => {
    const d = (await lee.call('POST', '/v1/console/events', { name: 'Details race', timeZone: 'Pacific/Auckland' })).json;
    const id = d.event.id;
    expect(d.event.timeZone).toBe('Pacific/Auckland');
    await lee.call('POST', `/v1/console/events/${id}/people`, { userId: ids.Max!, role: 'official' });
    expect((await max.call('PATCH', `/v1/console/events/${id}`, { name: 'Nope' })).status).toBe(403);
    const r = await lee.call('PATCH', `/v1/console/events/${id}`, { name: 'Renamed race', date: '2027-01-09', timeZone: 'Australia/Sydney' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ name: 'Renamed race', date: '2027-01-09', timeZone: 'Australia/Sydney' });
    expect((await lee.call('PATCH', `/v1/console/events/${id}`, { timeZone: 'Mars/Olympus' })).status).toBe(400);
    const audit = await t.sql(`select detail from auth.audit where kind = 'event.updated'`);
    expect(audit.rows[0].detail).toMatchObject({ name: 'Renamed race', timeZone: 'Australia/Sydney' });
  });
});

describe('archiving now', () => {
  it('is for operators only, once', async () => {
    const id = (await lee.call('POST', '/v1/console/events', { name: 'To archive' })).json.event.id;
    expect((await lee.call('POST', `/v1/console/events/${id}/archive`)).status).toBe(403);
    expect((await max.call('POST', `/v1/console/events/${id}/archive`)).status).toBe(403);
    const r = await ada.call('POST', `/v1/console/events/${id}/archive`);
    expect(r.status).toBe(200);
    expect(r.json.event.archivedAt).toBeTruthy();
    expect(r.json.archive).toMatchObject({ sets: [] });
    expect((await ada.call('POST', `/v1/console/events/${id}/archive`)).status).toBe(409);
    expect((await lee.call('GET', `/v1/console/events/${id}`)).json.event.archivedAt).toBeTruthy();
  });
});
