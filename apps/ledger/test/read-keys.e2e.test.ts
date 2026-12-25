import { randomUUID } from 'node:crypto';
import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { type Impulse, LedgerClient, LedgerError } from '@apturo-timing/ledger-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, PUBLIC } from './browser.js';
import { impulse, startTestLedger, type TestLedger } from './helpers.js';

let t: TestLedger;
const ada = new Browser(); // operator
const bea = new Browser(); // ordinary user
const adminToken = 'test-admin-token-' + randomUUID();
const readToken = 'test-read-token-' + randomUUID();
let shed: { id: string; client: LedgerClient };
let finish: { id: string; client: LedgerClient };

async function uploader(name: string) {
  const c = await t.admin(adminToken).createUploader({ name });
  return { id: c.uploader.id, client: new LedgerClient({ baseUrl: t.url, token: c.key.key }) };
}

const reader = (key: string) => new LedgerClient({ baseUrl: t.url, token: key });

async function newKey(body: Record<string, unknown>): Promise<string> {
  const r = await ada.call('POST', '/v1/console/read-keys', body);
  expect(r.status).toBe(201);
  return r.json.secret as string;
}

beforeAll(async () => {
  t = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: PUBLIC, LEDGER_ADMIN_TOKEN: adminToken, LEDGER_READ_TOKEN: readToken, SIGNUP: 'open' });
  Browser.base = t.url;
  const setup = new URL((await t.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;
  await ada.register(new SoftAuthenticator(PUBLIC), { token: setup, displayName: 'Ada', email: 'ada@example.org' });
  await bea.call('POST', '/v1/auth/signup', { displayName: 'Bea', email: 'bea@example.org' });
  const token = t.mail.sent.map((m) => /#\/signup\/([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter(Boolean).pop()!;
  await bea.register(new SoftAuthenticator(PUBLIC), { token, displayName: 'Bea' });
  shed = await uploader('Shed Timy');
  finish = await uploader('Finish Timy');
  await shed.client.postImpulses({ impulses: [impulse({ channel: 'C0' }), impulse({ channel: 'C1' })] });
  await finish.client.postImpulses({ impulses: [impulse({ channel: 'C5' })] });
});
afterAll(async () => t?.close());

describe('read-only keys (Connect a slalom app)', () => {
  it('are made by operators only, shown once, and stored as a hash', async () => {
    expect((await bea.call('POST', '/v1/console/read-keys', { name: 'Mine', allUploaders: true })).status).toBe(403);
    expect((await ada.call('POST', '/v1/console/read-keys', { name: 'Nothing' })).status).toBe(400);
    const key = await newKey({ name: 'Slalom on the club laptop', uploaderIds: [shed.id] });
    expect(key).toMatch(/^ldr_[0-9a-f]{12}_[A-Za-z0-9_-]{32}$/);
    const list = (await ada.call('GET', '/v1/console/read-keys')).json;
    expect(list).toEqual([expect.objectContaining({
      name: 'Slalom on the club laptop', prefix: key.slice(0, 16), allUploaders: false,
      uploaders: [{ id: shed.id, name: 'Shed Timy' }], createdBy: 'Ada', lastUsedAt: null,
    })]);
    expect(JSON.stringify(list)).not.toContain(key);
    const { rows } = await t.sql('select hash from ledger.read_keys');
    expect(JSON.stringify(rows)).not.toContain(key.slice(17));
    const audit = await t.sql(`select kind from auth.audit where kind like 'read-key.%'`);
    expect(audit.rows.map((r) => r.kind)).toContain('read-key.created');
  });

  it("read only their uploaders' impulses and uploaders", async () => {
    const key = await newKey({ name: 'Shed only', uploaderIds: [shed.id] });
    const r = reader(key);
    const list = (await r.listImpulses({ limit: 1000 })).impulses;
    expect(list.length).toBe(2);
    expect(list.every((i) => i.uploaderId === shed.id)).toBe(true);
    await expect(r.listImpulses({ uploaderId: finish.id })).rejects.toMatchObject({ status: 403 });
    expect((await r.readableUploaders()).map((u) => u.name)).toEqual(['Shed Timy']);
    expect((await r.readableUploaders())[0]!.lastImpulseAt).not.toBeNull();
  });

  it('follow the stream of their uploaders only', async () => {
    const key = await newKey({ name: 'Shed stream', uploaderIds: [shed.id] });
    const seen: Impulse[] = [];
    const ctrl = new AbortController();
    const mine = impulse({ channel: 'C2' });
    const done = reader(key).stream((imp) => { seen.push(imp); if (imp.id === mine.id) ctrl.abort(); }, { afterSeq: '0', signal: ctrl.signal });
    await new Promise((ok) => setTimeout(ok, 200));
    await finish.client.postImpulses({ impulses: [impulse({ channel: 'C6' })] });
    await shed.client.postImpulses({ impulses: [mine] });
    await done;
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen.every((i) => i.uploaderId === shed.id)).toBe(true);
    await expect(reader(key).stream(() => {}, { uploaderId: finish.id })).rejects.toMatchObject({ status: 403 });
  });

  it('can do nothing else', async () => {
    const key = await newKey({ name: 'Nosy', allUploaders: true });
    const h = { authorization: `Bearer ${key}` };
    expect((await fetch(`${t.url}/v1/console/events`, { headers: h })).status).toBe(401);
    expect((await fetch(`${t.url}/v1/console/read-keys`, { headers: h })).status).toBe(401);
    expect((await fetch(`${t.url}/v1/uploaders`, { headers: h })).status).toBe(401);
    const post = await fetch(`${t.url}/v1/impulses`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ impulses: [impulse()] }) });
    expect(post.status).toBe(401);
  });

  it('for every uploader see them all, and record when they were last used', async () => {
    const key = await newKey({ name: 'Hosted slalom', allUploaders: true });
    expect((await reader(key).readableUploaders()).map((u) => u.name)).toEqual(['Finish Timy', 'Shed Timy']);
    const ids = new Set((await reader(key).listImpulses({ limit: 1000 })).impulses.map((i) => i.uploaderId));
    expect(ids).toEqual(new Set([shed.id, finish.id]));
    const k = (await ada.call('GET', '/v1/console/read-keys')).json.find((x: any) => x.name === 'Hosted slalom');
    expect(k.lastUsedAt).not.toBeNull();
  });

  it('say which accounts were deleted since a time (ids only), so a signed-in app can forget them', async () => {
    const key = await newKey({ name: 'Forgetful app', allUploaders: true });
    const before = new Date(Date.now() - 1000).toISOString();
    const carl = new Browser();
    await carl.call('POST', '/v1/auth/signup', { displayName: 'Carl', email: 'carl@example.org' });
    const token = t.mail.sent.map((m) => /#\/signup\/([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter(Boolean).pop()!;
    await carl.register(new SoftAuthenticator(PUBLIC), { token, displayName: 'Carl' });
    const me = (await carl.call('GET', '/v1/auth/me')).json;
    expect((await carl.call('DELETE', '/v1/auth/me')).status).toBeLessThan(300);
    const r = await reader(key).deletedAccounts(before);
    expect(r.accounts).toEqual([me.user.id]);
    expect(Date.parse(r.until)).toBeGreaterThan(Date.parse(before));
    expect((await reader(key).deletedAccounts(r.until)).accounts).toEqual([]);
    expect(JSON.stringify(r)).not.toContain('carl');
    const e = await reader(key).deletedAccounts('not a time').then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(LedgerError);
  });

  it("read sites and their setups, but only setups using uploaders they may read", async () => {
    const site = (await bea.call('POST', '/v1/console/sites', { name: 'Mangahao', timeZone: 'Pacific/Auckland' })).json;
    const col = (id: string, name: string, role: string, channels: { uploaderId: string; channel: string }[]) => ({ id, name, role, channels, hidden: false });
    const wired = await bea.call('POST', `/v1/console/sites/${site.id}/configs`, {
      name: 'Wired shed', uploaderIds: [shed.id],
      columns: [col('s', 'Start', 'start', [{ uploaderId: shed.id, channel: 'C0' }, { uploaderId: shed.id, channel: 'C1' }]), col('x', 'Spare', 'ignored', []), col('f', 'Finish', 'finish', [{ uploaderId: shed.id, channel: 'C5' }])],
    });
    expect(wired.status).toBe(201);
    await bea.call('POST', `/v1/console/sites/${site.id}/configs`, {
      name: 'Two boxes', uploaderIds: [shed.id, finish.id],
      columns: [col('s', 'Start', 'start', [{ uploaderId: shed.id, channel: 'C0' }]), col('f', 'Finish', 'finish', [{ uploaderId: finish.id, channel: 'C5' }])],
    });
    const all = await reader(readToken).readableSites();
    expect(all).toEqual([{
      id: site.id, name: 'Mangahao', location: null, timeZone: 'Pacific/Auckland',
      configs: [
        { id: wired.json.id, name: 'Wired shed', version: 1, uploaderIds: [shed.id], columns: [
          { name: 'Start', role: 'start', channels: [{ uploaderId: shed.id, channel: 'C0' }, { uploaderId: shed.id, channel: 'C1' }] },
          { name: 'Spare', role: 'ignored', channels: [] },
          { name: 'Finish', role: 'finish', channels: [{ uploaderId: shed.id, channel: 'C5' }] },
        ] },
        expect.objectContaining({ name: 'Two boxes', uploaderIds: [shed.id, finish.id] }),
      ],
      linkedUploaderIds: [],
    }]);
    // A key for the shed only can't use a setup that needs the finish Timy too.
    const shedOnly = await newKey({ name: 'Shed sites', uploaderIds: [shed.id] });
    expect((await reader(shedOnly).readableSites())[0]!.configs.map((c) => c.name)).toEqual(['Wired shed']);
    // The ones their admins say are used here, as far as the key may read.
    await t.sql('insert into console.site_uploaders (site_id, uploader_id) values ($1, $2)', [site.id, finish.id]);
    expect((await reader(readToken).readableSites())[0]!.linkedUploaderIds).toEqual([finish.id]);
    expect((await reader(shedOnly).readableSites())[0]!.linkedUploaderIds).toEqual([]);
    // Uploaders say where they're used.
    expect((await reader(readToken).readableUploaders()).map((u) => [u.name, u.siteIds])).toEqual([['Finish Timy', [site.id]], ['Shed Timy', [site.id]]]);
  });

  it('say which uploaders are online, and which channels an uploader has sent on (newest first, no tests)', async () => {
    expect((await reader(readToken).readableUploaders()).find((u) => u.id === shed.id)!.online).toBe(false);
    const look = async () => (await reader(readToken).readableUploaders()).find((u) => u.id === shed.id)!;
    expect(await look()).toMatchObject({ checkedInAt: null, deviceConnected: null, clockOffsetMs: null });
    await shed.client.checkIn({ deviceConnected: true, clockOffsetMs: 1500 });
    // Its computer's clock isn't known yet, so neither is the device's.
    expect(await look()).toMatchObject({ online: true, deviceConnected: true, clockOffsetMs: null });
    await shed.client.checkIn({ deviceConnected: true, clockOffsetMs: 1500, computerOffsetMs: -200 });
    expect(await look()).toMatchObject({ online: true, clockOffsetMs: 1300, checkedInAt: expect.any(String) });
    await shed.client.postImpulses({ impulses: [impulse({ channel: 'C3' }), impulse({ channel: 'TEST', flags: ['test'] })] });
    const ch = await reader(readToken).uploaderChannels(shed.id);
    expect(ch.channels[0]!.channel).toBe('C3');
    expect(ch.channels.map((c) => c.channel).sort()).toEqual(['C0', 'C1', 'C2', 'C3']);
    expect(ch.channels.some((c) => c.channel === 'TEST')).toBe(false);
    // A key for the shed only can't ask about the finish.
    const shedOnly = await newKey({ name: 'Shed channels', uploaderIds: [shed.id] });
    expect((await fetch(`${t.url}/v1/read/uploaders/${finish.id}/channels`, { headers: { authorization: `Bearer ${shedOnly}` } })).status).toBe(404);
    expect((await reader(shedOnly).uploaderChannels(shed.id)).channels.length).toBeGreaterThan(0);
  });

  it("mark the uploaders a person keeps, when asked about that person", async () => {
    const mine = await bea.call('POST', '/v1/uploaders', { name: "Bea's Timy" });
    expect(mine.status).toBe(201);
    const me = (await bea.call('GET', '/v1/auth/me')).json.user;
    const list = await reader(readToken).readableUploaders({ person: me.id });
    expect(list.map((u) => [u.name, u.yours])).toEqual([["Bea's Timy", true], ['Finish Timy', false], ['Shed Timy', false]]);
    expect((await reader(readToken).readableUploaders())[0]!.yours).toBeUndefined();
    expect((await fetch(`${t.url}/v1/read/uploaders?person=nope`, { headers: { authorization: `Bearer ${readToken}` } })).status).toBe(400);
  });

  it('stop working when revoked', async () => {
    const key = await newKey({ name: 'Old laptop', allUploaders: true });
    await reader(key).listImpulses();
    const k = (await ada.call('GET', '/v1/console/read-keys')).json.find((x: any) => x.name === 'Old laptop');
    expect((await bea.call('DELETE', `/v1/console/read-keys/${k.id}`)).status).toBe(403);
    expect((await ada.call('DELETE', `/v1/console/read-keys/${k.id}`)).status).toBe(204);
    await expect(reader(key).listImpulses()).rejects.toBeInstanceOf(LedgerError);
    await expect(reader(key).listImpulses()).rejects.toMatchObject({ status: 401 });
    expect((await ada.call('GET', '/v1/console/read-keys')).json.some((x: any) => x.name === 'Old laptop')).toBe(false);
  });

  it('LEDGER_READ_TOKEN reads every uploader, and nothing else', async () => {
    const r = reader(readToken);
    expect((await r.readableUploaders()).length).toBeGreaterThanOrEqual(2);
    expect((await r.listImpulses({ uploaderId: finish.id })).impulses.length).toBeGreaterThan(0);
    expect((await fetch(`${t.url}/v1/console/events`, { headers: { authorization: `Bearer ${readToken}` } })).status).toBe(401);
  });

  it('leave everyone else as before: operators read impulses, others don\'t', async () => {
    expect((await ada.call('GET', '/v1/impulses')).status).toBe(200);
    expect((await bea.call('GET', '/v1/impulses')).status).toBe(403);
    expect((await fetch(`${t.url}/v1/impulses`)).status).toBe(401);
    expect((await fetch(`${t.url}/v1/read/uploaders`)).status).toBe(401);
  });
});
