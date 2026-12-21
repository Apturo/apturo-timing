import { randomUUID } from 'node:crypto';
import { AuthService } from '@apturo-timing/auth';
import { SoftAuthenticator } from '@apturo-timing/auth/testing';
import { LedgerClient, LedgerError } from '@apturo-timing/ledger-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, PUBLIC } from './browser.js';
import { impulse, startTestLedger, type TestLedger } from './helpers.js';

let t: TestLedger;
const ada = new Browser();
const bea = new Browser();
const keyed = (key: string) => new LedgerClient({ baseUrl: t.url, token: key });
const bare = () => new LedgerClient({ baseUrl: t.url });

async function status(p: Promise<unknown>): Promise<number> {
  try { await p; return 200; } catch (e) { if (e instanceof LedgerError) return e.status; throw e; }
}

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

describe('pairing codes (network mode)', () => {
  it('gives an uploader a key and a code; the key works once someone types the code in', async () => {
    const p = await bare().startPairing({ name: 'Start box', device: 'ALGE Timy3' });
    expect(p).toMatchObject({ status: 'waiting', uploader: null });
    expect(p.code).toMatch(/^[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}$/);
    expect(await keyed(p.key).pairingStatus()).toMatchObject({ status: 'waiting', code: p.code });
    // Not yet: the key doesn't post.
    expect(await status(keyed(p.key).postImpulses({ impulses: [impulse()] }))).toBe(401);

    // Typed in lower case without the dash, by Ada.
    const r = await ada.call('POST', '/v1/uploaders/pair', { code: p.code.replace('-', '').toLowerCase(), name: 'Mangahao start' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ name: 'Mangahao start', device: 'ALGE Timy3', admins: [{ name: 'Ada' }], canManage: true });
    expect(r.json.keys).toHaveLength(1);
    expect(await keyed(p.key).pairingStatus()).toMatchObject({ status: 'paired', uploader: { id: r.json.id, name: 'Mangahao start' } });
    expect((await keyed(p.key).postImpulses({ impulses: [impulse()] })).results[0]!.status).toBe('created');

    // A code works once.
    expect((await bea.call('POST', '/v1/uploaders/pair', { code: p.code })).status).toBe(404);
    const audit = await t.sql(`select kind from auth.audit where kind = 'uploader.paired'`);
    expect(audit.rowCount).toBe(1);
  });

  it('needs a sign-in, a right code and a code that has not expired', async () => {
    const p = await bare().startPairing({});
    expect((await new Browser().call('POST', '/v1/uploaders/pair', { code: p.code })).status).toBe(401);
    expect((await ada.call('POST', '/v1/uploaders/pair', { code: 'AAA-AAA' })).status).toBe(404);
    await t.sql(`update ledger.pairings set expires_at = now() - interval '1 minute' where key_prefix = $1`, [p.key.split('_')[1]]);
    expect(await keyed(p.key).pairingStatus()).toMatchObject({ status: 'expired' });
    expect((await ada.call('POST', '/v1/uploaders/pair', { code: p.code })).status).toBe(404);
    expect(await status(keyed('ldg_000000000000_' + 'x'.repeat(32)).pairingStatus())).toBe(401);
  });

  it("adds a key to an existing uploader, but only for its admins", async () => {
    const mine = await ada.call('POST', '/v1/uploaders', { name: 'Finish box' });
    const p = await bare().startPairing({ name: 'new pi' });
    expect((await bea.call('POST', '/v1/uploaders/pair', { code: p.code, uploaderId: mine.json.uploader.id })).status).toBe(403);
    const r = await ada.call('POST', '/v1/uploaders/pair', { code: p.code, uploaderId: mine.json.uploader.id });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: mine.json.uploader.id, name: 'Finish box' });
    expect(r.json.keys).toHaveLength(2);
    expect(await keyed(p.key).pairingStatus()).toMatchObject({ status: 'paired', uploader: { name: 'Finish box' } });
  });
});

describe('check-in and status', () => {
  it('shows uploaders as online, with the Timy connection and the clock compared with the ledger', async () => {
    const r = await ada.call('POST', '/v1/uploaders', { name: 'Clocked' });
    const c = keyed(r.json.key.key);
    const before = await ada.call('GET', `/v1/uploaders/${r.json.uploader.id}`);
    expect(before.json.status).toBeNull();
    const res = await c.checkIn({ deviceConnected: true, clockOffsetMs: 1500, computerOffsetMs: -200, queued: 3, software: 'apturo-uploader test' });
    expect(res.uploader.name).toBe('Clocked');
    expect(Math.abs(Date.parse(res.serverTime) - Date.now())).toBeLessThan(5000);
    // Everyone can see the status (not just admins).
    const seen = await bea.call('GET', `/v1/uploaders/${r.json.uploader.id}`);
    expect(seen.json.status).toMatchObject({ online: true, deviceConnected: true, clockOffsetMs: 1300, queued: 3, software: 'apturo-uploader test' });
    // Silent for two minutes: offline.
    await t.sql(`update ledger.uploader_status set checked_in_at = now() - interval '2 minutes' where uploader_id = $1`, [r.json.uploader.id]);
    expect((await bea.call('GET', `/v1/uploaders/${r.json.uploader.id}`)).json.status.online).toBe(false);
    // A second check-in replaces the first.
    await c.checkIn({ deviceConnected: false });
    expect((await bea.call('GET', `/v1/uploaders/${r.json.uploader.id}`)).json.status).toMatchObject({ online: true, deviceConnected: false, clockOffsetMs: null, missed: [] });
  });

  it('shows device impulses the uploader never received', async () => {
    const r = await ada.call('POST', '/v1/uploaders', { name: 'Gappy' });
    const c = keyed(r.json.key.key);
    const missed = [{ from: 1, to: 12, noticedAt: '2026-12-21T09:49:07.000Z' }];
    await c.checkIn({ deviceConnected: true, missed });
    expect((await bea.call('GET', `/v1/uploaders/${r.json.uploader.id}`)).json.status.missed).toEqual(missed);
    // Gone once the uploader stops reporting it.
    await c.checkIn({ deviceConnected: true, missed: [] });
    expect((await bea.call('GET', `/v1/uploaders/${r.json.uploader.id}`)).json.status.missed).toEqual([]);
    // The ledger checks what it's sent, not just the client.
    const bad = await fetch(`${t.url}/v1/checkin`, {
      method: 'POST', headers: { authorization: `Bearer ${r.json.key.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ missed: [{ from: 1, to: 2, noticedAt: 'yesterday' }] }),
    });
    expect(bad.status).toBe(400);
  });

  it("lets an uploader's admins clear old missed impulses; gaps noticed later still show", async () => {
    const r = await ada.call('POST', '/v1/uploaders', { name: 'Old gaps' });
    const id = r.json.uploader.id;
    const c = keyed(r.json.key.key);
    const old = { from: 4019, to: 4024, noticedAt: new Date(Date.now() - 12 * 3600_000).toISOString() };
    await c.checkIn({ deviceConnected: true, missed: [old] });
    // Not its admin: refused.
    expect((await bea.call('POST', `/v1/uploaders/${id}/missed/clear`, {})).status).toBe(403);
    const cleared = await ada.call('POST', `/v1/uploaders/${id}/missed/clear`, {});
    expect(cleared.status).toBe(200);
    expect(cleared.json.status.missed).toEqual([]);
    expect(cleared.json.status.missedCleared).toMatchObject({ by: 'Ada' });
    // The uploader keeps reporting the old gap for 12 hours: it stays cleared. A new one shows.
    const fresh = { from: 1, to: 3, noticedAt: new Date(Date.now() + 1000).toISOString() };
    await c.checkIn({ deviceConnected: true, missed: [old, fresh] });
    expect((await bea.call('GET', `/v1/uploaders/${id}`)).json.status.missed).toEqual([fresh]);
    // Recorded in the audit log.
    const audit = await t.sql(`select kind from auth.audit where subject = $1`, [id]);
    expect(audit.rows.map((x: { kind: string }) => x.kind)).toContain('uploader.missed.cleared');
  });

  it('needs a working key', async () => {
    expect(await status(keyed('ldg_000000000000_' + 'x'.repeat(32)).checkIn({}))).toBe(401);
  });
});

describe('fire to identify', () => {
  it('says which uploader and channel fired, without the time', async () => {
    const r = await ada.call('POST', '/v1/uploaders', { name: 'Find me' });
    const start = await bea.call('GET', '/v1/uploaders/fired');
    expect(start.json).toEqual({ fired: [], lastSeq: expect.stringMatching(/^\d+$/) });
    await keyed(r.json.key.key).postImpulses({ impulses: [impulse({ channel: 'C3' })] });
    const got = await bea.call('GET', `/v1/uploaders/fired?afterSeq=${start.json.lastSeq}`);
    expect(got.json.fired).toEqual([{ seq: expect.any(String), uploaderId: r.json.uploader.id, channel: 'C3', receivedAt: expect.any(String) }]);
    expect(BigInt(got.json.lastSeq)).toBeGreaterThan(BigInt(start.json.lastSeq));
    expect((await bea.call('GET', `/v1/uploaders/fired?afterSeq=${got.json.lastSeq}`)).json.fired).toEqual([]);
    expect((await new Browser().call('GET', '/v1/uploaders/fired')).status).toBe(401);
  });
});

describe('swapping an uploader while live', () => {
  it("follows the two-events rule: asks to stop your other event, never stops someone else's", async () => {
    const mk = async (b: Browser, name: string) => (await b.call('POST', '/v1/uploaders', { name })).json.uploader.id as string;
    const u1 = await mk(ada, 'Swap one'), u2 = await mk(ada, 'Swap two'), u3 = await mk(bea, 'Bea box');
    const event = async (b: Browser, name: string, uploaderIds: string[]) => {
      const api = b.console();
      const e = await api.create({ name });
      const setId = randomUUID().replaceAll('-', '');
      await api.act(e.event.id, { type: 'uploaders', uploaderIds });
      await api.act(e.event.id, { type: 'set.add', setId, name: 'Heats', rows: [] });
      await api.act(e.event.id, { type: 'live', setId, afterSeq: '0' });
      return e.event.id;
    };
    const a = await event(ada, 'Ada one', [u1]);
    const b = await event(ada, 'Ada two', [u2]);
    await event(bea, "Bea's race", [u3]);
    // Swapping u2 for u1 (live on Ada's other event): asked to stop it first.
    const clash = await ada.call('POST', `/v1/console/events/${b}/actions`, { action: { type: 'many', actions: [{ type: 'uploaders', uploaderIds: [u1] }, { type: 'columns', columns: [] }] } });
    expect(clash.status).toBe(409);
    expect(clash.json.conflict).toMatchObject({ eventId: a, name: 'Ada one' });
    // Bea's uploader: allowed, and Ada is told it also feeds Bea's race.
    const ok = await ada.call('POST', `/v1/console/events/${b}/actions`, { action: { type: 'uploaders', uploaderIds: [u3] } });
    expect(ok.status).toBe(200);
    expect(ok.json.alsoFeeding).toEqual([expect.objectContaining({ name: "Bea's race", lead: 'Bea' })]);
    // The swap action follows the same rule.
    expect((await ada.call('POST', `/v1/console/events/${b}/actions`, { action: { type: 'swap', from: u3, to: u1 } })).status).toBe(409);
  });

  it("keeps the swapped-out uploader's earlier times on the event, and only those", async () => {
    const mk = async (name: string) => (await ada.call('POST', '/v1/uploaders', { name })).json as { uploader: { id: string }; key: { key: string } };
    const old = await mk('Failing box'), spare = await mk('Spare box');
    const api = ada.console();
    const e = await api.create({ name: 'Swap race' });
    await api.act(e.event.id, { type: 'uploaders', uploaderIds: [old.uploader.id] });
    const before = (await keyed(old.key.key).postImpulses({ impulses: [impulse({ channel: 'C0' })] })).results[0]!.seq!;
    const r = await ada.call('POST', `/v1/console/events/${e.event.id}/actions`, { action: { type: 'swap', from: old.uploader.id, to: spare.uploader.id } });
    expect(r.status).toBe(200);
    expect(BigInt(r.json.entries[0].action.afterSeq)).toBeGreaterThanOrEqual(BigInt(before));
    const after = (await keyed(old.key.key).postImpulses({ impulses: [impulse({ channel: 'C0' })] })).results[0]!.seq!;
    const fromSpare = (await keyed(spare.key.key).postImpulses({ impulses: [impulse({ channel: 'C0' })] })).results[0]!.seq!;
    const seqs = (await api.impulses(e.event.id)).map((i) => i.seq);
    expect(seqs).toContain(before);
    expect(seqs).toContain(fromSpare);
    expect(seqs).not.toContain(after);
    expect((await api.get(e.event.id)).event.uploaderIds).toEqual([spare.uploader.id]);
  });
});

describe('local mode', () => {
  it('registers an uploader straight away, with no code', async () => {
    const l = await startTestLedger();
    try {
      const p = await new LedgerClient({ baseUrl: l.url }).startPairing({ name: 'Shed Timy', device: 'ALGE Timy3' });
      expect(p).toMatchObject({ status: 'paired', code: '', uploader: { name: 'Shed Timy' } });
      const c = new LedgerClient({ baseUrl: l.url, token: p.key });
      expect(await c.pairingStatus()).toMatchObject({ status: 'paired', uploader: { id: p.uploader!.id } });
      expect((await c.postImpulses({ impulses: [impulse()] })).results[0]!.status).toBe('created');
      expect((await l.admin().listUploaders()).map((u) => u.name)).toContain('Shed Timy');
    } finally {
      await l.close();
    }
  });
});
