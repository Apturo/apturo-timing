import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLedgerApp } from '../src/app.js';
import { Housekeeping } from '../src/common/housekeeping.js';
import { impulse, startTestLedger, type TestLedger } from './helpers.js';

const TOKEN = 'metrics-token-metrics-token-1234';
const ADMIN = 'admin-token-admin-token-admin-1234';
let t: TestLedger;
let second: INestApplication;
let secondUrl: string;

beforeAll(async () => {
  t = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: 'http://localhost:3999', RATE_LIMITS: 'on', METRICS_TOKEN: TOKEN, LEDGER_ADMIN_TOKEN: ADMIN, PRIVACY_CONTACT: 'privacy@example.org', AUDIT_KEEP_DAYS: '90' });
  // A second ledger process on the same database, as behind a load balancer.
  second = await createLedgerApp(t.config, { logger: false });
  await second.listen(0, '127.0.0.1');
  secondUrl = `http://127.0.0.1:${(second.getHttpServer().address() as { port: number }).port}`;
});
afterAll(async () => { await second?.close(); await t?.close(); });

describe('rate limits in Postgres', () => {
  it('are shared by every ledger process', async () => {
    // Recovery requests: 5 per 15 minutes per address. Alternate between the two processes.
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await fetch(`${i % 2 ? secondUrl : t.url}/v1/auth/recovery`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3999' }, body: JSON.stringify({ email: `x${i}@example.org` }),
      });
      statuses.push(r.status);
    }
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect(statuses.slice(0, 5).every((s) => s !== 429)).toBe(true);
    const rows = await t.sql(`select key, hits from ledger.rate_limits where key like 'recovery%'`);
    expect(rows.rows[0].hits).toBe(7);
  });
});

describe('ingest limit', () => {
  it('stops one uploader flooding the shared ledger', async () => {
    const up = await t.admin(ADMIN).createUploader({ name: 'Busy Timy' });
    const timy = t.admin(up.key.key);
    await timy.postImpulses({ impulses: [impulse()] });
    // As if it had already sent almost an hour's worth.
    await t.sql(`update ledger.rate_limits set hits = 19999 where key = $1`, [`ingest|uploader:${up.uploader.id}`]);
    await expect(timy.postImpulses({ impulses: [impulse(), impulse()] })).rejects.toMatchObject({ status: 429 });
    // Other uploaders are unaffected.
    const other = await t.admin(ADMIN).createUploader({ name: 'Quiet Timy' });
    expect((await t.admin(other.key.key).postImpulses({ impulses: [impulse()] })).results[0]!.status).toBe('created');
  });
});

describe('housekeeping', () => {
  it('removes old audit entries, ended sessions and spent links, and nothing recent', async () => {
    await t.sql(`insert into auth.audit (at, kind, subject) values (now() - interval '120 days', 'test.old', 'old@example.org'), (now() - interval '40 days', 'test.recent', 'recent@example.org')`);
    await t.sql(`insert into auth.links (kind, token_hash, email, expires_at) values ('invite', 'h-old', 'a@example.org', now() - interval '40 days'), ('invite', 'h-new', 'b@example.org', now() + interval '1 day')`);
    const done = await t.app.get(Housekeeping).run();
    expect(done.audit).toBe(1);
    expect(done.links).toBe(1);
    const kinds = (await t.sql(`select kind from auth.audit where kind like 'test.%'`)).rows.map((r) => r.kind);
    expect(kinds).toEqual(['test.recent']);
    expect((await t.sql(`select email from auth.links where token_hash like 'h-%'`)).rows.map((r) => r.email)).toEqual(['b@example.org']);
  });

  it('keeps the audit log append-only for everything else', async () => {
    await expect(t.sql(`delete from auth.audit where kind = 'test.recent'`)).rejects.toThrow(/append-only/);
    await expect(t.sql(`update auth.audit set subject = 'x' where kind = 'test.recent'`)).rejects.toThrow(/append-only/);
    // Even with the clean-up's setting, nothing under 30 days old can go.
    await t.sql(`insert into auth.audit (at, kind) values (now() - interval '10 days', 'test.young')`);
    // (Several statements in one query run as one transaction.)
    await expect(t.sql(`select set_config('auth.audit_prune', 'on', true); delete from auth.audit where kind = 'test.young';`)).rejects.toThrow(/append-only/);
  });
});

describe('metrics', () => {
  it('needs the token', async () => {
    expect((await fetch(`${t.url}/metrics`)).status).toBe(401);
    expect((await fetch(`${t.url}/metrics`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
  });

  it('shows counts, and no personal data', async () => {
    const up = await t.admin(ADMIN).createUploader({ name: 'Metrics Timy' });
    const timy = t.admin(up.key.key);
    const imp = impulse();
    await timy.postImpulses({ impulses: [imp] });
    await timy.postImpulses({ impulses: [imp] });
    await timy.checkIn({ deviceConnected: false, queued: 4 });
    const r = await fetch(`${t.url}/metrics`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/text\/plain/);
    const text = await r.text();
    for (const line of ['ledger_up 1', 'ledger_db_up 1', 'ledger_uploaders_online 1', 'ledger_uploaders_device_disconnected 1', 'ledger_uploader_queue_max 4',
      'ledger_listen_connected{hub="impulses"} 1', 'ledger_impulses_received_total{status="duplicate"} 1',
      'ledger_rate_limited_total{limit="recovery"}']) expect(text).toContain(line);
    expect(text).toMatch(/ledger_impulses_received_total\{status="created"\} [1-9]/);
    expect(text).toMatch(/ledger_http_responses_total\{status="2xx"\} \d+/);
    expect(text).not.toMatch(/@|Metrics Timy/);
  });

  it('is off without METRICS_TOKEN', async () => {
    const plain = await startTestLedger();
    try {
      expect((await fetch(`${plain.url}/metrics`)).status).toBe(404);
    } finally { await plain.close(); }
  });
});

describe('info', () => {
  it('tells the privacy page what to say', async () => {
    const i = await (await fetch(`${t.url}/v1/info`)).json();
    expect(i).toMatchObject({ mode: 'network', signup: 'invite', privacy: { contact: 'privacy@example.org', auditKeepDays: 90, impulseKeepDays: 90, sessionDays: 30, termsUrl: null } });
  });
});
