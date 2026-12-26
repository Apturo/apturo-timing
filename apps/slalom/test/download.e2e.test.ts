import { SlalomClient, SlalomError } from '@apturo-timing/slalom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';
import { type Browser, type Network, startNetwork } from './network.js';

let net: Network;
let laptop: TestSlalom;
let shed: SlalomClient;
let lead: Browser, mum: Browser, official: Browser;
let eventId = '', slug = '', link = '', localId = '';
const cls: Record<string, string> = {};
const year = new Date().getUTCFullYear() + 1;
const ok = (r: { status: number; json: any }, status = 200) => { expect(r.status, JSON.stringify(r.json)).toBe(status); return r.json; };
const refused = async (p: Promise<unknown>): Promise<SlalomError> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(SlalomError);
  return e as SlalomError;
};

beforeAll(async () => {
  net = await startNetwork();
  laptop = await startTestSlalom({ LEDGER_URL: net.ledgerUrl });
  shed = new SlalomClient({ baseUrl: laptop.url, actor: 'Timing shed' });
  lead = await net.person('Lena Lead', 'lena@example.org');
  mum = await net.person('Hine Ngata', 'hine@example.org');
  official = await net.person('Ollie Official', 'ollie@example.org');
  const d = ok(await lead.api('POST', '/v1/events', { name: 'Laptop Race', date: `${year}-06-06`, timeZone: 'Pacific/Auckland', raceType: 'heats-final' }), 201);
  eventId = d.event.id;
  for (const c of ['K1W', 'K1M', 'C2X']) cls[c] = ok(await lead.api('POST', `/v1/events/${eventId}/classes`, { name: c }), 201).id;
  const now = ok(await lead.api('GET', `/v1/events/${eventId}`));
  const page = ok(await lead.api('PUT', `/v1/events/${eventId}/page`, { name: 'Laptop Race', date: `${year}-06-06`, timeZone: 'Pacific/Auckland', venue: 'Mangahao', entriesCloseAt: new Date(Date.now() + 86_400_000).toISOString(), version: now.page.version }));
  slug = ok(await lead.api('POST', `/v1/events/${eventId}/publish`, { published: true, version: page.version })).slug;
  const hine = ok(await mum.api('POST', '/v1/me/paddlers', { name: 'Hine Ngata', birthDate: '1985-04-02', races: ['K1W'], club: 'Hutt', self: true }), 201).id;
  const aroha = ok(await mum.api('POST', '/v1/me/paddlers', { name: 'Aroha Ngata', birthDate: `${year - 14}-06-01`, races: ['K1W'], club: 'Hutt', showAs: 'initial' }), 201).id;
  ok(await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: hine, classIds: [cls.K1W!, cls.C2X!], partnerId: aroha }));
  ok(await lead.api('POST', `/v1/events/${eventId}/entries`, { name: 'Wiremu Tane', club: 'Wairoa', classId: cls.K1M }), 201);
  // An official on the race, who isn't a lead.
  const join = ok(await lead.api('POST', `/v1/events/${eventId}/link`, {}));
  ok(await official.api('POST', '/v1/join', { token: join.url.split('/join/')[1] }));
});
afterAll(async () => { await laptop?.close(); await net?.close(); });

describe('downloading an event to a laptop', () => {
  it('gives the lead a link, and the event to whoever has it, never dates of birth or emails', async () => {
    expect((await official.api('POST', `/v1/events/${eventId}/download-link`, {})).status).toBe(403);
    const l = ok(await lead.api('POST', `/v1/events/${eventId}/download-link`, {}), 201);
    link = l.link;
    expect(link).toMatch(/^http:\/\/localhost:3998\/v1\/download\/sd_[A-Za-z0-9_-]{32}$/);
    const served = await fetch(`${net.slalom.url}${new URL(link).pathname}`);
    const text = await served.text();
    expect(served.status).toBe(200);
    expect(text).not.toMatch(/1985|@example|birth|email/i);
    expect(JSON.parse(text).entries).toHaveLength(3);
  });

  it('makes the race on the laptop: details, classes with their rules, and the entries', async () => {
    // The laptop fetches the link itself; the test's hosted app lives at its real port.
    const real = `${net.slalom.url}${new URL(link).pathname}`;
    const r = await shed.downloadEvent(real);
    expect(r).toMatchObject({ added: 3, withdrawn: 0, startList: false });
    localId = r.eventId;
    const d = await shed.event(localId);
    expect([d.event.name, d.event.raceType, d.sets.map((x) => x.name)]).toEqual(['Laptop Race', 'heats-final', ['Heats', 'Final']]);
    expect(d.classes.map((c) => [c.name, c.rule?.category])).toEqual([['K1W', 'women'], ['K1M', 'men'], ['C2X', 'mixed']]);
    const l = await shed.entries(localId);
    // Entries made together share a time, so compare without order (the page groups them by class).
    expect(l.list.map((x) => [x.name, x.partner, x.enteredBy])).toEqual(expect.arrayContaining([
      ['Hine Ngata', null, 'Hine Ngata (online)'], ['Hine Ngata', 'Aroha Ngata', 'Hine Ngata (online)'], ['Wiremu Tane', null, 'Lena Lead (online)'],
    ]));
    expect(l.list).toHaveLength(3);
    expect(l.download).toMatchObject({ from: new URL(real).host, linkMadeAt: null });
    const again = await refused(shed.downloadEvent(real));
    expect(again.status).toBe(409);
    link = real;
  });

  it('gets the latest entries: new ones added, withdrawn ones marked, the start list once it\'s made, nothing moved', async () => {
    ok(await lead.api('POST', `/v1/events/${eventId}/start-list`, { setName: 'Heats', classOrder: [cls.K1W, cls.K1M, cls.C2X], order: 'entered', seed: 1, firstStart: '10:00', interval: 60 }), 201);
    const hosted = ok(await lead.api('GET', `/v1/events/${eventId}/entries`)).list;
    const wiremu = hosted.find((x: any) => x.name === 'Wiremu Tane');
    ok(await lead.api('PATCH', `/v1/events/${eventId}/entries/${wiremu.id}`, { withdrawn: true, version: wiremu.version }));
    ok(await lead.api('POST', `/v1/events/${eventId}/entries`, { name: 'Late Lucy', club: 'Wairoa', classId: cls.K1W }), 201);

    const r = await shed.latestEntries(localId);
    expect(r).toMatchObject({ added: 1, withdrawn: 1, startList: true });
    const d = await shed.event(localId);
    // Into the run waiting for it, not a third one.
    expect(d.sets.map((x) => x.name)).toEqual(['Heats', 'Final']);
    const set = d.sets[0]!;
    expect(d.runs.filter((x) => x.setId === set.id).map((x) => [x.bib, x.sched])).toEqual([['1', '10:00:00'], ['2', '10:01:00'], ['3', '10:02:00']]);
    const l = await shed.entries(localId);
    expect(l.startList).toMatchObject({ setId: set.id });
    expect(l.list.find((x) => x.name === 'Wiremu Tane')).toMatchObject({ withdrawnBy: 'Withdrawn online', run: { bib: '2' } });
    const lucy = l.list.find((x) => x.name === 'Late Lucy')!;
    expect(lucy.run).toBeNull();
    // A late entry goes on at the end of its class on the laptop, as on the hosted app.
    expect(await shed.placeLate(localId, lucy.id)).toMatchObject({ bib: '4', sched: '10:01:00' });
    // Its start list goes on the event page from the hosted app, which emails people; never from here.
    expect((await refused(shed.publishStartList(localId, true))).message).toMatch(/hosted app/);
    // Again: nothing new, nothing moved.
    expect(await shed.latestEntries(localId)).toMatchObject({ added: 0, withdrawn: 0, startList: false });
  });

  it('shows the hosted race as timed on a laptop, and a new link stops the old one', async () => {
    expect(ok(await lead.api('GET', `/v1/events/${eventId}/entries`)).download.downloadedAt).not.toBeNull();
    expect(ok(await mum.api('GET', `/v1/public/events/${slug}`)).timedOnLaptop).toBe(true);
    ok(await lead.api('POST', `/v1/events/${eventId}/download-link`, {}), 201);
    const e = await refused(shed.latestEntries(localId));
    expect(e.status).toBe(404);
    expect(e.message).toMatch(/doesn't work any more/);
  });

  it('only fetches download links', async () => {
    for (const bad of ['http://example.org/v1/download/sd_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'https://example.org/v1/events', 'not a link']) {
      expect((await refused(shed.downloadEvent(bad))).status).toBe(400);
    }
  });
});
