import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { type EventPageRequest, SlalomClient, SlalomError } from '@apturo-timing/slalom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { endOfDayIn } from '../src/events/dates.js';
import { slugFrom } from '../src/events/pages.js';
import { startTestSlalom, type TestSlalom } from '../src/testing.js';

let ledger: TestLedger;
let s: TestSlalom;
let ann: SlalomClient;
let bob: SlalomClient;
let visitor: SlalomClient;

beforeAll(async () => {
  ledger = await startTestLedger();
  s = await startTestSlalom({ LEDGER_URL: ledger.url });
  ann = new SlalomClient({ baseUrl: s.url, actor: 'Ann' });
  bob = new SlalomClient({ baseUrl: s.url, actor: 'Bob' });
  visitor = new SlalomClient({ baseUrl: s.url });
});
afterAll(async () => { await s?.close(); await ledger?.close(); });

const refused = async (p: Promise<unknown>): Promise<SlalomError> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(SlalomError);
  return e as SlalomError;
};

const details = (over: Partial<EventPageRequest> & { version: number }): EventPageRequest => ({
  name: 'Mangahao Club Race', date: '2027-03-07', timeZone: 'Pacific/Auckland', venue: 'Mangahao Power Station', mapUrl: 'https://maps.example.org/mangahao',
  description: 'A friendly club race.\nAll welcome.', programme: '9:00 briefing\n10:00 first start', fees: '$20, pay on the day', contact: 'Ann, 021 000 000',
  ...over,
});

describe('dates', () => {
  it('closes at the end of the day where the event is held', () => {
    // 11:59:59 pm on 21 February in Auckland (daylight saving, UTC+13) is 10:59:59 UTC.
    expect(endOfDayIn('2027-02-21', 'Pacific/Auckland').toISOString()).toBe('2027-02-21T10:59:59.000Z');
    expect(endOfDayIn('2027-07-01', 'Pacific/Auckland').toISOString()).toBe('2027-07-01T11:59:59.000Z');
    expect(endOfDayIn('2027-02-21', null).toISOString()).toBe('2027-02-21T23:59:59.000Z');
  });
  it('makes a short address from the name and year', () => {
    expect(slugFrom('Mangahao Club Race', '2027-03-07')).toBe('mangahao-club-race-2027');
    expect(slugFrom('Nationals 2027: Kayak Cross & Slalom', '2027-03-07')).toBe('nationals-2027-kayak-cross-slalom');
    expect(slugFrom('Wairoa Pōwhiri', null)).toBe('wairoa-powhiri');
  });
});

describe('the event page', () => {
  it('saves the details together, suggests a closing date, and refuses a save over someone else\'s', async () => {
    const d = await ann.createEvent({ name: 'Mangahao', date: '2027-03-07', timeZone: 'Pacific/Auckland' });
    expect(d.page).toMatchObject({ venue: '', publishedAt: null, entriesCloseAt: null, hideNames: false, suggestedClose: '2027-02-21T10:59:59.000Z' });
    const p = await ann.setEventPage(d.event.id, details({ version: d.page!.version, entriesCloseAt: d.page!.suggestedClose }));
    expect(p).toMatchObject({ name: 'Mangahao Club Race', venue: 'Mangahao Power Station', entriesCloseAt: '2027-02-21T10:59:59.000Z', version: d.page!.version + 1 });
    // Saving the same again is fine; Bob saving over Ann's change with the old version isn't.
    await ann.setEventPage(d.event.id, details({ version: d.page!.version, entriesCloseAt: d.page!.suggestedClose }));
    const e = await refused(bob.setEventPage(d.event.id, details({ version: d.page!.version, venue: 'Somewhere else' })));
    expect(e.status).toBe(409);
    expect(e.message).toMatch(/Ann changed the event's details/);
    expect((e.body as { current: { value: { venue: string } } }).current.value.venue).toBe('Mangahao Power Station');
    // A bad map link and a last day before the first are refused.
    expect((await refused(ann.setEventPage(d.event.id, details({ version: p.version, mapUrl: 'javascript:alert(1)' })))).status).toBe(400);
    expect((await refused(ann.setEventPage(d.event.id, details({ version: p.version, endDate: '2027-03-01' })))).status).toBe(400);
  });

  it('publishes with a date and venue, at a free short address, and lists it for anyone', async () => {
    const a = await ann.createEvent({ name: 'Wairoa Slalom', date: '2027-04-10' });
    expect((await refused(ann.publish(a.event.id, true, a.page!.version))).message).toMatch(/date and venue/);
    const p = await ann.setEventPage(a.event.id, details({ name: 'Wairoa Slalom', date: '2027-04-10', venue: 'Wairoa River', version: a.page!.version }));
    const pub = await ann.publish(a.event.id, true, p.version);
    expect(pub.slug).toBe('wairoa-slalom-2027');
    expect(pub.publishedAt).not.toBeNull();
    // A second event with the same name gets -2.
    const b = await ann.createEvent({ name: 'Wairoa Slalom', date: '2027-11-20' });
    const pb = await ann.setEventPage(b.event.id, details({ name: 'Wairoa Slalom', date: '2027-11-20', venue: 'Wairoa River', version: b.page!.version }));
    expect((await ann.publish(b.event.id, true, pb.version)).slug).toBe('wairoa-slalom-2027-2');
    // Taking an address another event has is refused.
    const pb2 = (await ann.event(b.event.id)).page!;
    expect((await refused(ann.setEventPage(b.event.id, details({ name: 'Wairoa Slalom', date: '2027-11-20', venue: 'Wairoa River', slug: 'wairoa-slalom-2027', version: pb2.version })))).status).toBe(409);

    const list = await visitor.publicEvents();
    const slugs = list.upcoming.map((e) => e.slug);
    expect(slugs.indexOf('wairoa-slalom-2027')).toBeLessThan(slugs.indexOf('wairoa-slalom-2027-2'));
    const page = await visitor.publicEvent('Wairoa-Slalom-2027');
    expect(page).toMatchObject({ name: 'Wairoa Slalom', venue: 'Wairoa River', published: true, entries: { state: 'none' }, you: { role: null } });

    // Back to a draft: off the list, and its address finds nothing.
    await ann.publish(a.event.id, false, (await ann.event(a.event.id)).page!.version);
    expect((await visitor.publicEvents()).upcoming.map((e) => e.slug)).not.toContain('wairoa-slalom-2027');
    expect((await refused(visitor.publicEvent('wairoa-slalom-2027'))).status).toBe(404);
    // Its people can still preview it.
    expect(await ann.preview(a.event.id)).toMatchObject({ published: false, slug: 'wairoa-slalom-2027' });
  });

  it('says in the races list where a race is, how many are entered, and its runs and boats', async () => {
    const d = await ann.createEvent({ name: 'Listed race', date: '2027-05-02', timeZone: 'Pacific/Auckland' });
    const mine = async () => (await ann.events()).find((e) => e.id === d.event.id)!;
    expect(await mine()).toMatchObject({ venue: '', entriesState: 'none', entriesCloseAt: null, entered: 0, sets: 0, boats: 0 });
    const p = await ann.setEventPage(d.event.id, details({ name: 'Listed race', date: '2027-05-02', endDate: '2027-05-03', version: d.page!.version, entriesCloseAt: '2027-04-18T11:59:59.000Z' }));
    await ann.publish(d.event.id, true, p.version);
    const { set } = await ann.addSet(d.event.id, { name: 'Run 1', course: { gates: 3, sections: [] } });
    await ann.addSet(d.event.id, { name: 'Run 2', course: { gates: 3, sections: [] } });
    await ann.addRuns(set.id, { text: 'Bib\tName\tClass\n1\tAroha Ngata\tK1W\n2\tBen Carter\tK1M' });
    const cls = (await ann.event(d.event.id)).classes[0]!;
    await ann.addEntry(d.event.id, { name: 'Chloe Tait', classId: cls.id });
    const out = await ann.addEntry(d.event.id, { name: 'Dan Moss', classId: cls.id });
    await ann.changeEntry(d.event.id, out.id, { withdrawn: true, version: out.version });
    expect(await mine()).toMatchObject({ venue: 'Mangahao Power Station', endDate: '2027-05-03', published: true, entriesState: 'open', entered: 1, sets: 2, boats: 2 });
  });

  it('shows whether entries are open, and each class with who can enter it', async () => {
    const d = await ann.createEvent({ name: 'Kaituna Cup', date: '2027-05-01', timeZone: 'Pacific/Auckland' });
    await ann.addClass(d.event.id, { name: 'K1W U16' });
    await ann.addClass(d.event.id, { name: 'Novice', rule: { boat: 'K1', category: 'open', minAge: null, maxAge: 12, ageBy: 'day' }, limit: 20 });
    await ann.addClass(d.event.id, { name: 'Raft race' });
    const later = new Date(Date.now() + 86_400_000).toISOString();
    const p = await ann.setEventPage(d.event.id, details({ name: 'Kaituna Cup', date: '2027-05-01', venue: 'Okere Falls', entriesCloseAt: later, version: d.page!.version }));
    const pub = await ann.publish(d.event.id, true, p.version);
    const page = await visitor.publicEvent(pub.slug!);
    expect(page.entries.state).toBe('open');
    expect(page.classes.map((c) => [c.name, c.title, c.who, c.limit])).toEqual([
      ['K1W U16', 'K1 women, under 16', 'Women, born 2011 or later', null],
      ['Novice', 'Novice', 'Anyone, 12 or younger on the day', 20],
      ['Raft race', 'Raft race', 'Anyone', null],
    ]);
    // Closed once the time has passed.
    const earlier = new Date(Date.now() - 60_000).toISOString();
    await ann.setEventPage(d.event.id, details({ name: 'Kaituna Cup', date: '2027-05-01', venue: 'Okere Falls', entriesCloseAt: earlier, version: pub.version }));
    expect((await visitor.publicEvent(pub.slug!)).entries.state).toBe('closed');
  });

  it('gives a pasted class its ready-made rule, and lets a class\'s rule and limit change', async () => {
    const d = await ann.createEvent({ name: 'Paste test', date: '2027-05-01' });
    const { set } = await ann.addSet(d.event.id, { name: 'Run 1' });
    await ann.addRuns(set.id, { text: 'Name\tClass\nAroha Ngata\tK1W Junior\nBen Carter\tSpecial' });
    const cls = (await ann.event(d.event.id)).classes;
    expect(cls.find((c) => c.name === 'K1W Junior')?.rule).toEqual({ boat: 'K1', category: 'women', minAge: null, maxAge: 18, ageBy: 'year' });
    const special = cls.find((c) => c.name === 'Special')!;
    expect(special.rule).toBeNull();
    const c1 = await ann.changeClass(special.id, { field: 'rule', value: { boat: 'C1', category: 'men', minAge: 35, maxAge: null, ageBy: 'year' }, version: special.version });
    expect(c1.rule).toMatchObject({ boat: 'C1', minAge: 35 });
    const c2 = await ann.changeClass(special.id, { field: 'limit', value: 12, version: c1.version });
    expect(c2.limit).toBe(12);
    const c3 = await ann.changeClass(special.id, { field: 'rule', value: null, version: c2.version });
    expect(c3.rule).toBeNull();
    expect((await refused(ann.changeClass(special.id, { field: 'rule', value: { boat: 'K1', category: 'women', minAge: 20, maxAge: 10, ageBy: 'year' }, version: c3.version }))).status).toBe(400);
  });
});
