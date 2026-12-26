import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestSlalom } from '../src/testing.js';
import { startNetwork } from './network.js';

let net: Awaited<ReturnType<typeof startNetwork>>;
let lead: Awaited<ReturnType<typeof net.person>>, sam: typeof lead;
beforeAll(async () => {
  net = await startNetwork();
  lead = await net.person('Lena Lead', 'lena@example.org');
  sam = await net.person('Sam Stranger', 'sam@example.org');
}, 60_000);
afterAll(async () => net?.close());

const ok = (r: { status: number; json: any }, status = 200) => { expect(r.status, JSON.stringify(r.json)).toBe(status); return r.json; };
async function connect(key?: string, base = net.slalom.url, query = ''): Promise<Client> {
  const c = new Client({ name: 'test', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp${query}`), { requestInit: { headers: key ? { authorization: `Bearer ${key}` } : {} } }));
  return c;
}
async function call(c: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = await c.callTool({ name, arguments: args }), text = (r.content as { text: string }[])[0]!.text;
  return r.isError ? { refused: text } : JSON.parse(text);
}
const newKey = async (b: typeof lead, name: string, readOnly = false) => ok(await b.api('POST', '/v1/me/assistant-keys', { name, readOnly }), 201);
const post = (key: string, headers: Record<string, string> = {}) => fetch(`${net.slalom.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}`, ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });

describe('keys for AI assistants', () => {
  it('are shown once, kept only as a hash, open /mcp and nothing else, and stop when removed', async () => {
    const { key, secret } = await newKey(lead, 'Claude on my laptop');
    expect(secret).toMatch(/^aps_[0-9a-f]{12}_[A-Za-z0-9_-]{32}$/);
    const list = ok(await lead.api('GET', '/v1/me/assistant-keys'));
    expect(list).toEqual([expect.objectContaining({ name: 'Claude on my laptop', readOnly: false, lastUsedAt: null })]);
    expect(JSON.stringify((await net.slalom.sql('select * from slalom.assistant_keys')).rows)).not.toContain(secret);
    expect(ok(await sam.api('GET', '/v1/me/assistant-keys'))).toEqual([]);
    expect((await fetch(`${net.slalom.url}/v1/events`, { headers: { authorization: `Bearer ${secret}` } })).status).toBe(401);
    expect((await fetch(`${net.slalom.url}/mcp`)).status).toBe(405);
    expect((await post(secret)).status).toBe(200);
    expect((await post(secret, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(`${secret.slice(0, -1)}${secret.endsWith('x') ? 'y' : 'x'}`)).status).toBe(401);
    await expect(connect()).rejects.toThrow();
    // Not signed in for a long time: it rests until they are.
    await net.slalom.sql("update slalom.people set last_sign_in_at = now() - interval '91 days' where name = 'Lena Lead'");
    expect([(await post(secret)).status, await (await post(secret)).text()]).toEqual([401, expect.stringMatching(/resting/)]);
    await net.slalom.sql('update slalom.people set last_sign_in_at = now()');
    expect((await sam.api('DELETE', `/v1/me/assistant-keys/${key.id}`)).status).toBe(404);
    ok(await lead.api('DELETE', `/v1/me/assistant-keys/${key.id}`), 204);
    expect((await post(secret)).status).toBe(401);
    for (let i = 0; i < 10; i++) await newKey(sam, `Key ${i}`);
    expect((await sam.api('POST', '/v1/me/assistant-keys', { name: 'One more' })).status).toBe(409);
    expect((await net.slalom.sql('select id from slalom.assistant_keys where revoked_at is null')).rowCount).toBe(10);
    await net.slalom.sql('delete from slalom.assistant_keys');
  });

  it('a read-only key gets only the tools that look', async () => {
    const c = await connect((await newKey(lead, 'Looker', true)).secret);
    const tools = (await c.listTools()).tools;
    expect(tools.map((t) => t.name)).toEqual(['list_races', 'get_race', 'get_start_list', 'get_results', 'preview_who_goes_through']);
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
    expect((await c.callTool({ name: 'create_race', arguments: { name: 'X' } }).catch(() => ({ isError: true }))).isError).toBe(true);
  });
});

describe('an assistant sets up a race', () => {
  it('makes a race, its start list and its final, as its person and only on their races', async () => {
    const c = await connect((await newKey(lead, 'Claude')).secret);
    const race = await call(c, 'create_race', { name: 'Champs', date: '2027-04-11', kind: 'heats-final', classes: ['K1W', 'K1M'] });
    expect([race.runs, race.classes]).toEqual([['Heats', 'Final'], ['K1W', 'K1M']]);
    const id = race.raceId as string;
    expect(ok(await lead.api('GET', `/v1/events/${id}`)).event).toMatchObject({ myRole: 'lead', published: false, createdBy: 'Lena Lead via Claude' });
    expect((await call(c, 'list_races', { search: 'champ' })).races).toEqual([expect.objectContaining({ raceId: id, kind: 'Heats and final' })]);

    const boats = [['1', 'Ann'], ['2', 'Bea'], ['3', 'Cat'], ['4', 'Dot'], ['5', 'Eve']].map(([bib, name], i) => ({ bib, name, club: 'Hutt', class: 'K1W', start: `10:0${i}` }));
    expect(await call(c, 'add_to_start_list', { raceId: id, run: 'heats', boats })).toMatchObject({ run: 'Heats', added: 5, skipped: 0 });
    expect((await call(c, 'add_to_start_list', { raceId: id, run: 'Quarter-final', boats })).refused).toMatch(/It has: Heats, Final/);

    // Nothing changes if any part of it can't.
    expect((await call(c, 'change_start_list', { raceId: id, run: 'Heats', changes: [{ boat: '1', name: 'Anna' }, { boat: '99', bib: '7' }] })).refused).toMatch(/Bib 99 isn't in Heats/);
    expect(await call(c, 'change_start_list', { raceId: id, run: 'Heats', changes: [{ boat: '1', name: 'Anna', start: '10:09' }, { boat: '4', position: 1 }, { boat: '5', remove: true }] })).toMatchObject({ changed: 2, removed: 1 });
    const list = (await call(c, 'get_start_list', { raceId: id, run: 'Heats' })).boats;
    expect(list.map((b: any) => [b.bib, b.name, b.start])).toEqual([['4', 'Dot', '10:03:00'], ['1', 'Anna', '10:09:00'], ['2', 'Bea', '10:01:00'], ['3', 'Cat', '10:02:00']]);

    // The race is run in the app.
    const point = async (name: string, role: string) => ok(await lead.api('POST', `/v1/events/${id}/points`, { name, role }), 201).id;
    const start = await point('Start', 'start'), finish = await point('Finish', 'finish');
    const boat = (bib: string) => list.find((b: any) => b.bib === bib).boatId;
    const key = async (bib: string, pointId: string, time: string) => ok(await lead.api('POST', '/v1/times/key-in', { runId: boat(bib), pointId, version: 0, time }));
    for (const [bib, secs] of [['1', '30'], ['2', '31'], ['3', '31']] as const) { await key(bib, start, `10:0${bib}:00`); await key(bib, finish, `10:0${bib}:${secs}`); }
    expect((await call(c, 'change_start_list', { raceId: id, run: 'Heats', changes: [{ boat: '1', remove: true }] })).refused).toMatch(/has started/);
    expect(await call(c, 'change_start_list', { raceId: id, run: 'Heats', changes: [{ boat: '1', name: 'Ann' }] })).toMatchObject({ changed: 1 });
    const res = (await call(c, 'get_results', { raceId: id, run: 'Heats', class: 'k1w' })).classes[0];
    expect([res.complete, res.runsToCome]).toEqual([false, 1]);
    expect(res.paddlers.map((p: any) => [p.rank, p.name, p.result])).toEqual([[1, 'Ann', '30'], [2, 'Bea', '31'], [2, 'Cat', '31'], [null, 'Dot', null]]);

    const ask = { raceId: id, run: 'Final', classes: [{ class: 'K1W', count: 2 }], firstStart: '14:00', minutesBetweenBoats: 2 };
    const p = await call(c, 'preview_who_goes_through', ask);
    expect(p.startList.map((x: any) => [x.start, x.bib, x.rank])).toEqual([['14:00:00', '3', 2], ['14:02:00', '2', 2], ['14:04:00', '1', 1]]);
    expect(p.warnings).toEqual([expect.stringMatching(/1 still to finish/), expect.stringMatching(/3 go through, not 2/)]);
    expect((await call(c, 'get_race', { raceId: id })).runs[1]).toMatchObject({ name: 'Final', boats: 0, filledFromResults: true });

    // A different choice, or results that changed since: nobody goes in.
    expect((await call(c, 'fill_run_from_results', { ...ask, firstStart: '15:00', checkCode: p.checkCode })).refused).toMatch(/Preview again/);
    await key('4', start, '10:05:00'); await key('4', finish, '10:05:20');
    expect((await call(c, 'fill_run_from_results', { ...ask, checkCode: p.checkCode })).refused).toMatch(/Preview again/);
    const q = await call(c, 'preview_who_goes_through', { ...ask, classes: [{ class: 'K1W', count: 2, leaveOut: ['4'] }] });
    expect(await call(c, 'fill_run_from_results', { ...ask, classes: [{ class: 'K1W', count: 2, leaveOut: ['4'] }], checkCode: q.checkCode, rule: 'Top 2, from the invitation' })).toMatchObject({ filled: 'Final', boats: 3 });
    expect((await call(c, 'preview_who_goes_through', ask)).refused).toMatch(/boats in it already/);
    const h = (await net.slalom.sql("select actor, new from slalom.cell_history where cell like '%promotion%'")).rows;
    expect(h).toEqual([{ actor: 'Lena Lead via Claude', new: expect.objectContaining({ rule: 'Top 2, from the invitation', boats: 3 }) }]);

    const other = await connect((await newKey(sam, 'Claude')).secret);
    expect((await call(other, 'list_races')).races).toEqual([]);
    for (const [t, a] of [['get_race', {}], ['get_results', {}], ['add_to_start_list', { run: 'Heats', boats }], ['fill_run_from_results', { ...ask, checkCode: 'x' }]] as const) {
      expect((await call(other, t, { raceId: id, ...a })).refused).toMatch(/no such race/);
    }
    expect((await call(other, 'create_race', { name: 'Copy', copyFrom: id })).refused).toMatch(/no such race/);
    // An operator's key reaches only the races they're on too.
    await net.slalom.sql("update slalom.people set operator = true where name = 'Sam Stranger'");
    expect((await call(other, 'get_race', { raceId: id })).refused).toMatch(/no such race/);
  });
});

it('on a laptop needs no key, and changes carry the name in its address', async () => {
  const s = await startTestSlalom({ LEDGER_URL: 'http://127.0.0.1:9' });
  try {
    const c = await connect(undefined, s.url, '?name=Kim');
    const r = await call(c, 'create_race', { name: 'Club night', kind: 'best' });
    expect(r.runs).toEqual(['Run 1', 'Run 2']);
    expect((await call(c, 'preview_who_goes_through', { raceId: r.raceId, run: 'Run 2', classes: [{ class: 'K1M', count: 1 }] })).refused).toMatch(/add_to_start_list/);
    expect((await s.sql('select created_by from slalom.events')).rows).toEqual([{ created_by: 'Kim via an assistant' }]);
  } finally { await s.close(); }
});
