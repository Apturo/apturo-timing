import type { PublicBoard } from '@apturo-timing/slalom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startNetwork } from './network.js';

let net: Awaited<ReturnType<typeof startNetwork>>;
let lead: Awaited<ReturnType<typeof net.person>>;
beforeAll(async () => { net = await startNetwork(); lead = await net.person('Lena Lead', 'lena@example.org'); });
afterAll(async () => net?.close());

const ok = (r: { status: number; json: any }, status = 200) => { expect(r.status, JSON.stringify(r.json)).toBe(status); return r.json; };

/** Someone watching: every message so far, and a wait for one that fits. */
async function watch(slug: string) {
  const stop = new AbortController();
  const r = await fetch(`${net.slalom.url}/v1/public/events/${slug}/live/changes`, { signal: stop.signal });
  const seen: { event: string; data: PublicBoard }[] = [];
  if (r.status !== 200) return { status: r.status, seen, until: async () => { throw new Error('not watching'); }, close: () => stop.abort() };
  void (async () => {
    let text = '';
    try {
      for await (const part of r.body! as unknown as AsyncIterable<Uint8Array>) {
        text += new TextDecoder().decode(part);
        const all = text.split('\n\n'); text = all.pop()!;
        for (const m of all) { const e = /^event: (.*)\ndata: (.*)$/.exec(m); if (e) seen.push({ event: e[1]!, data: JSON.parse(e[2]!) }); }
      }
    } catch { /* closed */ }
  })();
  const until = async (fits: (m: (typeof seen)[number]) => boolean) => {
    for (let i = 0; i < 100; i++) { const m = seen.find(fits); if (m) return m.data; await new Promise((x) => setTimeout(x, 50)); }
    throw new Error(`Nothing fitted in ${JSON.stringify(seen).slice(0, 600)}`);
  };
  return { status: 200, seen, until, close: () => stop.abort() };
}

describe('the live board', () => {
  it('sends times, splits, penalties and places as they happen, and only what changed', async () => {
    const d = ok(await lead.api('POST', '/v1/events', { name: 'Board Race', date: '2027-03-13', raceType: 'best', gates: 4, venue: 'Mangahao' }), 201), id = d.event.id, set = d.sets[0].id;
    const point = async (name: string, role: string) => ok(await lead.api('POST', `/v1/events/${id}/points`, { name, role }), 201).id;
    const start = await point('Start', 'start'), split = await point('Split 1', 'split'), finish = await point('Finish', 'finish');
    ok(await lead.api('POST', `/v1/sets/${set}/runs`, { text: 'Bib\tName\tClub\tClass\n1\tAnn Lee\tHutt\tK1W\n2\tBea Ray\tWairoa\tK1W\n9\tCy Poe\tHutt\tK1M' }), 201);
    const event = async () => ok(await lead.api('GET', `/v1/events/${id}`));
    const [ann, bea] = (await event()).runs.map((r: any) => r.id);
    const key = async (runId: string, pointId: string, time: string) => ok(await lead.api('POST', '/v1/times/key-in', { runId, pointId, version: 0, time }));
    expect((await watch('board-race-2027')).status).toBe(404);
    const slug = ok(await lead.api('POST', `/v1/events/${id}/publish`, { published: true, version: (await event()).page.version })).slug;
    ok(await lead.api('POST', `/v1/events/${id}/live`, { setId: set, version: (await event()).event.liveVersion }));

    const a = await watch(slug), b = await watch(slug);
    const first = await a.until((m) => m.event === 'board');
    await b.until((m) => m.event === 'board');
    expect([first.run, first.gates, first.splits, first.order.length]).toEqual([{ id: set, name: 'Run 1', live: true }, 4, ['Split 1'], 2]);
    expect(first.classes[0]!.boats.map((x) => [x.name, x.state])).toEqual([['Ann Lee', 'wait'], ['Bea Ray', 'wait']]);

    await key(ann, start, '10:00:00.00'); await key(ann, split, '10:00:40.50'); await key(ann, finish, '10:01:30.25');
    await key(bea, start, '10:01:00.00'); await key(bea, split, '10:01:40.10');
    ok(await lead.api('POST', '/v1/marks', { runId: bea, gate: 2, value: 2, version: 0, device: 'shed' }));
    const boatOf = (m: PublicBoard, runId: string) => m.classes.flatMap((c) => c.boats).find((x) => x.runId === runId);
    const later = await a.until((m) => m.event === 'board' && boatOf(m.data, bea)?.pen === 2 && !!boatOf(m.data, bea)?.splits[0]);
    expect(boatOf(later, bea)).toMatchObject({ state: 'course', splits: [{ time: '40.10', gap: '-0.40' }], marks: [{ gate: 2, value: 2 }], toLead: '90.25' });
    expect(later.classes.find((c) => c.boats.some((x) => x.runId === ann))!.rows).toMatchObject([{ rank: 1, name: 'Ann Lee', result: '90.25' }]);
    // The men's class hasn't changed: it isn't sent again. Everyone watching gets the same.
    expect(a.seen.slice(1).flatMap((m) => m.data.classes.flatMap((c) => c.boats)).some((x) => x.bib === '9')).toBe(false);
    expect(later.order).toHaveLength(2);
    await b.until((m) => boatOf(m.data, bea)?.pen === 2);

    // Names hidden, then taken off the web.
    const p = (await event()).page;
    ok(await lead.api('PUT', `/v1/events/${id}/page`, { name: p.name, date: p.date, timeZone: p.timeZone, venue: p.venue, hideNames: true, version: p.version }));
    const hidden = await a.until((m) => m.event === 'board' && m.data.classes.some((c) => c.boats.some((x) => x.name === null)));
    expect(JSON.stringify(hidden)).not.toMatch(/Ann|Bea|Cy Poe/);
    ok(await lead.api('POST', `/v1/events/${id}/publish`, { published: false, version: (await event()).page.version }));
    await a.until((m) => m.event === 'gone');
    a.close(); b.close();
  });
});
