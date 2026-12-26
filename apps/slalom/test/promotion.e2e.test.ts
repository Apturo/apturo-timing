import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startNetwork } from './network.js';

let net: Awaited<ReturnType<typeof startNetwork>>;
let lead: Awaited<ReturnType<typeof net.person>>;
beforeAll(async () => { net = await startNetwork(); lead = await net.person('Lena Lead', 'lena@example.org'); });
afterAll(async () => net?.close());

const ok = (r: { status: number; json: any }, status = 200) => { expect(r.status, JSON.stringify(r.json)).toBe(status); return r.json; };

describe('who goes through to a final', () => {
  it('fills the final from the heats, refuses a list that\'s out of date, and can be taken back until it starts', async () => {
    const d = ok(await lead.api('POST', '/v1/events', { name: 'Champs', date: '2027-04-11', raceType: 'heats-final' }), 201);
    const id = d.event.id, [heats, final] = d.sets;
    const point = async (name: string, role: string) => ok(await lead.api('POST', `/v1/events/${id}/points`, { name, role }), 201).id;
    const start = await point('Start', 'start'), finish = await point('Finish', 'finish');
    ok(await lead.api('POST', `/v1/sets/${heats.id}/runs`, { text: 'Bib\tName\tClub\tClass\n1\tAnn\tHutt\tK1W\n2\tBea\tHutt\tK1W\n3\tCat\tHutt\tK1W\n4\tDot\tHutt\tK1W' }), 201);
    const event = async () => ok(await lead.api('GET', `/v1/events/${id}`));
    const runs = (await event()).runs as any[];
    const key = async (runId: string, pointId: string, time: string) => ok(await lead.api('POST', '/v1/times/key-in', { runId, pointId, version: 0, time }));
    for (const [i, secs] of ['30', '31', '31'].entries()) { await key(runs[i].id, start, `10:0${i}:00`); await key(runs[i].id, finish, `10:0${i}:${secs}`); }
    ok(await lead.api('PATCH', `/v1/runs/${runs[3].id}`, { field: 'status', value: 'DNF', version: runs[3].versions.status }));
    const cls = (await event()).classes[0].id, [ann, bea, cat] = runs.map((r) => r.id);
    const body = { classes: [{ classId: cls, count: 2 }], first: '14:00', every: 2, gap: 5 };

    expect((await lead.api('POST', `/v1/sets/${heats.id}/promote`, body)).status).toBe(400);
    expect((await lead.api('POST', `/v1/sets/${final.id}/promote`, { ...body, classes: [{ classId: cls, count: 0 }] })).status).toBe(400);
    const stale = await lead.api('POST', `/v1/sets/${final.id}/promote`, { ...body, expect: [bea, ann] });
    expect([stale.status, stale.json.message]).toEqual([409, expect.stringMatching(/results have changed/)]);
    const stranger = await net.person('Sam Stranger', 'sam@example.org');
    expect((await stranger.api('POST', `/v1/sets/${final.id}/promote`, body)).status).toBeGreaterThanOrEqual(403);

    // Bea and Cat are level on the last place: both go. Slowest first.
    const made = ok(await lead.api('POST', `/v1/sets/${final.id}/promote`, { ...body, expect: [cat, bea, ann] }), 201) as any[];
    expect(made.map((r) => [r.bib, r.name, r.sched, r.classId])).toEqual([['3', 'Cat', '14:00:00', cls], ['2', 'Bea', '14:02:00', cls], ['1', 'Ann', '14:04:00', cls]]);
    expect((await lead.api('POST', `/v1/sets/${final.id}/promote`, body)).json.message).toMatch(/boats in it already/);

    const ids = made.map((r) => r.id);
    ok(await lead.api('POST', `/v1/sets/${final.id}/promote/undo`, { runIds: ids }), 204);
    expect((await event()).runs.filter((r: any) => r.setId === final.id)).toEqual([]);
    const again = ok(await lead.api('POST', `/v1/sets/${final.id}/promote`, { ...body, classes: [{ classId: cls, count: 1, out: [ann] }] }), 201) as any[];
    expect(again.map((r) => r.name)).toEqual(['Cat', 'Bea']);
    await key(again[0].id, start, '14:00:00');
    expect((await lead.api('POST', `/v1/sets/${final.id}/promote/undo`, { runIds: again.map((r) => r.id) })).status).toBe(409);
    expect((await event()).runs.filter((r: any) => r.setId === final.id)).toHaveLength(2);
  });
});
