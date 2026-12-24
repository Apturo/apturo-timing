import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Browser, type Network, startNetwork } from './network.js';

let net: Network;
let lead: Browser, mum: Browser, dad: Browser, stranger: Browser;
let eventId = '', slug = '';
const cls: Record<string, string> = {};
let hine = '', aroha = '', tama = '';

const ok = (r: { status: number; json: any }, status = 200) => { expect(r.status, JSON.stringify(r.json)).toBe(status); return r.json; };
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const year = new Date().getUTCFullYear() + 1;

async function eventWith(name: string, date: string, classes: (string | { name: string; limit: number })[]) {
  const d = ok(await lead.api('POST', '/v1/events', { name, date, timeZone: 'Pacific/Auckland' }), 201);
  const ids: Record<string, string> = {};
  for (const c of classes) {
    const body = typeof c === 'string' ? { name: c } : c;
    ids[body.name] = ok(await lead.api('POST', `/v1/events/${d.event.id}/classes`, body), 201).id;
  }
  const now = ok(await lead.api('GET', `/v1/events/${d.event.id}`));
  const page = ok(await lead.api('PUT', `/v1/events/${d.event.id}/page`, {
    name, date, timeZone: 'Pacific/Auckland', venue: 'Mangahao', entriesCloseAt: future(10), version: now.page.version,
  }));
  const pub = ok(await lead.api('POST', `/v1/events/${d.event.id}/publish`, { published: true, version: page.version }));
  return { id: d.event.id as string, slug: pub.slug as string, classes: ids, version: pub.version as number };
}

beforeAll(async () => {
  net = await startNetwork();
  lead = await net.person('Lena Lead', 'lena@example.org');
  mum = await net.person('Hine Ngata', 'hine@example.org');
  dad = await net.person('Rua Smith', 'rua@example.org');
  stranger = await net.person('Sam Stranger', 'sam@example.org');
  const e = await eventWith('Club Race', `${year}-03-07`, ['K1W U14', 'K1W', 'C2X', { name: 'K1M', limit: 1 }, 'K1 Open']);
  eventId = e.id; slug = e.slug; Object.assign(cls, e.classes);
  hine = ok(await mum.api('POST', '/v1/me/paddlers', { name: 'Hine Ngata', birthDate: '1985-04-02', races: ['K1W'], club: 'Hutt', self: true }), 201).id;
  aroha = ok(await mum.api('POST', '/v1/me/paddlers', { name: 'Aroha Ngata', birthDate: `${year - 13}-06-01`, races: ['K1W'], club: 'Hutt', showAs: 'initial' }), 201).id;
  tama = ok(await dad.api('POST', '/v1/me/paddlers', { name: 'Tama Smith', birthDate: '1990-01-01', races: ['K1M'], club: 'Kaituna', self: true }), 201).id;
});
afterAll(async () => net?.close());

describe('entering', () => {
  it('offers each of your paddlers the classes they can enter, narrowest first', async () => {
    const y = ok(await mum.api('GET', `/v1/public/events/${slug}/yours`));
    const a = y.paddlers.find((p: any) => p.id === aroha);
    expect(a.eligible).toEqual([cls['K1W U14'], cls.K1W, cls.C2X, cls['K1 Open']]);
    expect(a.suggested).toEqual([cls['K1W U14']]); // she races K1 women: the narrowest K1 class she fits, even the first time
    expect(y.paddlers.find((p: any) => p.id === hine).eligible).toEqual([cls.K1W, cls.C2X, cls['K1 Open']]);
    expect((await new (lead.constructor as any)(net).api('GET', `/v1/public/events/${slug}/yours`)).status).toBe(401);
  });

  it('enters, shows them on the public list as they chose, and leaves a repeat alone', async () => {
    const y = ok(await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: aroha, classIds: [cls['K1W U14']] }));
    expect(y.paddlers.find((p: any) => p.id === aroha).entries).toEqual([expect.objectContaining({ className: 'K1W U14', late: false, partner: null })]);
    ok(await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: aroha, classIds: [cls['K1W U14']] }));
    const page = ok(await stranger.api('GET', `/v1/public/events/${slug}`));
    const u14 = page.classes.find((c: any) => c.name === 'K1W U14');
    expect(u14).toMatchObject({ entered: 1, list: [{ name: 'Aroha N.', club: 'Hutt', partner: null }] });
  });

  it('refuses classes a paddler can\'t enter, someone else\'s paddler, and a crew with no partner', async () => {
    const e1 = await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: hine, classIds: [cls['K1W U14']] });
    expect(e1.status).toBe(409);
    expect(e1.json.message).toMatch(/Hine Ngata can't enter K1W U14\. It's for: Women, born \d{4} or later/);
    expect((await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: hine, classIds: [cls.K1M] })).status).toBe(409);
    expect((await stranger.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: aroha, classIds: [cls.K1W] })).status).toBe(404);
    const c2 = await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: hine, classIds: [cls.C2X] });
    expect(c2.status).toBe(400);
    expect(c2.json.message).toMatch(/Who's paddling with Hine Ngata/);
  });

  it('enters a crew with another of your paddlers or a partner by name', async () => {
    const y = ok(await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: hine, classIds: [cls.C2X, cls.K1W], partnerId: aroha }));
    expect(y.paddlers.find((p: any) => p.id === hine).entries.map((e: any) => [e.className, e.partner])).toEqual([['K1W', null], ['C2X', 'Aroha Ngata']]); // in the event's class order
    // The crew shows on Aroha too, and she can't be put in a second C2X crew.
    expect(y.paddlers.find((p: any) => p.id === aroha).entries.map((e: any) => [e.className, e.partner])).toEqual([['K1W U14', null], ['C2X', 'Hine Ngata']]);
    ok(await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: aroha, classIds: [cls.C2X], partnerName: 'Someone' }));
    expect(ok(await mum.api('GET', `/v1/public/events/${slug}/yours`)).paddlers.find((p: any) => p.id === aroha).entries).toHaveLength(2);
    ok(await dad.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: tama, classIds: [cls.C2X], partnerName: 'Mere Smith' }));
    const c2x = ok(await stranger.api('GET', `/v1/public/events/${slug}`)).classes.find((c: any) => c.name === 'C2X');
    expect(c2x.list).toEqual([{ name: 'Hine Ngata', club: 'Hutt', partner: 'Aroha N.' }, { name: 'Tama Smith', club: 'Kaituna', partner: 'Mere Smith' }]);
  });

  it('stops at a class\'s limit', async () => {
    ok(await dad.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: tama, classIds: [cls.K1M] }));
    const someone = ok(await stranger.api('POST', '/v1/me/paddlers', { name: 'Sam Stranger', birthDate: '1980-01-01', races: ['K1M'], self: true }), 201).id;
    const full = await stranger.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: someone, classIds: [cls.K1M] });
    expect(full.status).toBe(409);
    expect(full.json.message).toMatch(/K1M is full \(1 entries\)/);
  });

  it('withdraws your own entries only', async () => {
    const y = ok(await mum.api('GET', `/v1/public/events/${slug}/yours`));
    const k1w = y.paddlers.find((p: any) => p.id === hine).entries.find((e: any) => e.className === 'K1W');
    expect((await dad.api('DELETE', `/v1/public/events/${slug}/entries/${k1w.id}`)).status).toBe(404);
    const after = ok(await mum.api('DELETE', `/v1/public/events/${slug}/entries/${k1w.id}`));
    expect(after.paddlers.find((p: any) => p.id === hine).entries.map((e: any) => e.className)).toEqual(['C2X']);
    expect(ok(await stranger.api('GET', `/v1/public/events/${slug}`)).classes.find((c: any) => c.name === 'K1W').entered).toBe(0);
  });

  it('hides names when the event says so, keeping the numbers', async () => {
    const d = ok(await lead.api('GET', `/v1/events/${eventId}`));
    ok(await lead.api('PUT', `/v1/events/${eventId}/page`, { ...d.page, hideNames: true }));
    const page = ok(await stranger.api('GET', `/v1/public/events/${slug}`));
    expect(page.classes.find((c: any) => c.name === 'C2X')).toMatchObject({ entered: 2, list: null });
    ok(await lead.api('PUT', `/v1/events/${eventId}/page`, { ...d.page, hideNames: false, version: d.page.version + 1 }));
  });
});

describe('the organisers\' list', () => {
  it('shows everyone with how they entered, never a date of birth, to the event\'s people only', async () => {
    expect((await stranger.api('GET', `/v1/events/${eventId}/entries`)).status).toBe(404); // not on the event: as if it didn't exist
    const l = ok(await lead.api('GET', `/v1/events/${eventId}/entries`));
    expect(l.entries.state).toBe('open');
    expect(l.list.find((e: any) => e.name === 'Aroha Ngata')).toMatchObject({ account: true, byOrganiser: false, late: false, enteredBy: 'Hine Ngata', withdrawnAt: null });
    expect(l.list.find((e: any) => e.withdrawnAt)).toMatchObject({ name: 'Hine Ngata', withdrawnBy: 'Hine Ngata' });
    expect(JSON.stringify(l)).not.toMatch(/birth|1985/);
  });

  it('once entries close, the public can\'t enter or withdraw, but organisers can, marked late, past the limit', async () => {
    await net.slalom.sql(`update slalom.events set entries_close_at = now() - interval '1 minute' where id = $1`, [eventId]);
    const closed = await mum.api('POST', `/v1/public/events/${slug}/entries`, { paddlerId: hine, classIds: [cls.K1W] });
    expect(closed.status).toBe(409);
    expect(closed.json.message).toMatch(/Entries have closed/);
    const y = ok(await mum.api('GET', `/v1/public/events/${slug}/yours`));
    const u14 = y.paddlers.find((p: any) => p.id === aroha).entries[0];
    expect((await mum.api('DELETE', `/v1/public/events/${slug}/entries/${u14.id}`)).status).toBe(409);

    const late = ok(await lead.api('POST', `/v1/events/${eventId}/entries`, { name: 'Wiremu Late', club: 'Wairoa', classId: cls.K1M }), 201);
    expect(late).toMatchObject({ name: 'Wiremu Late', late: true, account: false, byOrganiser: true, enteredBy: 'Lena Lead' });
    expect((await lead.api('POST', `/v1/events/${eventId}/entries`, { name: 'wiremu late', club: 'Wairoa', classId: cls.K1M })).status).toBe(409);
    expect((await lead.api('POST', `/v1/events/${eventId}/entries`, { name: 'Solo', classId: cls.C2X })).status).toBe(400);
    expect((await mum.api('POST', `/v1/events/${eventId}/entries`, { name: 'Sneaky', classId: cls.K1W })).status).toBe(404);

    // Move, withdraw and bring back, each under the entry's version.
    const moved = ok(await lead.api('PATCH', `/v1/events/${eventId}/entries/${late.id}`, { classId: cls['K1 Open'], version: late.version }));
    expect(moved).toMatchObject({ classId: cls['K1 Open'], version: late.version + 1 });
    const stale = await lead.api('PATCH', `/v1/events/${eventId}/entries/${late.id}`, { withdrawn: true, version: late.version });
    expect(stale.status).toBe(409);
    expect(stale.json.current.classId).toBe(cls['K1 Open']);
    const out = ok(await lead.api('PATCH', `/v1/events/${eventId}/entries/${late.id}`, { withdrawn: true, version: moved.version }));
    expect(out.withdrawnBy).toBe('Lena Lead');
    expect(ok(await lead.api('PATCH', `/v1/events/${eventId}/entries/${late.id}`, { withdrawn: false, version: out.version })).withdrawnAt).toBeNull();
  });

  it('suggests the classes a paddler raced last time at the next event', async () => {
    const next = await eventWith('Winter Series', `${year}-07-01`, ['K1W U14', 'K1W U16', 'K1W']);
    const a = ok(await mum.api('GET', `/v1/public/events/${next.slug}/yours`)).paddlers.find((p: any) => p.id === aroha);
    expect(a.suggested).toEqual([next.classes['K1W U14']]);
  });
});

describe('emails', () => {
  it('tells whoever entered, and tells them when the organisers change it', async () => {
    const e = await eventWith('Email Race', `${year}-04-04`, ['K1W', 'C2X', 'K1 Open']);
    net.slalom.mail.sent.length = 0;
    ok(await mum.api('POST', `/v1/public/events/${e.slug}/entries`, { paddlerId: hine, classIds: [e.classes.K1W, e.classes.C2X], partnerId: aroha }));
    const m = net.slalom.mail.last('hine@example.org')!;
    expect(m.subject).toBe('Hine Ngata is entered: Email Race');
    expect(m.text).toMatch(/Hine Ngata is entered in K1W and C2X \(with Aroha Ngata\) at Email Race, \w{3},? 4 April \d{4} at Mangahao\./);
    expect(m.text).toMatch(/until entries close/);
    expect(m.html).toContain(`/#/e/${e.slug}`);
    // Entering the same classes again sends nothing.
    ok(await mum.api('POST', `/v1/public/events/${e.slug}/entries`, { paddlerId: hine, classIds: [e.classes.K1W] }));
    expect(net.slalom.mail.sent).toHaveLength(1);

    const l = ok(await lead.api('GET', `/v1/events/${e.id}/entries`)).list;
    const k1w = l.find((x: any) => x.classId === e.classes.K1W);
    const moved = ok(await lead.api('PATCH', `/v1/events/${e.id}/entries/${k1w.id}`, { classId: e.classes['K1 Open'], version: k1w.version }));
    expect(net.slalom.mail.last('hine@example.org')!.text).toMatch(/moved Hine Ngata from K1W to K1 Open at Email Race/);
    const out = ok(await lead.api('PATCH', `/v1/events/${e.id}/entries/${k1w.id}`, { withdrawn: true, version: moved.version }));
    expect(net.slalom.mail.last('hine@example.org')!.subject).toBe('Hine Ngata withdrawn: Email Race');
    ok(await lead.api('PATCH', `/v1/events/${e.id}/entries/${k1w.id}`, { withdrawn: false, version: out.version }));
    expect(net.slalom.mail.last('hine@example.org')!.subject).toBe('Hine Ngata is entered again: Email Race');
    // Organisers' own entries (no account) send nothing; a failing mailer doesn't stop entering.
    const n = net.slalom.mail.sent.length;
    ok(await lead.api('POST', `/v1/events/${e.id}/entries`, { name: 'No Account', classId: e.classes.K1W }), 201);
    expect(net.slalom.mail.sent).toHaveLength(n);
    net.slalom.mail.failWith = new Error('SES is down');
    try {
      ok(await dad.api('POST', `/v1/public/events/${e.slug}/entries`, { paddlerId: tama, classIds: [e.classes['K1 Open']] }));
    } finally { net.slalom.mail.failWith = null; }
  });
});
