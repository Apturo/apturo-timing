import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startInterval } from '../src/entries/startlist.service.js';
import { type Browser, type Network, startNetwork } from './network.js';

let net: Network;
let lead: Browser, mum: Browser, dad: Browser, stranger: Browser;
let eventId = '', slug = '';
const cls: Record<string, string> = {};
let hine = '', aroha = '', tama = '';
const year = new Date().getUTCFullYear() + 1;
const ok = (r: { status: number; json: any }, status = 200) => { expect(r.status, JSON.stringify(r.json)).toBe(status); return r.json; };

beforeAll(async () => {
  net = await startNetwork();
  lead = await net.person('Lena Lead', 'lena@example.org');
  mum = await net.person('Hine Ngata', 'hine@example.org');
  dad = await net.person('Rua Smith', 'rua@example.org');
  stranger = await net.person('Sam Stranger', 'sam@example.org');
  const d = ok(await lead.api('POST', '/v1/events', { name: 'Start Race', date: `${year}-05-02`, timeZone: 'Pacific/Auckland', raceType: 'best' }), 201);
  eventId = d.event.id;
  for (const c of ['K1W', 'K1M', 'C2X', 'K1 Open']) cls[c] = ok(await lead.api('POST', `/v1/events/${eventId}/classes`, { name: c }), 201).id;
  const now = ok(await lead.api('GET', `/v1/events/${eventId}`));
  const page = ok(await lead.api('PUT', `/v1/events/${eventId}/page`, { name: 'Start Race', date: `${year}-05-02`, timeZone: 'Pacific/Auckland', venue: 'Mangahao', entriesCloseAt: new Date(Date.now() + 86_400_000).toISOString(), version: now.page.version }));
  slug = ok(await lead.api('POST', `/v1/events/${eventId}/publish`, { published: true, version: page.version })).slug;
  hine = ok(await mum.api('POST', '/v1/me/paddlers', { name: 'Hine Ngata', birthDate: '1985-04-02', races: ['K1W'], club: 'Hutt', self: true }), 201).id;
  aroha = ok(await mum.api('POST', '/v1/me/paddlers', { name: 'Aroha Ngata', birthDate: `${year - 14}-06-01`, races: ['K1W'], club: 'Hutt', showAs: 'initial' }), 201).id;
  tama = ok(await dad.api('POST', '/v1/me/paddlers', { name: 'Tama Smith', birthDate: '1990-01-01', races: ['K1M'], club: 'Kaituna', self: true }), 201).id;
  ok(await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: hine, classIds: [cls.K1W!] }));
  ok(await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: aroha, classIds: [cls.K1W!, cls.C2X!], partnerId: hine }));
  ok(await dad.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: tama, classIds: [cls.K1M!] }));
  ok(await lead.api('POST', `/v1/events/${eventId}/entries`, { name: 'Wiremu Tane', club: 'Wairoa', classId: cls.K1M }), 201);
  ok(await lead.api('POST', `/v1/events/${eventId}/entries`, { name: 'Open Olive', classId: cls['K1 Open'] }), 201);
});
afterAll(async () => net?.close());

const options = { setName: 'Run 1', classOrder: [] as string[], order: 'entered', seed: 5, firstBib: 1, firstStart: '10:00', interval: 60, classGap: 120, warnWithinMinutes: 10 };

describe('the start list from the entries', () => {
  it('previews class by class, with bibs, start times and a warning for starts too close together', async () => {
    const p = ok(await lead.api('POST', `/v1/events/${eventId}/start-list/preview`, { ...options, classOrder: [cls.K1W, cls.K1M, cls.C2X] }));
    expect(p.rows.map((r: any) => [r.bib, r.sched, r.className, r.name])).toEqual([
      ['1', '10:00:00', 'K1W', 'Hine Ngata'], ['2', '10:01:00', 'K1W', 'Aroha Ngata'],
      ['3', '10:04:00', 'K1M', 'Tama Smith'], ['4', '10:05:00', 'K1M', 'Wiremu Tane'],
      ['5', '10:08:00', 'C2X', 'Aroha Ngata & Hine Ngata'],
    ]);
    expect(p.leftOut).toBe(1);
    expect(p.warnings.map((w: any) => w.text)).toEqual(['Hine Ngata starts at 10:00 and again at 10:08: 8 min apart', 'Aroha Ngata starts at 10:01 and again at 10:08: 7 min apart']);
    expect((await mum.api('POST', `/v1/events/${eventId}/start-list/preview`, { ...options, classOrder: [cls.K1W] })).status).toBe(404);
  });

  it('fills the run waiting for it once, with copies of registered paddlers (never their date of birth)', async () => {
    const made = ok(await lead.api('POST', `/v1/events/${eventId}/start-list`, { ...options, classOrder: [cls.K1W, cls.K1M, cls.C2X] }), 201);
    expect(made.runs).toBe(5);
    const d = ok(await lead.api('GET', `/v1/events/${eventId}`));
    expect(d.sets.map((x: any) => [x.name, x.id === made.setId])).toEqual([['Run 1', true], ['Run 2', false]]);
    const runs = d.runs.filter((r: any) => r.setId === made.setId);
    expect(runs.map((r: any) => [r.bib, r.sched])).toEqual([['1', '10:00:00'], ['2', '10:01:00'], ['3', '10:04:00'], ['4', '10:05:00'], ['5', '10:08:00']]);
    const copies = await net.slalom.sql('select name, birth_date, registered_id, show_as from slalom.paddlers where event_id = $1 and registered_id is not null order by name', [eventId]);
    expect(copies.rows).toEqual([
      { name: 'Aroha Ngata', birth_date: null, registered_id: aroha, show_as: 'initial' },
      { name: 'Hine Ngata', birth_date: null, registered_id: hine, show_as: 'full' },
      { name: 'Tama Smith', birth_date: null, registered_id: tama, show_as: 'full' },
    ]);
    const l = ok(await lead.api('GET', `/v1/events/${eventId}/entries`));
    expect(l.startList).toMatchObject({ setId: made.setId, setName: 'Run 1', publishedAt: null });
    expect(l.list.find((x: any) => x.name === 'Tama Smith').run).toMatchObject({ bib: '3', sched: '10:04:00' });
    expect(l.list.find((x: any) => x.name === 'Open Olive').run).toBeNull();
    const again = await lead.api('POST', `/v1/events/${eventId}/start-list`, { ...options, classOrder: [cls.K1W] });
    expect(again.status).toBe(409);
    expect(again.json.message).toMatch(/made already, in Run 1/);
  });

  it('adds a late entry after its class, with the next bib, moving nobody', async () => {
    const late = ok(await lead.api('POST', `/v1/events/${eventId}/entries`, { name: 'Late Lucy', club: 'Wairoa', classId: cls.K1W }), 201);
    const place = ok(await lead.api('POST', `/v1/events/${eventId}/entries/${late.id}/place`, {}), 201);
    expect(place).toMatchObject({ bib: '6', sched: '10:02:00', clash: false });
    const d = ok(await lead.api('GET', `/v1/events/${eventId}`));
    const set = d.runs.filter((r: any) => r.setId === d.sets[0].id);
    expect(set.map((r: any) => [r.bib, r.sched])).toEqual([['1', '10:00:00'], ['2', '10:01:00'], ['6', '10:02:00'], ['3', '10:04:00'], ['4', '10:05:00'], ['5', '10:08:00']]);
    expect((await lead.api('POST', `/v1/events/${eventId}/entries/${late.id}/place`, {})).status).toBe(409);
  });

  it('publishes it on the event page with names as chosen, emails everyone who entered once, and hides names when asked', async () => {
    expect(ok(await stranger.api('GET', `/v1/public/events/${slug}`)).startList).toBeNull();
    const hineAt = async () => ok(await mum.api('GET', `/v1/public/events/${slug}/yours`)).paddlers.find((p: any) => p.id === hine).entries;
    expect((await hineAt()).every((x: any) => x.run === null)).toBe(true);
    net.slalom.mail.sent.length = 0;
    expect((await lead.api('POST', `/v1/events/${eventId}/start-list/publish`, { published: true })).status).toBe(204);
    const sl = ok(await stranger.api('GET', `/v1/public/events/${slug}`)).startList;
    expect(sl.setName).toBe('Run 1');
    expect(sl.rows.map((r: any) => [r.bib, r.name, r.className])).toEqual([
      ['1', 'Hine Ngata', 'K1W'], ['2', 'Aroha N.', 'K1W'], ['6', 'Late Lucy', 'K1W'], ['3', 'Tama Smith', 'K1M'], ['4', 'Wiremu Tane', 'K1M'], ['5', 'Aroha N. & Hine Ngata', 'C2X'],
    ]);
    const m = net.slalom.mail.last('hine@example.org')!;
    expect(m.subject).toBe('Start list: Start Race');
    expect(m.text).toContain('Hine Ngata: bib 1, K1W, starts 10:00');
    expect(m.text).toContain('Aroha Ngata & Hine Ngata: bib 5, C2X, starts 10:08');
    expect(net.slalom.mail.last('rua@example.org')!.text).toContain('Tama Smith: bib 3, K1M, starts 10:04');
    expect(net.slalom.mail.sent).toHaveLength(2);
    // Your paddlers see their bibs and start times on the event page once it's public.
    expect((await hineAt()).map((x: any) => [x.className, x.run])).toEqual([['K1W', { bib: '1', sched: '10:00:00' }], ['C2X', { bib: '5', sched: '10:08:00' }]]);
    ok(await lead.api('POST', `/v1/events/${eventId}/start-list/publish`, { published: false }), 204);
    expect(ok(await stranger.api('GET', `/v1/public/events/${slug}`)).startList).toBeNull();
    ok(await lead.api('POST', `/v1/events/${eventId}/start-list/publish`, { published: true }), 204);
    expect(net.slalom.mail.sent).toHaveLength(2);

    const d = ok(await lead.api('GET', `/v1/events/${eventId}`));
    ok(await lead.api('PUT', `/v1/events/${eventId}/page`, { ...d.page, hideNames: true }));
    const hidden = ok(await stranger.api('GET', `/v1/public/events/${slug}`)).startList;
    expect(hidden.rows.every((r: any) => r.name === null)).toBe(true);
    expect(hidden.rows[0]).toMatchObject({ bib: '1', club: 'Hutt', className: 'K1W', sched: '10:00:00' });
  });
});

describe('the interval for late entries', () => {
  it('is the commonest gap within a class, not the gap between classes', () => {
    const r = (classId: string, sched: string) => ({ classId, sched });
    expect(startInterval([r('A', '10:00:00'), r('B', '10:03:00'), r('B', '10:04:00')])).toBe(60);
    expect(startInterval([r('A', '10:00:00'), r('B', '10:03:00'), r('C', '10:05:00')])).toBe(120);
    expect(startInterval([r('A', ''), r('A', '')])).toBe(60);
  });
});
