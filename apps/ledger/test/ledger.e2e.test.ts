import { randomUUID } from 'node:crypto';
import { LedgerClient, LedgerError, type Impulse } from '@apturo-timing/ledger-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { impulse, startTestLedger, type TestLedger } from './helpers.js';

let t: TestLedger;
let key: string;
let uploaderId: string;
let uploader: LedgerClient;

beforeAll(async () => {
  t = await startTestLedger();
  const created = await t.admin().createUploader({ name: 'Shed Timy', description: 'Timing shed, primary' });
  key = created.key.key;
  uploaderId = created.uploader.id;
  uploader = new LedgerClient({ baseUrl: t.url, token: key });
});
afterAll(async () => t?.close());

describe('health', () => {
  it('reports ok', async () => {
    const res = await fetch(`${t.url}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe('uploaders', () => {
  it('returns the key once and lists only its prefix', async () => {
    expect(key).toMatch(/^ldg_[0-9a-f]{12}_[A-Za-z0-9_-]{32}$/);
    const list = await t.admin().listUploaders();
    const s = list.find((x) => x.id === uploaderId)!;
    expect(s).toMatchObject({ name: 'Shed Timy', kind: 'timer', description: 'Timing shed, primary' });
    expect(s.keys).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(key);
    expect(key).toContain(s.keys[0]!.prefix);
  });

  it('stores only a hash of the key', async () => {
    const { rows } = await t.sql('select prefix, hash from ledger.uploader_keys');
    // The secret is base64url, so it can contain _ itself: take everything after the prefix.
    const secret = key.split('_').slice(2).join('_');
    expect(secret).toHaveLength(32);
    expect(JSON.stringify(rows)).not.toContain(secret);
  });

  it('rejects an invalid uploader', async () => {
    const res = await fetch(`${t.url}/v1/uploaders`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '' }),
    });
    expect(res.status).toBe(400);
  });
});

describe('posting impulses', () => {
  it('stores a batch in order with exact times', async () => {
    const a = impulse({ deviceTime: '17:05:07.6410', deviceNumber: 41, raw: ' 0041 C0  17:05:07.6410 00', flags: [] });
    const b = impulse({ channel: 'C1', deviceTime: '17:05:07.6438', deviceNumber: 42 });
    const res = await uploader.postImpulses({ impulses: [a, b] });
    expect(res.results.map((r) => r.status)).toEqual(['created', 'created']);
    expect(BigInt(res.results[1]!.seq!)).toBe(BigInt(res.results[0]!.seq!) + 1n);

    const { impulses } = await t.admin().listImpulses({ uploaderId });
    const got = impulses.find((i) => i.id === a.id)!;
    expect(got).toMatchObject({
      uploaderId, channel: 'C0', deviceTime: '17:05:07.6410', timeMicros: '61507641000', decimals: 4,
      deviceNumber: 41, raw: ' 0041 C0  17:05:07.6410 00', flags: [],
    });
  });

  it('treats a retry as a duplicate and returns the same seq', async () => {
    const a = impulse({ deviceTime: '17:06:00.1' });
    const first = await uploader.postImpulses({ impulses: [a] });
    const again = await uploader.postImpulses({ impulses: [a] });
    expect(again.results[0]).toEqual({ id: a.id, seq: first.results[0]!.seq, status: 'duplicate' });
    const { rows } = await t.sql('select count(*)::int as n from ledger.impulses where id = $1', [a.id]);
    expect(rows[0].n).toBe(1);
  });

  it('reports a conflict when an id is reused for a different impulse, and stores the rest', async () => {
    const a = impulse();
    await uploader.postImpulses({ impulses: [a] });
    const fresh = impulse({ channel: 'C5' });
    const res = await uploader.postImpulses({ impulses: [{ ...a, channel: 'C3' }, fresh] });
    expect(res.results).toEqual([
      { id: a.id, seq: null, status: 'conflict' },
      { id: fresh.id, seq: expect.any(String), status: 'created' },
    ]);
  });

  it("won't take keyed-in times from an uploader (only the race sheet makes those)", async () => {
    const k = impulse({ channel: 'hand', deviceTime: '17:10:12.34', flags: ['keyed'], meta: { enteredBy: 'race office' } });
    await expect(uploader.postImpulses({ impulses: [k] })).rejects.toMatchObject({ status: 400 });
    const m = impulse({ meta: { raceSheet: { eventId: 'x' } } });
    await expect(uploader.postImpulses({ impulses: [m] })).rejects.toMatchObject({ status: 400 });
    const ok = impulse({ meta: { note: 'fine' } });
    expect((await uploader.postImpulses({ impulses: [ok] })).results[0]!.status).toBe('created');
  });

  it('rejects bad input with each problem listed', async () => {
    const res = await fetch(`${t.url}/v1/impulses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ impulses: [impulse({ deviceTime: '25:00:00' }), impulse({ id: 'nope' })] }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string }[] };
    expect(body.issues.map((i) => i.path)).toEqual(['impulses.0.deviceTime', 'impulses.1.id']);
  });

  it('needs a valid, unrevoked key', async () => {
    const post = (token?: string) =>
      new LedgerClient({ baseUrl: t.url, token }).postImpulses({ impulses: [impulse()] }).catch((e: LedgerError) => e.status);
    expect(await post()).toBe(401);
    expect(await post('ldg_000000000000_' + 'x'.repeat(32))).toBe(401);
    expect(await post(key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A'))).toBe(401);

    const second = await t.admin().createKey(uploaderId);
    expect((await new LedgerClient({ baseUrl: t.url, token: second.key }).postImpulses({ impulses: [impulse()] })).results[0]!.status).toBe('created');
    await t.admin().revokeKey(uploaderId, second.id);
    expect(await post(second.key)).toBe(401);
  });
});

describe('the impulse table is append-only', () => {
  it.each([
    ['update', `update ledger.impulses set channel = 'C9'`],
    ['delete', 'delete from ledger.impulses'],
    ['truncate', 'truncate ledger.impulses'],
  ])('refuses %s', async (_name, stmt) => {
    await expect(t.sql(stmt)).rejects.toThrow(/append-only/);
  });
});

describe('listing', () => {
  it('pages by sequence number', async () => {
    const all = (await t.admin().listImpulses({ limit: 1000 })).impulses;
    expect(all.length).toBeGreaterThan(3);
    const p1 = await t.admin().listImpulses({ limit: 2 });
    const p2 = await t.admin().listImpulses({ limit: 2, afterSeq: p1.nextAfterSeq! });
    expect([...p1.impulses, ...p2.impulses].map((i) => i.seq)).toEqual(all.slice(0, 4).map((i) => i.seq));
  });
});

describe('live stream', () => {
  it('sends the backlog after afterSeq, then new impulses as they arrive', async () => {
    const before = (await t.admin().listImpulses({ limit: 1000 })).impulses;
    const afterSeq = before.at(-2)!.seq;
    const seen: Impulse[] = [];
    const ctrl = new AbortController();
    const live = impulse({ channel: 'C5', deviceTime: '17:20:00.0001' });
    const done = t.admin().stream((imp) => {
      seen.push(imp);
      if (imp.id === live.id) ctrl.abort();
    }, { afterSeq, signal: ctrl.signal });

    await new Promise((r) => setTimeout(r, 200));
    await uploader.postImpulses({ impulses: [live] });
    await done;

    expect(seen.map((i) => i.seq)).toEqual([before.at(-1)!.seq, expect.any(String)]);
    expect(seen.at(-1)).toMatchObject({ id: live.id, deviceTime: '17:20:00.0001', timeMicros: '62400000100' });
  });

  it('can follow one uploader only', async () => {
    const other = await t.admin().createUploader({ name: 'Finish box' });
    const otherUploader = new LedgerClient({ baseUrl: t.url, token: other.key.key });
    const seen: Impulse[] = [];
    const ctrl = new AbortController();
    const mine = impulse();
    const done = t.admin().stream((imp) => { seen.push(imp); if (imp.id === mine.id) ctrl.abort(); }, {
      uploaderId: other.uploader.id, signal: ctrl.signal,
    });
    await new Promise((r) => setTimeout(r, 200));
    await uploader.postImpulses({ impulses: [impulse()] });
    await otherUploader.postImpulses({ impulses: [mine] });
    await done;
    expect(seen.map((i) => i.id)).toEqual([mine.id]);
  });
});

describe('network mode', () => {
  let tt: TestLedger;
  const token = 'test-admin-token-' + randomUUID();
  beforeAll(async () => { tt = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: 'http://localhost:3999', LEDGER_ADMIN_TOKEN: token }); });
  afterAll(async () => tt?.close());

  it('needs the admin token to manage uploaders and read impulses', async () => {
    const status = (p: Promise<unknown>) => p.then(() => 200, (e: LedgerError) => e.status);
    expect(await status(tt.admin().listUploaders())).toBe(401);
    expect(await status(tt.admin('wrong-token-wrong-token-wrong').listImpulses())).toBe(401);
    const s = await tt.admin(token).createUploader({ name: 'Start box' });
    expect(await status(tt.admin(token).listImpulses())).toBe(200);
    // Uploaders still use their uploader key, not the admin token.
    const up = new LedgerClient({ baseUrl: tt.url, token: s.key.key });
    expect((await up.postImpulses({ impulses: [impulse()] })).results[0]!.status).toBe('created');
    expect(await status(tt.admin(token).postImpulses({ impulses: [impulse()] }))).toBe(401);
  });

  it('says which mode it is in, without a token', async () => {
    expect(await (await fetch(`${tt.url}/v1/info`)).json()).toMatchObject({ mode: 'network', signup: 'invite' });
  });

  it('needs at least 3 database connections (two are held for live updates)', () => {
    expect(loadConfig({ DATABASE_URL: 'postgres://x' }).DATABASE_POOL_MAX).toBe(10);
    expect(loadConfig({ DATABASE_URL: 'postgres://x', DATABASE_POOL_MAX: '4' }).DATABASE_POOL_MAX).toBe(4);
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x', DATABASE_POOL_MAX: '2' })).toThrow();
  });

  it('listens on the LAN in local mode and only locally in network mode, unless HOST is set', () => {
    expect(loadConfig({ DATABASE_URL: 'postgres://x' })).toMatchObject({ LEDGER_MODE: 'local', HOST: '0.0.0.0' });
    expect(loadConfig({ DATABASE_URL: 'postgres://x', LEDGER_MODE: 'network', PUBLIC_URL: 'https://t.example.org' })).toMatchObject({ HOST: '127.0.0.1' });
    expect(loadConfig({ DATABASE_URL: 'postgres://x', HOST: '192.168.1.10' })).toMatchObject({ HOST: '192.168.1.10' });
  });

  it('refuses to start without a public https address, or with a short token', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x', LEDGER_MODE: 'network' })).toThrow(/PUBLIC_URL/);
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x', LEDGER_MODE: 'network', PUBLIC_URL: 'http://timing.example.org' })).toThrow(/https/);
    expect(loadConfig({ DATABASE_URL: 'postgres://x', LEDGER_MODE: 'network', PUBLIC_URL: 'https://timing.example.org' }).LEDGER_ADMIN_TOKEN).toBeUndefined();
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x', LEDGER_MODE: 'network', PUBLIC_URL: 'https://t.example.org', LEDGER_ADMIN_TOKEN: 'short' })).toThrow(/24/);
  });

  it('checks the email settings', () => {
    const base = { DATABASE_URL: 'postgres://x' };
    expect(loadConfig(base).MAIL_TRANSPORT).toBe('log');
    expect(() => loadConfig({ ...base, MAIL_TRANSPORT: 'ses', AWS_SES_REGION: 'us-west-2' })).toThrow(/MAIL_FROM/);
    expect(() => loadConfig({ ...base, MAIL_TRANSPORT: 'ses', MAIL_FROM: 'Club <t@example.org>' })).toThrow(/AWS_SES_REGION/);
    expect(() => loadConfig({ ...base, MAIL_TRANSPORT: 'ses', MAIL_FROM: 'Club <t@example.org>', AWS_SES_REGION: 'us-west-2', AWS_SES_ACCESS_KEY_ID: 'AKIA' })).toThrow(/both/);
    expect(loadConfig({ ...base, MAIL_TRANSPORT: 'ses', MAIL_FROM: 'Club <t@example.org>', AWS_SES_REGION: 'us-west-2' }).MAIL_TRANSPORT).toBe('ses');
    expect(() => loadConfig({ ...base, MAIL_TRANSPORT: 'smtp', MAIL_FROM: 'Club <t@example.org>' })).toThrow(/SMTP_URL/);
    expect(() => loadConfig({ ...base, MAIL_TRANSPORT: 'pigeon' })).toThrow(/MAIL_TRANSPORT/);
  });
});
