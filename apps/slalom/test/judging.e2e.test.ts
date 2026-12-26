import { randomUUID } from 'node:crypto';
import { SlalomClient } from '@apturo-timing/slalom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, type Network, SLALOM, startNetwork } from './network.js';

let net: Network, ann: Browser, sam: Browser, stranger: Browser;
beforeAll(async () => {
  net = await startNetwork();
  ann = await net.person('Ann', 'ann@example.org');
  sam = await net.person('Sam', 'sam@example.org');
  stranger = new Browser(net);
}, 60_000);
afterAll(() => net?.close());

const judge = (pass: string) => new SlalomClient({ baseUrl: net.slalom.url, judgePass: pass });
async function race(crowd = false) {
  const d = (await ann.api('POST', '/v1/events', { name: 'Club race' })).json;
  const id = d.event.id as string;
  const set = (await ann.api('POST', `/v1/events/${id}/sets`, { name: 'Run 1', course: { gates: 6, sections: [{ first: 1, last: 3 }, { first: 4, last: 6 }] } })).json.set;
  await ann.api('POST', `/v1/sets/${set.id}/runs`, { text: 'Bib\tName\tClass\n11\tAroha Ngata\tK1W\n12\tChloe Tait\tK1W' });
  if (crowd) expect((await ann.api('PATCH', `/v1/events/${id}`, { field: 'crowdJudging', value: true, version: 1 })).status).toBe(200);
  const token = (await ann.api('POST', `/v1/events/${id}/judging/link`)).json.link.token as string;
  const now = async () => (await ann.api('GET', `/v1/events/${id}`)).json;
  return { id, token, now, runs: (await now()).runs as { id: string; bib: string }[] };
}
const join = async (b: Browser, token: string, name?: string) => b.api('POST', '/v1/judging/join', { token, ...(name ? { name } : {}) });
const gate = (d: any, runId: string, n: number) => d.gates.find((g: any) => g.runId === runId && g.gate === n)?.value;

describe('judges\' phones', () => {
  it('lets a signed-in judge enter penalties, and open nothing else', async () => {
    const { id, token, now, runs } = await race();
    // Without an account: this race asks for one.
    expect((await stranger.api('GET', `/v1/judging/links/${token}`)).json).toMatchObject({ eventName: 'Club race', signIn: true, you: null });
    expect((await join(stranger, token, 'Kim')).status).toBe(401);
    const j = (await join(sam, token)).json;
    expect(j).toMatchObject({ eventId: id, name: 'Sam' });

    const c = judge(j.pass), r = (await c.judgeRace())!;
    expect(r).toMatchObject({ eventName: 'Club race', crowd: false, gates: 6, sections: [{ number: 1, first: 1, last: 3 }, { number: 2, first: 4, last: 6 }], marks: [] });
    expect(r.boats.map((b) => [b.bib, b.name, b.cls, b.state])).toEqual([['11', 'Aroha Ngata', 'K1W', 'wait'], ['12', 'Chloe Tait', 'K1W', 'wait']]);
    expect(JSON.stringify(r)).not.toMatch(/elapsed|total|rank|times/);
    expect(await c.judgeRace(r.rev)).toBeNull();

    await c.judgeMarks({ marks: [{ runId: runs[0]!.id, gate: 2, value: 50, agoMs: 0 }] });
    expect(gate(await now(), runs[0]!.id, 2)).toBe(50);
    expect((await c.judgeRace(r.rev))!.marks).toEqual([{ runId: runs[0]!.id, gate: 2, value: 50, mine: true }]);

    // Sam is still nobody on the race itself, signed in and with the pass.
    const own = { 'x-judge-pass': j.pass as string, origin: SLALOM, 'content-type': 'application/json' };
    for (const [method, path, body] of [
      ['GET', `/v1/events/${id}`], ['GET', `/v1/events/${id}/people`], ['GET', `/v1/events/${id}/judging`], ['GET', `/v1/events/${id}/entries`], ['GET', `/v1/events/${id}/changes`],
      ['POST', '/v1/marks', { runId: runs[0]!.id, gate: 1, value: 2, version: 0 }], ['POST', `/v1/events/${id}/judging/link`], ['PATCH', `/v1/runs/${runs[0]!.id}`, { field: 'status', value: 'DNS', version: 1 }],
    ] as const) {
      const res = await sam.fetch(`${net.slalom.url}${path}`, { method, headers: own, ...(body ? { body: JSON.stringify(body) } : {}) });
      expect([path, res.status]).toEqual([path, 404]);
      await res.body?.cancel();
    }
    expect((await sam.api('GET', '/v1/events')).json).toEqual([]);
  });

  it('judges only its own race', async () => {
    const a = await race(), b = await race();
    const c = judge((await join(sam, a.token)).json.pass);
    expect((await c.judgeMarks({ marks: [{ runId: b.runs[0]!.id, gate: 1, value: 50, agoMs: 0 }, { runId: a.runs[0]!.id, gate: 9, value: 2, agoMs: 0 }, { runId: a.runs[0]!.id, gate: 1, value: 2, agoMs: 0 }] })).refused.map((x) => x.gate)).toEqual([1, 9]);
    expect(gate(await b.now(), b.runs[0]!.id, 1)).toBeUndefined();
    expect(gate(await a.now(), a.runs[0]!.id, 1)).toBe(2);
  });

  it('does not let a penalty that arrives late undo a newer one', async () => {
    const { now, runs, token } = await race();
    const c = judge((await join(sam, token)).json.pass), runId = runs[0]!.id;
    await ann.api('POST', '/v1/marks', { runId, gate: 1, value: 2, version: 0 });
    await c.judgeMarks({ marks: [{ runId, gate: 1, value: 50, agoMs: 60_000 }] });
    expect(gate(await now(), runId, 1)).toBe(2);
    expect((await c.judgeRace())!.marks).toEqual([{ runId, gate: 1, value: 2, mine: false }]);
    // A newer one does, and an older one of the judge's own (sent twice, or from another phone) doesn't.
    await c.judgeMarks({ marks: [{ runId, gate: 1, value: 0, agoMs: 0 }] });
    await c.judgeMarks({ marks: [{ runId, gate: 1, value: 50, agoMs: 30_000 }] });
    expect(gate(await now(), runId, 1)).toBe(0);
    // Wrong boat: cleared again.
    await c.judgeMarks({ marks: [{ runId, gate: 1, value: null, agoMs: 0 }] });
    expect(gate(await now(), runId, 1)).toBeUndefined();
  });

  it('crowd judging needs only a name; each judges alone and the majority counts', async () => {
    const { id, token, now, runs } = await race(true);
    expect((await stranger.api('GET', `/v1/judging/links/${token}`)).json.signIn).toBe(false);
    expect((await join(stranger, token)).status).toBe(403);
    // Two people called Kim are two judges.
    const cs = await Promise.all(['Kim', 'Kim', 'Lee'].map(async (n) => judge((await join(new Browser(net), token, n)).json.pass)));
    const runId = runs[0]!.id;
    for (const [i, value] of ([50, 50, 2] as const).entries()) await cs[i]!.judgeMarks({ marks: [{ runId, gate: 3, value, agoMs: 0 }] });
    expect(gate(await now(), runId, 3)).toBe(50);
    expect((await cs[2]!.judgeRace())!.marks).toEqual([{ runId, gate: 3, value: 2, mine: true }]);
    await cs[0]!.judgeMarks({ marks: [{ runId, gate: 3, value: 2, agoMs: 0 }] });
    expect(gate(await now(), runId, 3)).toBe(2);
    expect((await ann.api('GET', `/v1/events/${id}/judging`)).json.judges.map((j: any) => j.name).sort()).toEqual(['Kim', 'Kim', 'Lee']);
    // Names hidden from the public are hidden from the crowd.
    await net.slalom.sql('UPDATE slalom.events SET hide_names = true WHERE id = $1', [id]);
    await cs[0]!.judgeMarks({ marks: [{ runId, gate: 1, value: 0, agoMs: 0 }] });
    expect((await cs[0]!.judgeRace())!.boats.map((b) => b.name)).toEqual([null, null]);
    // Crowd judging turned off: a phone with no account has to sign in.
    await ann.api('PATCH', `/v1/events/${id}`, { field: 'crowdJudging', value: false, version: 2 });
    await expect(cs[0]!.judgeRace()).rejects.toMatchObject({ status: 401 });
  });

  it('an official rules on a gate, whatever the marks say, and can hand it back to the vote', async () => {
    const { token, id, now, runs } = await race(true);
    const runId = runs[0]!.id, cs = await Promise.all(['Kim', 'Lee', 'Mia'].map(async (n) => judge((await join(new Browser(net), token, n)).json.pass)));
    for (const [i, value] of ([50, 50, 0] as const).entries()) await cs[i]!.judgeMarks({ marks: [{ runId, gate: 2, value, agoMs: 0 }] });
    const g = async () => (await now()).gates.find((x: any) => x.runId === runId && x.gate === 2);
    expect(await g()).toMatchObject({ value: 50, split: true, ruled: false });
    const rule = (value: number | null, version: number) => ann.api('POST', '/v1/rulings', { runId, gate: 2, value, version });
    expect((await rule(0, 0)).status).toBe(200);
    // It isn't a vote, more marks don't change it, and the judges aren't told.
    await cs[2]!.judgeMarks({ marks: [{ runId, gate: 2, value: 50, agoMs: 0 }] });
    expect(await g()).toMatchObject({ value: 0, ruled: true, votes: { 0: 0, 2: 0, 50: 3 } });
    expect((await cs[0]!.judgeRace())!.marks).toEqual([{ runId, gate: 2, value: 50, mine: true }]);
    expect((await now()).marks.filter((m: any) => m.runId === runId).map((m: any) => m.name).sort()).toEqual(['Ann', 'Kim', 'Lee', 'Mia']);
    // Another official who hadn't seen it is told, not overwritten.
    expect((await rule(2, 0)).status).toBe(409);
    expect((await rule(null, 1)).status).toBe(200);
    expect(await g()).toMatchObject({ value: 50, ruled: false });
    // Not for judges, and not without crowd judging (the last entry counts there).
    expect((await sam.api('POST', '/v1/rulings', { runId, gate: 2, value: 2, version: 2 })).status).toBe(404);
    await ann.api('PATCH', `/v1/events/${id}`, { field: 'crowdJudging', value: false, version: 2 });
    expect((await rule(2, 2)).status).toBe(409);
  });

  it('tells the officials which gates each phone is on, and whether it is still there', async () => {
    const { token, id } = await race();
    const c = judge((await join(sam, token)).json.pass), second = judge((await join(sam, token)).json.pass);
    const judges = async () => (await ann.api('GET', `/v1/events/${id}/judging`)).json.judges;
    expect(await judges()).toEqual([{ name: 'Sam', gates: [], here: true }]);
    const r = (await c.judgeRace(undefined, [6, 4, 5]))!;
    await second.judgeRace(r.rev, [1]);
    expect(await judges()).toEqual([{ name: 'Sam', gates: [1, 4, 5, 6], here: true }]);
    await net.slalom.sql("UPDATE slalom.judge_passes SET seen_at = now() - interval '2 minutes' WHERE gates = '{1}'");
    expect(await judges()).toEqual([{ name: 'Sam', gates: [4, 5, 6], here: true }]);
    await net.slalom.sql("UPDATE slalom.judge_passes SET seen_at = now() - interval '1 minute' WHERE gates = '{4,5,6}'");
    expect(await judges()).toEqual([{ name: 'Sam', gates: [4, 5, 6], here: false }]);
  });

  it('stops every phone when the lead stops judging or makes a new code; the penalties stay', async () => {
    const { id, token, now, runs } = await race(true);
    const c = judge((await join(stranger, token, 'Kim')).json.pass);
    await c.judgeMarks({ marks: [{ runId: runs[1]!.id, gate: 4, value: 2, agoMs: 0 }] });
    const next = (await ann.api('POST', `/v1/events/${id}/judging/link`)).json.link.token;
    await expect(c.judgeRace()).rejects.toMatchObject({ status: 401 });
    expect((await join(stranger, token, 'Kim')).status).toBe(404);
    expect((await join(stranger, next, 'Kim')).status).toBe(200);
    expect((await ann.api('DELETE', `/v1/events/${id}/judging/link`)).status).toBe(204);
    expect((await join(stranger, next, 'Kim')).status).toBe(404);
    expect(gate(await now(), runs[1]!.id, 4)).toBe(2);
    await expect(judge(`jp_${randomUUID()}`).judgeRace()).rejects.toMatchObject({ status: 401 });
  });

  it('asks the ledger for nothing extra when a judge signs in', async () => {
    const r = await stranger.fetch(`${net.slalom.url}/auth/sign-in?next=${encodeURIComponent('/#/judge/jl_abc')}`);
    expect(r.headers.get('location')).toMatch(/scope=openid\+profile\+email&/);
  });
});
