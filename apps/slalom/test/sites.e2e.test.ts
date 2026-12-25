import { startTestLedger } from '@apturo-timing/ledger/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lock } from '../src/auth/token-box.js';
import { startTestSlalom } from '../src/testing.js';
import { type Browser, type Network, startNetwork } from './network.js';

let net: Network;
let bea: Browser;
beforeAll(async () => {
  net = await startNetwork();
  bea = await net.person('Bea', 'bea@example.org');
});
afterAll(async () => net?.close());

const waiting = async () => (await (await fetch(`${net.ledgerUrl}/v1/pairing`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Box' }) })).json() as any).code as string;
const why = 'x-uploaders-look-only';

describe('sites from the slalom app', () => {
  let at = '', configId = '', uploaderId = '';
  const setup = (name: string) => ({
    name, uploaderIds: [uploaderId], columns: [
      { id: 's', name: 'Start', role: 'start', channels: [{ uploaderId, channel: 'C0' }] },
      { id: 'f', name: 'Finish', role: 'finish', channels: [{ uploaderId, channel: 'C5' }] },
    ],
  });

  it('makes a site and a setup as the person signed in, and a race from it', async () => {
    uploaderId = (await bea.api('POST', '/v1/uploaders/pair', { code: await waiting(), name: 'Shed box' })).json.id;
    const s = await bea.api('POST', '/v1/console/sites', { name: 'Mangahao', timeZone: 'Pacific/Auckland' });
    expect(s.status).toBe(201);
    at = `/v1/console/sites/${s.json.id}`;
    const c = await bea.api('POST', `${at}/configs`, setup('Shed'));
    expect(c.json).toMatchObject({ name: 'Shed', version: 1, updatedBy: 'Bea' });
    configId = c.json.id;
    const race = await bea.api('POST', '/v1/events', { name: 'Club race', fromConfig: { siteId: s.json.id, configId } });
    expect(race.json.points.map((p: any) => p.name)).toEqual(['Start', 'Finish']);
    expect((await bea.api('PUT', `${at}/configs/${configId}`, setup('Wired shed'))).json).toMatchObject({ name: 'Wired shed', version: 2 });
    expect((await bea.api('GET', `${at}/configs/${configId}/versions`)).json.map((v: any) => [v.version, v.name])).toEqual([[2, 'Wired shed'], [1, 'Shed']]);
    expect((await bea.api('POST', `${at}/configs/${configId}/restore`, { version: 1 })).json).toMatchObject({ name: 'Shed', version: 3 });
    expect((await bea.api('PATCH', at, { notes: 'Key in the shed' })).json.notes).toBe('Key in the shed');
    expect((await bea.api('GET', '/v1/console/sites')).json).toMatchObject([{ name: 'Mangahao', configCount: 1, uploaderCount: 1 }]);
    // The race keeps its own copy.
    expect((await bea.api('GET', `/v1/events/${race.json.event.id}`)).json.event).toMatchObject({ configName: 'Shed', configVersion: 1 });
  });

  it('passes on the ledger\'s refusals, and never reaches ledger events', async () => {
    const twice = await bea.api('POST', '/v1/console/sites', { name: 'mangahao' });
    expect(twice.status).toBe(409);
    expect(twice.json.message).toContain('already a site');
    expect((await bea.api('POST', `${at}/configs`, { fromEvent: uploaderId, name: 'x' })).status).toBe(400);
    expect((await fetch(`${net.slalom.url}/v1/console/sites`)).status).toBe(401);
    expect((await bea.api('GET', '/v1/console/events')).status).toBe(404);
  });

  it('lets people who signed in before this look, and keeps their say over uploaders', async () => {
    const cal = await net.person('Cal', 'cal@example.org');
    // As that sign-in was kept: the ledger's token alone, good for uploaders only.
    const cookie = [...cal.jar.values()].map((m) => m.get('apturo_slalom')).find(Boolean)!;
    const { rows: [row] } = await net.slalom.sql(`select s.id, s.token_hash, s.ledger_token from slalom.sessions s join slalom.people p on p.id = s.person_id where p.name = 'Cal'`);
    const { unlock } = await import('../src/auth/token-box.js');
    const [token, ...scopes] = unlock(row.ledger_token, cookie, row.token_hash)!.split(' ');
    expect(scopes).toEqual(['uploaders', 'sites']);
    await net.slalom.sql('update slalom.sessions set ledger_token = $1 where id = $2', [lock(token!, cookie, row.token_hash), row.id]);
    const list = await cal.fetch(`${net.slalom.url}/v1/console/sites`);
    expect([list.status, list.headers.get(why)]).toEqual([200, 'sign-in']);
    expect(await list.json()).toMatchObject([{ name: 'Mangahao', configs: [{ id: configId, name: 'Shed' }] }]);
    const one = (await cal.api('GET', at)).json;
    expect(one).toMatchObject({ canEditConfigs: false, configs: [{ name: 'Shed', version: 3 }], uploaderIds: [uploaderId] });
    expect(await cal.api('POST', '/v1/console/sites', { name: 'Tutea' })).toMatchObject({ status: 403, json: { signInAgain: true } });
    // Asking about sites didn't cost them their uploaders.
    const ups = await cal.fetch(`${net.slalom.url}/v1/uploaders`);
    expect([ups.status, ups.headers.get(why)]).toEqual([200, null]);
  });

  it('changes a local ledger\'s sites in local mode, once a name is typed', async () => {
    const ledger = await startTestLedger();
    const s = await startTestSlalom({ LEDGER_URL: ledger.url });
    const send = (method: string, path: string, body: unknown, name = 'Ann') => fetch(`${s.url}${path}`, { method, headers: { 'content-type': 'application/json', ...(name ? { 'x-actor': name } : {}) }, body: body ? JSON.stringify(body) : undefined });
    try {
      expect((await send('POST', '/v1/console/sites', { name: 'Shed course' }, '')).status).toBe(400);
      const site = await (await send('POST', '/v1/console/sites', { name: 'Shed course' })).json() as any;
      const c = await (await send('POST', `/v1/console/sites/${site.id}/configs`, { name: 'Two', uploaderIds: [], columns: [] })).json() as any;
      expect(c.updatedBy).toBe('Ann');
      await fetch(`${ledger.url}/v1/pairing`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"Shed"}' });
      const u = (await (await fetch(`${s.url}/v1/uploaders`)).json() as any[])[0];
      expect((await send('PUT', `/v1/console/sites/${site.id}/uploaders/${u.id}`, null)).status).toBe(204);
      expect((await send('DELETE', `/v1/console/sites/${site.id}/configs/${c.id}`, null)).status).toBe(204);
    } finally { await s.close(); await ledger.close(); }
  });
});
