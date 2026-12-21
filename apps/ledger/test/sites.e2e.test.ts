import { randomUUID } from 'node:crypto';
import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { LedgerClient } from '@apturo-timing/ledger-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, PUBLIC } from './browser.js';
import { startTestLedger, type TestLedger } from './helpers.js';

let t: TestLedger;
const ada = new Browser(); // operator (first account)
const sam = new Browser(); // Mangahao's timing person
const kim = new Browser(); // from another club
let samId = '';

const linkIn = (to: string) => t.mail.sent.filter((m) => m.to === to)
  .map((m) => /#\/(?:invite|recover)\/([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter(Boolean).pop()!;
const col = (id: string, name: string, role: string, ...chs: [string, string][]) =>
  ({ id, name, role, channels: chs.map(([uploaderId, channel]) => ({ uploaderId, channel })), hidden: false });
const fire = (key: string, channel: string, deviceTime: string, extra: Record<string, unknown> = {}) =>
  new LedgerClient({ baseUrl: t.url, token: key }).postImpulses({ impulses: [{ id: randomUUID(), channel, deviceTime, ...extra }] });

beforeAll(async () => {
  t = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: PUBLIC, SITE_NAME: 'Test club' });
  Browser.base = t.url;
  const setup = new URL((await t.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;
  await ada.register(new SoftAuthenticator(PUBLIC), { token: setup, displayName: 'Ada', email: 'ada@example.org' });
  for (const [b, email, name] of [[sam, 'sam@example.org', 'Sam'], [kim, 'kim@example.org', 'Kim']] as const) {
    await ada.call('POST', '/v1/auth/invites', { email });
    const r = await b.register(new SoftAuthenticator(PUBLIC), { token: linkIn(email), displayName: name });
    if (name === 'Sam') samId = r.json.user.id;
  }
});
afterAll(async () => t?.close());

describe('uploaders', () => {
  let beam: { id: string; key: string };

  it('anyone can register one and becomes its admin', async () => {
    const r = await sam.call('POST', '/v1/uploaders', { name: 'Beam Timy', device: 'ALGE Timy3' });
    expect(r.status).toBe(201);
    beam = { id: r.json.uploader.id, key: r.json.key.key };
    expect(r.json.uploader).toMatchObject({ name: 'Beam Timy', device: 'ALGE Timy3', admins: [{ id: samId, name: 'Sam' }], canManage: true });
  });

  it('everyone sees it; only its admins see keys or change it', async () => {
    const seen = (await kim.call('GET', `/v1/uploaders/${beam.id}`)).json;
    expect(seen).toMatchObject({ name: 'Beam Timy', canManage: false, keys: [] });
    expect((await kim.call('PATCH', `/v1/uploaders/${beam.id}`, { name: 'Mine now' })).status).toBe(403);
    expect((await kim.call('POST', `/v1/uploaders/${beam.id}/keys`)).status).toBe(403);
    expect((await sam.call('GET', `/v1/uploaders/${beam.id}`)).json.keys).toHaveLength(1);
    expect((await sam.call('PATCH', `/v1/uploaders/${beam.id}`, { description: 'Wired into the shed' })).json.description).toBe('Wired into the shed');
    // Operators can manage everything.
    expect((await ada.call('GET', `/v1/uploaders/${beam.id}`)).json.canManage).toBe(true);
  });

  it('anyone can clone one: own key, own admin, nothing shared', async () => {
    const r = await kim.call('POST', `/v1/uploaders/${beam.id}/clone`);
    expect(r.status).toBe(201);
    expect(r.json.uploader).toMatchObject({ name: 'Beam Timy (copy)', device: 'ALGE Timy3', description: 'Wired into the shed', canManage: true, admins: [{ name: 'Kim' }] });
    expect(r.json.key.key).not.toBe(beam.key);
    await fire(beam.key, 'C0', '10:00:00.000');
    expect((await kim.call('GET', `/v1/uploaders/${r.json.uploader.id}`)).json.lastImpulseAt).toBeNull();
    expect((await kim.call('GET', `/v1/uploaders/${beam.id}`)).json.lastImpulseAt).not.toBeNull();
  });

  it('admins add and remove admins, and one always stays', async () => {
    // Only people you've worked with, with the same answer whether or not an email has an account.
    const nobody = await sam.call('POST', `/v1/uploaders/${beam.id}/admins`, { email: 'nobody@example.org' });
    const stranger = await sam.call('POST', `/v1/uploaders/${beam.id}/admins`, { email: 'kim@example.org' });
    expect([nobody.status, stranger.status]).toEqual([404, 404]);
    expect(stranger.json.message.replace('kim@', 'X@')).toBe(nobody.json.message.replace('nobody@', 'X@'));
    // Once they're on an event together, they've worked together.
    const ev = (await sam.call('POST', '/v1/console/events', { name: 'Joint race' })).json.event.id;
    await sam.call('POST', `/v1/console/events/${ev}/people`, { email: 'kim@example.org' });
    await kim.call('POST', `/v1/console/invitations/${(await kim.call('GET', '/v1/console/invitations')).json[0].id}/accept`);
    const added = await sam.call('POST', `/v1/uploaders/${beam.id}/admins`, { email: 'kim@example.org' });
    expect(added.json.admins.map((a: { name: string }) => a.name)).toEqual(['Kim', 'Sam']);
    const kimId = added.json.admins.find((a: { name: string }) => a.name === 'Kim').id;
    await kim.call('DELETE', `/v1/uploaders/${beam.id}/admins/${samId}`);
    expect((await kim.call('DELETE', `/v1/uploaders/${beam.id}/admins/${kimId}`)).status).toBe(409);
    await kim.call('POST', `/v1/uploaders/${beam.id}/admins`, { email: 'sam@example.org' });
    await sam.call('DELETE', `/v1/uploaders/${beam.id}/admins/${kimId}`);
  });

  it('keeps the kind "manual" for the race sheet', async () => {
    const r = await kim.call('POST', '/v1/uploaders', { name: 'Keyed in on the race sheet', kind: 'manual' });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.json)).toMatch(/reserved/);
  });

  it('keeps an identifier sent with an impulse', async () => {
    const res = await fire(beam.key, 'C9', '10:00:01.000', { identifier: '42' });
    const { impulses } = await new LedgerClient({ baseUrl: t.url, token: undefined, fetch: ada.fetch }).listImpulses({ afterSeq: String(BigInt(res.results[0]!.seq!) - 1n) });
    expect(impulses[0]).toMatchObject({ channel: 'C9', identifier: '42' });
  });

  it("shows an uploader's impulses to its admins only, latest first page then newer ones", async () => {
    for (let i = 0; i < 52; i++) await fire(beam.key, 'C0', `11:00:${String(i).padStart(2, '0')}.000`);
    const first = (await sam.call('GET', `/v1/uploaders/${beam.id}/impulses`)).json;
    expect(first.impulses).toHaveLength(50);
    expect(first.impulses.at(-1)).toMatchObject({ channel: 'C0', deviceTime: '11:00:51.000' });
    expect(first.impulses[0].deviceTime).toBe('11:00:02.000');
    await fire(beam.key, 'C1', '11:01:00.000');
    const next = (await sam.call('GET', `/v1/uploaders/${beam.id}/impulses?afterSeq=${first.nextAfterSeq}`)).json;
    expect(next.impulses.map((i: { channel: string }) => i.channel)).toEqual(['C1']);
    // Further back: the 50 before the first page's oldest.
    const older = (await sam.call('GET', `/v1/uploaders/${beam.id}/impulses?beforeSeq=${first.impulses[0].seq}`)).json;
    expect(older.impulses.map((i: { deviceTime: string }) => i.deviceTime).slice(-2)).toEqual(['11:00:00.000', '11:00:01.000']);
    expect(older.impulses.every((i: { seq: string }) => BigInt(i.seq) < BigInt(first.impulses[0].seq))).toBe(true);
    const none = (await sam.call('GET', `/v1/uploaders/${beam.id}/impulses?afterSeq=${next.nextAfterSeq}`)).json;
    expect(none).toEqual({ impulses: [], nextAfterSeq: next.nextAfterSeq });
    // Times aren't for everyone: not for someone who only sees the uploader; operators do.
    expect((await kim.call('GET', `/v1/uploaders/${beam.id}/impulses`)).status).toBe(403);
    expect((await ada.call('GET', `/v1/uploaders/${beam.id}/impulses`)).json.impulses).toHaveLength(50);
    expect((await sam.call('GET', `/v1/uploaders/${randomUUID()}/impulses`)).status).toBe(404);
  });
});

describe('sites and configurations', () => {
  let beam: { id: string; key: string };
  let button: { id: string; key: string };
  let siteId = '';
  let configId = '';
  const shed = () => [
    col('start', 'Start', 'start', [beam.id, 'C0'], [beam.id, 'C1'], [button.id, 'C0']),
    col('finish', 'Finish', 'finish', [beam.id, 'C5'], [beam.id, 'C6'], [button.id, 'C1']),
  ];

  beforeAll(async () => {
    for (const name of ['Shed beams', 'Shed buttons']) {
      const r = await sam.call('POST', '/v1/uploaders', { name });
      const u = { id: r.json.uploader.id, key: r.json.key.key };
      if (name === 'Shed beams') beam = u; else button = u;
    }
  });

  it('anyone adds a site; names are unique', async () => {
    const r = await sam.call('POST', '/v1/console/sites', { name: 'Mangahao', timeZone: 'Pacific/Auckland' });
    expect(r.status).toBe(201);
    siteId = r.json.id;
    const dup = await kim.call('POST', '/v1/console/sites', { name: 'mangahao' });
    expect(dup.status).toBe(409);
    expect(dup.json.message).toMatch(/already a site called mangahao/);
  });

  it('saves a configuration across two uploaders, with history', async () => {
    const r = await sam.call('POST', `/v1/console/sites/${siteId}/configs`, { name: 'Wired shed', uploaderIds: [beam.id, button.id], columns: shed() });
    expect(r.status).toBe(201);
    configId = r.json.id;
    expect(r.json).toMatchObject({ version: 1, name: 'Wired shed', updatedBy: 'Sam' });
    const site = (await kim.call('GET', `/v1/console/sites/${siteId}`)).json;
    expect(site).toMatchObject({ busy: null, canEditConfigs: true, uploaderIds: [beam.id, button.id] });
    expect((await kim.call('GET', '/v1/console/sites')).json[0]).toMatchObject({ name: 'Mangahao', configCount: 1, uploaderCount: 2 });
  });

  let eventId = '';
  it('a new event gets its own copy of the configuration', async () => {
    const r = await sam.call('POST', '/v1/console/events', { name: 'Club race', siteId, configId });
    expect(r.status).toBe(201);
    eventId = r.json.event.id;
    expect(r.json.event).toMatchObject({ siteId, siteName: 'Mangahao', configId, uploaderIds: [beam.id, button.id] });
    const types = r.json.actions.map((a: { action: { type: string } }) => a.action.type);
    expect(types).toEqual(['columns', 'uploaders']);

    // Changing the site's configuration doesn't touch the event.
    const cols = shed();
    cols[0]!.name = 'Go';
    const v2 = await kim.call('PUT', `/v1/console/sites/${siteId}/configs/${configId}`, { name: 'Wired shed', uploaderIds: [beam.id, button.id], columns: cols });
    expect(v2.json).toMatchObject({ version: 2, updatedBy: 'Kim' });
    const ev = (await sam.call('GET', `/v1/console/events/${eventId}`)).json;
    expect(ev.actions[0].action.columns[0].name).toBe('Start');

    const versions = (await kim.call('GET', `/v1/console/sites/${siteId}/configs/${configId}/versions`)).json;
    expect(versions.map((v: { version: number; createdBy: string }) => [v.version, v.createdBy])).toEqual([[2, 'Kim'], [1, 'Sam']]);
    const back = await kim.call('POST', `/v1/console/sites/${siteId}/configs/${configId}/restore`, { version: 1 });
    expect(back.json).toMatchObject({ version: 3, columns: [{ name: 'Start' }, { name: 'Finish' }] });
  });

  it('only gets impulses from its own uploaders', async () => {
    const other = await kim.call('POST', '/v1/uploaders', { name: 'Kim box' });
    await fire(other.json.key.key, 'C0', '11:00:00.000');
    await fire(beam.key, 'C0', '11:00:01.000');
    const imps = (await sam.call('GET', `/v1/console/events/${eventId}/impulses`)).json.impulses;
    expect(imps.map((i: { uploaderId: string }) => i.uploaderId)).toEqual([beam.id]);
    // With no uploaders chosen, a network event gets nothing (not the whole world's).
    const bare = (await kim.call('POST', '/v1/console/events', { name: 'Empty' })).json.event.id;
    expect((await kim.call('GET', `/v1/console/events/${bare}/impulses`)).json.impulses).toEqual([]);
  });

  it("while a race is on, only its people can change the site's configurations", async () => {
    await sam.call('POST', `/v1/console/events/${eventId}/actions`, { action: { type: 'set.add', setId: 'heats', name: 'Heats', rows: [] } });
    await sam.call('POST', `/v1/console/events/${eventId}/actions`, { action: { type: 'live', setId: 'heats' } });
    const site = (await kim.call('GET', `/v1/console/sites/${siteId}`)).json;
    expect(site).toMatchObject({ busy: { eventId, name: 'Club race', lead: 'Sam' }, canEditConfigs: false });
    const blocked = await kim.call('PUT', `/v1/console/sites/${siteId}/configs/${configId}`, { name: 'Wired shed', uploaderIds: [], columns: [] });
    expect(blocked.status).toBe(403);
    expect(blocked.json.message).toMatch(/has a race on \(Club race, run by Sam\)/);
    expect((await kim.call('POST', `/v1/console/sites/${siteId}/configs`, { copyFrom: configId, name: 'Mine' })).status).toBe(403);
    expect((await sam.call('GET', `/v1/console/sites/${siteId}`)).json.canEditConfigs).toBe(true);
    expect((await ada.call('GET', `/v1/console/sites/${siteId}`)).json.canEditConfigs).toBe(true);
  });

  it("making a set live never stops someone else's race", async () => {
    // Kim's event on the same uploader: Sam's race keeps going; Kim is told.
    const kimEv = (await kim.call('POST', '/v1/console/events', { name: 'Kim test', siteId, configId })).json.event.id;
    await kim.call('POST', `/v1/console/events/${kimEv}/actions`, { action: { type: 'set.add', setId: 't', name: 'Test', rows: [] } });
    const r = await kim.call('POST', `/v1/console/events/${kimEv}/actions`, { action: { type: 'live', setId: 't' } });
    expect(r.status).toBe(200);
    expect(r.json.alsoFeeding).toEqual([{ eventId, name: 'Club race', lead: 'Sam' }]);
    expect((await sam.call('GET', `/v1/console/events/${eventId}`)).json.event.liveSetId).toBe('heats');
    // Sam's own second event on the same uploader: asked to stop the first.
    const samEv = (await sam.call('POST', '/v1/console/events', { name: 'Sam test', siteId, configId })).json.event.id;
    await sam.call('POST', `/v1/console/events/${samEv}/actions`, { action: { type: 'set.add', setId: 't', name: 'Test', rows: [] } });
    const c = await sam.call('POST', `/v1/console/events/${samEv}/actions`, { action: { type: 'live', setId: 't' } });
    expect(c.status).toBe(409);
    expect(c.json.conflict).toMatchObject({ eventId });
  });

  it("another race at the site doesn't lock out this one's people, and an event with no uploaders isn't a race", async () => {
    // Kim's test is now the newest race at the site; Sam, on the other one, can still edit.
    expect((await sam.call('GET', `/v1/console/sites/${siteId}`)).json).toMatchObject({ busy: { name: 'Kim test' }, canEditConfigs: true });
    // A live event with no uploaders doesn't lock a site.
    const quiet = (await kim.call('POST', '/v1/console/sites', { name: 'Quiet river' })).json.id;
    const ev = (await kim.call('POST', '/v1/console/events', { name: 'Lock attempt', siteId: quiet })).json.event.id;
    await kim.call('POST', `/v1/console/events/${ev}/actions`, { action: { type: 'set.add', setId: 'x', name: 'X', rows: [] } });
    expect((await kim.call('POST', `/v1/console/events/${ev}/actions`, { action: { type: 'live', setId: 'x' } })).status).toBe(200);
    expect((await sam.call('GET', `/v1/console/sites/${quiet}`)).json).toMatchObject({ busy: null, canEditConfigs: true });
  });

  it('makes a configuration from an event, or copies one to another site', async () => {
    const other = (await sam.call('POST', '/v1/console/sites', { name: 'Kawau top course' })).json.id;
    const copied = await sam.call('POST', `/v1/console/sites/${other}/configs`, { copyFrom: configId, name: 'Portable boxes' });
    expect(copied.status).toBe(201);
    expect(copied.json).toMatchObject({ siteId: other, name: 'Portable boxes', uploaderIds: [beam.id, button.id] });
    const fromEv = await sam.call('POST', `/v1/console/sites/${other}/configs`, { fromEvent: eventId, name: 'As raced' });
    expect(fromEv.json.columns.map((c: { name: string }) => c.name)).toEqual(['Start', 'Finish']);
    const v = (await sam.call('GET', `/v1/console/sites/${other}/configs/${fromEv.json.id}/versions`)).json;
    expect(v[0].note).toBe('Made from the event Club race');
    // You can only make one from an event you can open.
    expect((await kim.call('POST', `/v1/console/sites/${other}/configs`, { fromEvent: eventId, name: 'Peek' })).status).toBe(403);
  });

  it("the uploader's admins say where it's used", async () => {
    const free = (await sam.call('POST', '/v1/console/sites', { name: 'Waikato' })).json.id;
    expect((await kim.call('PUT', `/v1/console/sites/${free}/uploaders/${beam.id}`)).status).toBe(403);
    expect((await sam.call('PUT', `/v1/console/sites/${free}/uploaders/${beam.id}`)).status).toBe(204);
    expect((await kim.call('GET', `/v1/console/sites/${free}`)).json.uploaderIds).toEqual([beam.id]);
  });
});

describe('local mode', () => {
  let l: TestLedger;
  beforeAll(async () => { l = await startTestLedger(); });
  afterAll(async () => l?.close());

  it('needs a name for site changes, and an event with no uploaders still gets them all', async () => {
    const post = (path: string, body: unknown, actor?: string) => fetch(`${l.url}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(actor ? { 'x-actor': actor } : {}) }, body: JSON.stringify(body),
    });
    expect((await post('/v1/console/sites', { name: 'Mangahao' })).status).toBe(400);
    expect((await post('/v1/console/sites', { name: 'Mangahao' }, 'Sam')).status).toBe(201);
    const up = await (await post('/v1/uploaders', { name: 'Timy' })).json() as { key: { key: string } };
    await new LedgerClient({ baseUrl: l.url, token: up.key.key }).postImpulses({ impulses: [{ id: randomUUID(), channel: 'C0', deviceTime: '09:00:00.000' }] });
    const ev = await (await post('/v1/console/events', { name: 'Race', actor: 'Sam' })).json() as { event: { id: string } };
    const imps = await (await fetch(`${l.url}/v1/console/events/${ev.event.id}/impulses?afterSeq=0`)).json() as { impulses: unknown[] };
    expect(imps.impulses).toHaveLength(0); // the impulse came before the event (floor), as before
    await new LedgerClient({ baseUrl: l.url, token: up.key.key }).postImpulses({ impulses: [{ id: randomUUID(), channel: 'C0', deviceTime: '09:00:01.000' }] });
    const after = await (await fetch(`${l.url}/v1/console/events/${ev.event.id}/impulses`)).json() as { impulses: unknown[] };
    expect(after.impulses).toHaveLength(1);
  });
});
