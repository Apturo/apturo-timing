import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { LedgerClient } from '@apturo-timing/ledger-client';
import { foldLog } from '@apturo-timing/race-sheet';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, PUBLIC } from './browser.js';
import { impulse, startTestLedger, type TestLedger } from './helpers.js';

let t: TestLedger;
const ada = new Browser();
const bea = new Browser();

async function mcp(key?: string, query = ''): Promise<Client> {
  const c = new Client({ name: 'test', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${t.url}/mcp${query}`), {
    requestInit: { headers: key ? { authorization: `Bearer ${key}` } : {} },
  }));
  return c;
}

/** Call a tool: its answer (JSON), or the refusal text. */
async function call(c: Client, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: any }> {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as { text: string }[])[0]!.text;
  return r.isError ? { ok: false, data: text } : { ok: true, data: JSON.parse(text) };
}

async function newKey(b: Browser, name: string, readOnly = false): Promise<string> {
  const r = await b.call('POST', '/v1/console/keys', { name, readOnly });
  expect(r.status).toBe(201);
  return r.json.secret as string;
}

describe('network mode', () => {
  beforeAll(async () => {
    t = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: PUBLIC, SITE_NAME: 'Test club', SIGNUP: 'open' });
    Browser.base = t.url;
    const setup = new URL((await t.app.get(AuthService).createSetupLink()).url).hash.split('/').pop()!;
    await ada.register(new SoftAuthenticator(PUBLIC), { token: setup, displayName: 'Ada', email: 'ada@example.org' });
    await bea.call('POST', '/v1/auth/signup', { displayName: 'Bea', email: 'bea@example.org' });
    const token = t.mail.sent.map((m) => /#\/signup\/([A-Za-z0-9_-]+)/.exec(m.text)?.[1]).filter(Boolean).pop()!;
    await bea.register(new SoftAuthenticator(PUBLIC), { token, displayName: 'Bea' });
  });
  afterAll(async () => t?.close());

  it('needs a key, made on your Account page and shown once', async () => {
    await expect(mcp()).rejects.toThrow();
    await expect(mcp('apt_000000000000_' + 'x'.repeat(32))).rejects.toThrow();

    const key = await newKey(ada, 'Claude on my laptop');
    expect(key).toMatch(/^apt_[0-9a-f]{12}_[A-Za-z0-9_-]{32}$/);
    const list = (await ada.call('GET', '/v1/console/keys')).json;
    expect(list).toEqual([expect.objectContaining({ name: 'Claude on my laptop', prefix: key.slice(0, 16), readOnly: false, lastUsedAt: null })]);
    expect(JSON.stringify(list)).not.toContain(key);
    expect((await bea.call('GET', '/v1/console/keys')).json).toEqual([]);
    // A key can't manage keys or use the console API.
    const viaKey = await fetch(`${t.url}/v1/console/keys`, { headers: { authorization: `Bearer ${key}` } });
    expect(viaKey.status).toBe(401);

    const c = await mcp(key);
    const tools = (await c.listTools()).tools.map((x) => x.name);
    expect(tools).toEqual(expect.arrayContaining(['list_events', 'get_event', 'get_start_list', 'get_results', 'list_sites', 'create_event', 'create_set', 'add_to_start_list', 'update_rows', 'rename_set', 'invite_people']));
    expect((await ada.call('GET', '/v1/console/keys')).json[0].lastUsedAt).not.toBeNull();
  });

  it('makes an event and its start lists as the key\'s person, and reads back results', async () => {
    const c = await mcp(await newKey(ada, 'Claude'));
    const ev = await call(c, 'create_event', { name: 'Club race', date: '2026-12-20', timeZone: 'Pacific/Auckland' });
    expect(ev.ok).toBe(true);
    const id = ev.data.eventId as string;
    expect(ev.data.url).toBe(`${PUBLIC}/#/events/${id}`);

    const set = await call(c, 'create_set', {
      eventId: id, name: 'Heats',
      competitors: [{ bib: '11', name: 'Jane Smith', start: '10:00' }, { bib: '12', name: 'Kim Lee', start: '10:01:00' }, { bib: '11', name: 'Jane Smith', start: '14:00' }],
    });
    expect(set.ok).toBe(true);
    expect((await call(c, 'create_set', { eventId: id, name: 'heats', competitors: [] })).data).toMatch(/already has a set called/);
    expect((await call(c, 'create_set', { eventId: id, name: 'Bad', competitors: [{ bib: '1', start: 'soon' }] })).data).toMatch(/times of day/);

    const sl = await call(c, 'get_start_list', { eventId: id, set: 'Heats' });
    expect(sl.data.rows.map((r: any) => [r.bib, r.name, r.run, r.start])).toEqual([
      ['11', 'Jane Smith', 'run 1', '10:00:00'], ['12', 'Kim Lee', null, '10:01:00'], ['11', 'Jane Smith', 'run 2', '14:00:00'],
    ]);

    // Recorded under Ada's name, so the console's history and Undo show who did it.
    const con = ada.console();
    const d = await con.get(id);
    expect(d.actions.map((a) => [a.actor, a.actorId])).toContainEqual(['Ada via Claude', expect.any(String)]);

    // Run the race in the console: one Timy, start and finish columns, Heats live.
    const up = (await ada.call('POST', '/v1/uploaders', { name: 'Shed Timy' })).json;
    const timy = new LedgerClient({ baseUrl: t.url, token: up.key.key });
    const heats = foldLog(d.actions).sets[0]!;
    await con.act(id, { type: 'uploaders', uploaderIds: [up.uploader.id] });
    await con.act(id, { type: 'columns', columns: [
      { id: 'start', name: 'Start', role: 'start', channels: [{ uploaderId: up.uploader.id, channel: 'C0' }] },
      { id: 'finish', name: 'Finish', role: 'finish', channels: [{ uploaderId: up.uploader.id, channel: 'C5' }] },
    ] });
    await con.act(id, { type: 'live', setId: heats.id });
    for (const [channel, deviceTime] of [['C0', '10:00:00.1234'], ['C5', '10:01:35.5554'], ['C0', '10:01:00.2000']]) {
      await timy.postImpulses({ impulses: [impulse({ channel, deviceTime })] });
      // A test from the uploader app mid-race: the event sees it, the results never do.
      if (channel === 'C5') await timy.postImpulses({ impulses: [impulse({ channel: 'TEST', deviceTime: '10:01:40.000', flags: ['test'] })] });
    }
    expect((await con.impulses(id)).map((i) => i.channel)).toEqual(['C0', 'C5', 'TEST', 'C0']);

    const res = await call(c, 'get_results', { eventId: id, set: heats.id });
    expect(res.data.columns).toEqual(['Start', 'Finish']);
    expect(res.data.runs[0]).toMatchObject({ bib: '11', name: 'Jane Smith', run: 'run 1', times: { Start: '10:00:00.1234', Finish: '10:01:35.5554' }, elapsedSeconds: '95.4320' });
    expect(res.data.runs[1]).toMatchObject({ bib: '12', times: { Start: '10:01:00.2000', Finish: null }, elapsedSeconds: null });

    // Rows with times keep everything but their name.
    expect((await call(c, 'update_rows', { eventId: id, set: 'Heats', changes: [{ row: '12', remove: true }] })).data).toMatch(/only its name/);
    const rows = sl.data.rows;
    const upd = await call(c, 'update_rows', { eventId: id, set: 'Heats', changes: [{ row: rows[1].rowId, name: 'Kim Lee-Park' }, { row: rows[2].rowId, start: '14:30', position: 1 }] });
    expect(upd.data).toMatchObject({ changed: 2, removed: 0 });
    const after = await call(c, 'get_start_list', { eventId: id, set: 'Heats' });
    expect(after.data.rows.map((r: any) => [r.bib, r.name, r.start])).toEqual([['11', 'Jane Smith', '14:30:00'], ['11', 'Jane Smith', '10:00:00'], ['12', 'Kim Lee-Park', '10:01:00']]);

    // Replace keeps rows with times and swaps the rest.
    const add = await call(c, 'add_to_start_list', { eventId: id, set: 'Heats', mode: 'replace', competitors: [{ bib: '13', name: 'Ana Souza' }] });
    expect(add.data).toMatchObject({ added: 1, removed: 1 });

    // Ada adds Bea (who has an account) as an official.
    expect((await call(c, 'invite_people', { eventId: id, people: [{ email: 'bea@example.org' }] })).data).toEqual([expect.objectContaining({ result: expect.stringMatching(/added|invited/) })]);

    // Archived (Ada is an operator): results come from the archive, the same times, and nothing can change.
    expect((await ada.call('POST', `/v1/console/events/${id}/archive`)).status).toBe(200);
    const arch = await call(c, 'get_results', { eventId: id, set: 'Heats' });
    expect(arch.data.columns).toEqual(['Start', 'Finish']);
    expect(arch.data.runs.find((r: any) => r.bib === '11' && r.times.Finish)).toMatchObject({ name: 'Jane Smith', times: { Start: '10:00:00.1234', Finish: '10:01:35.5554' }, elapsedSeconds: '95.4320' });
    expect((await call(c, 'get_event', { eventId: id })).data).toMatchObject({ state: 'finished', archived: expect.stringMatching(/only each run's start, finish and elapsed/) });
    expect((await call(c, 'list_events')).data.find((e: any) => e.id === id)).toMatchObject({ archived: true });
    expect((await call(c, 'create_set', { eventId: id, name: 'Finals', competitors: [{ bib: '1' }] })).ok).toBe(false);
  });

  it("can't see or change events you're not on", async () => {
    const a = await mcp(await newKey(ada, 'A'));
    const id = (await call(a, 'create_event', { name: 'Ada only' })).data.eventId;
    const b = await mcp(await newKey(bea, 'B'));
    expect((await call(b, 'list_events')).data.map((e: any) => e.id)).not.toContain(id);
    expect((await call(b, 'get_event', { eventId: id })).ok).toBe(false);
    expect((await call(b, 'create_set', { eventId: id, name: 'Heats', competitors: [{ bib: '1' }] })).ok).toBe(false);
  });

  it('gives read-only keys only the reading tools, and stops revoked keys', async () => {
    const key = await newKey(ada, 'Reader', true);
    const c = await mcp(key);
    const tools = (await c.listTools()).tools.map((x) => x.name).sort();
    expect(tools).toEqual(['get_event', 'get_results', 'get_start_list', 'list_events', 'list_sites']);
    const k = (await ada.call('GET', '/v1/console/keys')).json.find((x: any) => x.name === 'Reader');
    expect((await ada.call('DELETE', `/v1/console/keys/${k.id}`)).status).toBe(204);
    await expect(call(c, 'list_events')).rejects.toThrow();
  });

  it('refuses calls from web pages', async () => {
    const key = await newKey(ada, 'Page');
    const r = await fetch(`${t.url}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, origin: 'https://evil.example', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(r.status).toBe(403);
    expect((await fetch(`${t.url}/mcp`)).status).toBe(405);
  });
});

describe('local mode', () => {
  let l: TestLedger;
  beforeAll(async () => { l = await startTestLedger(); });
  afterAll(async () => l?.close());

  it('needs no key, records the name in the URL, and has no invitations', async () => {
    t = l;
    const c = await mcp(undefined, '?name=Sam');
    const tools = (await c.listTools()).tools.map((x) => x.name);
    expect(tools).toContain('create_set');
    expect(tools).not.toContain('invite_people');
    const id = (await call(c, 'create_event', { name: 'At the course' })).data.eventId;
    await call(c, 'create_set', { eventId: id, name: 'Heats', competitors: [{ bib: '5', name: 'Kai' }] });
    const d: any = await fetch(`${l.url}/v1/console/events/${id}`).then((r) => r.json());
    expect(d.actions.map((a: any) => a.actor)).toContain('Sam via MCP');
  });
});
