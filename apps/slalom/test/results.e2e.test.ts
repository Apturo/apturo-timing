import type { PublicResults } from '@apturo-timing/slalom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startNetwork } from './network.js';

let net: Awaited<ReturnType<typeof startNetwork>>;
let lead: Awaited<ReturnType<typeof net.person>>;
beforeAll(async () => { net = await startNetwork(); lead = await net.person('Lena Lead', 'lena@example.org'); });
afterAll(async () => net?.close());

const ok = (r: { status: number; json: any }, status = 200) => { expect(r.status, JSON.stringify(r.json)).toBe(status); return r.json; };
const wait = () => new Promise((r) => setTimeout(r, 2_100));

describe('live results on the public page', () => {
  it('shows a published event\'s results to anyone as they happen, with names as chosen', async () => {
    const d = ok(await lead.api('POST', '/v1/events', { name: 'Live Race', date: '2027-03-13', timeZone: 'Pacific/Auckland', venue: 'Mangahao', raceType: 'combined' }), 201);
    const id = d.event.id, [one, two] = d.sets;
    const get = async (slug = 'live-race-2027') => { const r = await fetch(`${net.slalom.url}/v1/public/events/${slug}/results`); return { status: r.status, json: await r.json() as PublicResults }; };
    expect((await get()).status).toBe(404);
    const slug = ok(await lead.api('POST', `/v1/events/${id}/publish`, { published: true, version: ok(await lead.api('GET', `/v1/events/${id}`)).page.version })).slug;
    expect((await get(slug)).json).toEqual({ live: null, locked: false, views: [] });

    ok(await lead.api('POST', `/v1/sets/${one.id}/runs`, { text: 'Bib\tName\tClub\tClass\n1\tAnn Lee\tHutt\tK1W\n2\tBea Ray\tWairoa\tK1W' }), 201);
    ok(await lead.api('POST', `/v1/sets/${two.id}/copy`, { setId: one.id }), 201);
    const runs = ok(await lead.api('GET', `/v1/events/${id}`)).runs;
    ok(await lead.api('PATCH', `/v1/runs/${runs[1].id}`, { field: 'status', value: 'DNF', version: runs[1].versions.status }));
    await net.slalom.sql('update slalom.paddlers set show_as = \'initial\' where event_id = $1 and name = \'Ann Lee\'', [id]);
    await wait();
    const r = (await get(slug)).json;
    expect(r.views.map((v) => [v.name, v.how])).toEqual([['Result', 'sum'], ['Run 1', 'run'], ['Run 2', 'run']]);
    const rows = r.views[1]!.classes[0]!.groups[0]!.rows;
    expect(rows.map((x) => [x.bib, x.name, x.club, x.state])).toEqual([['1', 'Ann L.', 'Hutt', 'wait'], ['2', 'Bea Ray', 'Wairoa', 'DNF']]);

    // Hidden names go at once, not when the shared answer runs out.
    const p = ok(await lead.api('GET', `/v1/events/${id}`)).page;
    ok(await lead.api('PUT', `/v1/events/${id}/page`, { name: p.name, date: p.date, timeZone: p.timeZone, venue: p.venue, hideNames: true, version: p.version }));
    const hidden = await get(slug);
    expect(hidden.json.views[0]!.classes[0]!.groups[0]!.rows.map((x) => x.name)).toEqual([null, null]);
    expect(JSON.stringify(hidden.json)).not.toMatch(/Ann|Bea/);

    // Locked: these are the final results, and the page itself can still be edited.
    expect(hidden.json).toMatchObject({ locked: false });
    ok(await lead.api('POST', `/v1/events/${id}/lock`, { markMissing: false }));
    await wait();
    expect((await get(slug)).json).toMatchObject({ locked: true });
    const p2 = ok(await lead.api('GET', `/v1/events/${id}`)).page;
    ok(await lead.api('PUT', `/v1/events/${id}/page`, { name: p2.name, date: p2.date, timeZone: p2.timeZone, venue: 'Mangahao', version: p2.version }));

    // Timed on a laptop: the runs here aren't the race.
    ok(await lead.api('POST', `/v1/events/${id}/download-link`, {}), 201);
    await net.slalom.sql('update slalom.events set downloaded_at = now() where id = $1', [id]);
    await wait();
    expect((await get(slug)).json).toEqual({ live: null, locked: false, views: [] });
  });
});
