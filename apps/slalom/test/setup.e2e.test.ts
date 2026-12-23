import { randomUUID } from 'node:crypto';
import { LedgerClient } from '@apturo-timing/ledger-client';
import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { ConsoleClient } from '@apturo-timing/race-sheet';
import { SlalomClient, SlalomError } from '@apturo-timing/slalom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';
import { Placer } from '../src/times/placer.js';

/** Setting up a race's timing from what the ledger knows: a site's setup, and fire to identify. */
let ledger: TestLedger;
let s: TestSlalom;
let ann: SlalomClient;
let shed: { id: string; timy: LedgerClient };
let site: { id: string };
let wired: { id: string; version: number };

beforeAll(async () => {
  ledger = await startTestLedger();
  s = await startTestSlalom({ LEDGER_URL: ledger.url });
  ann = new SlalomClient({ baseUrl: s.url, actor: 'Ann' });
  const up = await ledger.admin().createUploader({ name: 'Shed Timy' });
  shed = { id: up.uploader.id, timy: new LedgerClient({ baseUrl: ledger.url, token: up.key.key }) };
  const consoleApi = new ConsoleClient({ baseUrl: ledger.url, actor: 'Ann' });
  site = await consoleApi.createSite({ name: 'Mangahao', timeZone: 'Pacific/Auckland' });
  const ch = (channel: string) => ({ uploaderId: shed.id, channel });
  wired = await consoleApi.createConfig(site.id, {
    name: 'Wired shed', uploaderIds: [shed.id],
    columns: [
      { id: 'start', name: 'Start', role: 'start', channels: [ch('C0'), ch('C1'), ch('C2')], hidden: false },
      { id: 'spare', name: 'Spare', role: 'ignored', channels: [ch('C4')], hidden: false },
      { id: 'split', name: 'Gate 9', role: 'split', channels: [ch('C3')], hidden: false },
      { id: 'finish', name: 'Finish', role: 'finish', channels: [ch('C5'), ch('C6'), ch('C7')], hidden: false },
    ],
  });
});
afterAll(async () => { await s?.close(); await ledger?.close(); });

const refused = async (p: Promise<unknown>): Promise<SlalomError> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(SlalomError);
  return e as SlalomError;
};
const get = async (path: string): Promise<any> => (await fetch(`${s.url}${path}`, { headers: { 'x-actor': 'Ann' } })).json();

describe("a race from a site's setup", () => {
  it('lists the sites and their setups the app can read', async () => {
    const sites = await get('/v1/info/sites');
    expect(sites).toEqual([expect.objectContaining({ id: site.id, name: 'Mangahao', timeZone: 'Pacific/Auckland', configs: [expect.objectContaining({ id: wired.id, name: 'Wired shed' })] })]);
  });

  it('takes its timing points (with channels in order), site and time zone from the setup', async () => {
    const d = await ann.createEvent({ name: 'Club race', date: '2026-12-27', fromConfig: { siteId: site.id, configId: wired.id } });
    expect(d.points.map((p) => [p.name, p.role, p.channels.map((c) => c.channel).join(' › ')])).toEqual([
      ['Start', 'start', 'C0 › C1 › C2'], ['Gate 9', 'split', 'C3'], ['Finish', 'finish', 'C5 › C6 › C7'],
    ]);
    expect(d.points.every((p) => p.channels.every((c) => c.uploaderId === shed.id))).toBe(true);
    expect(d.event).toMatchObject({ siteId: site.id, siteName: 'Mangahao', configId: wired.id, configName: 'Wired shed', configVersion: wired.version, timeZone: 'Pacific/Auckland' });

    // A copy of that race is at the same place, with the same setup.
    const copy = await ann.createEvent({ name: 'Club race 2', copyFrom: d.event.id });
    expect(copy.event).toMatchObject({ siteName: 'Mangahao', configName: 'Wired shed' });
    expect(copy.points).toHaveLength(3);
  });

  it('can be used later by a race with no timing points, but never on top of some', async () => {
    const bare = await ann.createEvent({ name: 'Set up later' });
    const d = await ann.useConfig(bare.event.id, { siteId: site.id, configId: wired.id });
    expect(d.points.map((p) => p.name)).toEqual(['Start', 'Gate 9', 'Finish']);
    expect(d.event.siteName).toBe('Mangahao');
    expect((await refused(ann.useConfig(bare.event.id, { siteId: site.id, configId: wired.id }))).status).toBe(409);
  });

  it("refuses a setup that isn't in the ledger, and copying and a setup at once", async () => {
    expect((await refused(ann.createEvent({ name: 'Nope', fromConfig: { siteId: site.id, configId: randomUUID() } }))).status).toBe(404);
    const other = await ann.createEvent({ name: 'Other' });
    expect((await refused(ann.createEvent({ name: 'Both', copyFrom: other.event.id, fromConfig: { siteId: site.id, configId: wired.id } }))).status).toBe(400);
  });

  it('lists uploaders with the sites they are used at', async () => {
    expect((await get('/v1/info/uploaders')).find((u: any) => u.id === shed.id)).toMatchObject({ name: 'Shed Timy', siteIds: [site.id] });
  });
});

describe('adding a timing point by hand', () => {
  it('puts it in course order: a split goes before the finish', async () => {
    const d = await ann.createEvent({ name: 'Order test', fromConfig: { siteId: site.id, configId: wired.id } });
    await ann.addPoint(d.event.id, { name: 'Gate 12', role: 'split', channels: [{ uploaderId: shed.id, channel: 'C4' }] });
    await ann.addPoint(d.event.id, { name: 'Backup finish', role: 'finish', channels: [] });
    await ann.addPoint(d.event.id, { name: 'Second start', role: 'start', channels: [] });
    expect((await ann.event(d.event.id)).points.map((p) => p.name)).toEqual(['Start', 'Second start', 'Gate 9', 'Gate 12', 'Finish', 'Backup finish']);
    // Even when a split already sits after the finish (moved there by hand), a new one goes before the finish.
    const late = await ann.createEvent({ name: 'Late split' });
    const fin = await ann.addPoint(late.event.id, { name: 'Finish', role: 'finish', channels: [] });
    const g = await ann.addPoint(late.event.id, { name: 'Gate 20', role: 'split', channels: [] });
    await ann.changePoint(g.id, { field: 'position', value: fin.position + 1, version: g.version });
    await ann.addPoint(late.event.id, { name: 'Gate 4', role: 'split', channels: [] });
    expect((await ann.event(late.event.id)).points.map((p) => p.name)).toEqual(['Gate 4', 'Finish', 'Gate 20']);
    const bare = await ann.createEvent({ name: 'Finish first' });
    await ann.addPoint(bare.event.id, { name: 'Finish', role: 'finish', channels: [] });
    await ann.addPoint(bare.event.id, { name: 'Start', role: 'start', channels: [] });
    expect((await ann.event(bare.event.id)).points.map((p) => p.name)).toEqual(['Start', 'Finish']);
  });
});

describe('checking the channels', () => {
  it("says when each timing point channel last fired, and what channels an uploader has sent on", async () => {
    const d = await ann.createEvent({ name: 'Check test', fromConfig: { siteId: site.id, configId: wired.id } });
    const r = await shed.timy.postImpulses({ impulses: [
      { id: randomUUID(), channel: 'C5', deviceTime: '11:00:00.0000', flags: [] },
      { id: randomUUID(), channel: 'C9', deviceTime: '11:00:01.0000', flags: [] },
    ] });
    const placer = s.app.get(Placer);
    for (let i = 0; i < 200 && placer.lastSeq < BigInt(r.results.at(-1)!.seq!); i++) await new Promise((ok) => setTimeout(ok, 25));
    const fired = await get(`/v1/events/${d.event.id}/points/fired`);
    expect(fired).toContainEqual({ uploaderId: shed.id, channel: 'C5', lastAt: expect.any(String) });
    expect(fired.some((f: any) => f.channel === 'C9')).toBe(false); // not one of the race's channels
    const ch = await get(`/v1/info/uploaders/${shed.id}/channels`);
    expect(ch.channels.map((c: any) => c.channel)).toEqual(expect.arrayContaining(['C5', 'C9']));
    expect((await fetch(`${s.url}/v1/info/uploaders/${randomUUID()}/channels`, { headers: { 'x-actor': 'Ann' } })).status).toBe(404);
  });

  it("refuses a channel another timing point of the race already has", async () => {
    const d = await ann.createEvent({ name: 'Taken test', fromConfig: { siteId: site.id, configId: wired.id } });
    const e = await refused(ann.addPoint(d.event.id, { name: 'Gate 3', role: 'split', channels: [{ uploaderId: shed.id, channel: 'C5' }] }));
    expect(e.status).toBe(409);
    expect(e.message).toMatch(/C5 is already Finish's/);
    const gate = d.points.find((p) => p.name === 'Gate 9')!;
    expect((await refused(ann.changePoint(gate.id, { field: 'channels', value: [{ uploaderId: shed.id, channel: 'C0' }], version: gate.version }))).status).toBe(409);
    const ok = await ann.changePoint(gate.id, { field: 'channels', value: [{ uploaderId: shed.id, channel: 'C3' }, { uploaderId: shed.id, channel: 'C4' }], version: gate.version });
    expect(ok.channels.map((c) => c.channel)).toEqual(['C3', 'C4']);
  });
});

describe('removing a timing point', () => {
  it("is refused while a boat has a time there (its times would go with it)", async () => {
    const d = await ann.createEvent({ name: 'Remove test', fromConfig: { siteId: site.id, configId: wired.id } });
    const { set } = await ann.addSet(d.event.id, { name: 'Run 1' });
    await ann.addRuns(set.id, { text: 'Bib\tName\n11\tAroha Ngata' });
    await ann.setLive(d.event.id, set.id, d.event.liveVersion);
    const r = await shed.timy.postImpulses({ impulses: [{ id: randomUUID(), channel: 'C0', deviceTime: '10:00:00.0000', flags: [] }] });
    const placer = s.app.get(Placer);
    for (let i = 0; i < 200 && placer.lastSeq < BigInt(r.results[0]!.seq!); i++) await new Promise((ok) => setTimeout(ok, 25));
    const start = d.points.find((p) => p.name === 'Start')!, gate = d.points.find((p) => p.name === 'Gate 9')!;
    const e = await refused(ann.removePoint(start.id, start.version));
    expect(e.status).toBe(409);
    expect(e.message).toMatch(/Start has times on 1 boat/);
    await ann.removePoint(gate.id, gate.version);
    expect((await ann.event(d.event.id)).points.map((p) => p.name)).toEqual(['Start', 'Finish']);
  });
});

describe('fire to identify', () => {
  it('says which uploader and channel fired since you started waiting, never the time, and ignores test impulses', async () => {
    const start = await get('/v1/info/fired');
    expect(start.fired).toEqual([]);
    const r = await shed.timy.postImpulses({ impulses: [
      { id: randomUUID(), channel: 'C6', deviceTime: '10:00:01.1234', flags: [] },
      { id: randomUUID(), channel: 'TEST', deviceTime: '10:00:02.0000', flags: ['test'] },
    ] });
    const last = BigInt(r.results.at(-1)!.seq!);
    const placer = s.app.get(Placer);
    for (let i = 0; i < 200 && placer.lastSeq < last; i++) await new Promise((ok) => setTimeout(ok, 25));
    const after = await get(`/v1/info/fired?after=${start.lastSeq}`);
    expect(after.fired).toEqual([{ seq: expect.any(String), uploaderId: shed.id, channel: 'C6', receivedAt: expect.any(String) }]);
    expect(JSON.stringify(after)).not.toContain('10:00:01');
    expect((await get(`/v1/info/fired?after=${after.lastSeq}`)).fired).toEqual([]);
    expect((await fetch(`${s.url}/v1/info/fired?after=x`)).status).toBe(400);
  });
});

describe('live updates', () => {
  it("tell open screens about every change to a race, such as a pasted start list or a new class", async () => {
    const d = await ann.createEvent({ name: 'Live test' });
    const { set } = await ann.addSet(d.event.id, { name: 'Run 1' });
    const ctrl = new AbortController();
    const res = await fetch(`${s.url}/v1/events/${d.event.id}/changes`, { headers: { 'x-actor': 'Ann' }, signal: ctrl.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    /** Wait for the next `changed` message. */
    const changed = async () => {
      let buf = '';
      const until = Date.now() + 3000;
      while (Date.now() < until) {
        const r = await Promise.race([reader.read(), new Promise<null>((ok) => setTimeout(() => ok(null), 3000))]);
        if (!r || r.done) break;
        buf += dec.decode(r.value);
        if (buf.includes('event: changed')) return true;
      }
      return false;
    };
    await ann.addRuns(set.id, { text: 'Bib,Name\n11,Aroha Ngata' });
    expect(await changed()).toBe(true);
    await ann.addClass(d.event.id, { name: 'K1W' });
    expect(await changed()).toBe(true);
    ctrl.abort();
  });
});
