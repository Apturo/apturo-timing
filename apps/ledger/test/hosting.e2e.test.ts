import { LedgerClient } from '@apturo-timing/ledger-client';
import { ConsoleClient } from '@apturo-timing/race-sheet';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countsAsPerson } from '../src/common/activity.js';
import { impulse, startTestLedger, type TestLedger } from './helpers.js';

describe('what counts as a person at work', () => {
  it('counts console, sign-in and assistant requests, and changes to uploaders', () => {
    expect(countsAsPerson('GET', '/v1/console/events')).toBe(true);
    expect(countsAsPerson('POST', '/v1/console/events/e1/actions')).toBe(true);
    expect(countsAsPerson('POST', '/v1/auth/login/options')).toBe(true);
    expect(countsAsPerson('POST', '/mcp')).toBe(true);
    expect(countsAsPerson('POST', '/v1/uploaders/pair')).toBe(true);
    expect(countsAsPerson('PATCH', '/v1/uploaders/u1')).toBe(true);
  });

  it("doesn't count streams, the console's polling, uploaders or health checks", () => {
    expect(countsAsPerson('GET', '/v1/console/events/e1/stream')).toBe(false);
    expect(countsAsPerson('GET', '/v1/uploaders')).toBe(false);
    expect(countsAsPerson('GET', '/v1/uploaders/fired')).toBe(false);
    expect(countsAsPerson('POST', '/v1/checkin')).toBe(false);
    expect(countsAsPerson('POST', '/v1/pairing')).toBe(false);
    expect(countsAsPerson('POST', '/v1/impulses')).toBe(false);
    expect(countsAsPerson('GET', '/v1/info')).toBe(false);
    expect(countsAsPerson('POST', '/v1/wake')).toBe(false);
    expect(countsAsPerson('GET', '/health')).toBe(false);
    expect(countsAsPerson('GET', '/metrics')).toBe(false);
    // The console marks its own refreshes.
    expect(countsAsPerson('GET', '/v1/console/events/live-uploaders', true)).toBe(false);
  });
});

describe('activity and waking (for hosting that stops an idle ledger)', () => {
  let t: TestLedger;
  const bare = () => new LedgerClient({ baseUrl: t.url });
  beforeAll(async () => { t = await startTestLedger(); });
  afterAll(async () => t?.close());

  it('starts with nothing happened', async () => {
    const { activity } = await bare().info();
    expect(activity).toEqual({ upSeconds: expect.any(Number), sinceImpulseSeconds: null, sincePersonSeconds: null, liveSets: 0 });
  });

  it("is woken harmlessly, and waking doesn't count as activity", async () => {
    await bare().wake();
    expect((await bare().info()).activity).toMatchObject({ sincePersonSeconds: null });
    // Nor do the console's own background refreshes.
    expect((await fetch(`${t.url}/v1/console/events/live-uploaders`, { headers: { 'x-apturo-background': '1' } })).status).toBe(200);
    expect((await bare().info()).activity).toMatchObject({ sincePersonSeconds: null });
  });

  it('notes impulses and people, but not check-ins', async () => {
    const created = await t.admin().createUploader({ name: 'Timy' });
    const timy = new LedgerClient({ baseUrl: t.url, token: created.key.key });
    // Creating the uploader was a person's request.
    expect((await bare().info()).activity).toMatchObject({ sincePersonSeconds: 0, sinceImpulseSeconds: null });

    // Check-ins alone don't count.
    await timy.checkIn({ deviceConnected: true });
    expect((await bare().info()).activity).toMatchObject({ sinceImpulseSeconds: null });

    await timy.postImpulses({ impulses: [impulse()] });
    expect((await bare().info()).activity).toMatchObject({ sinceImpulseSeconds: 0 });
  });

  it('counts events with a live set', async () => {
    const c = new ConsoleClient({ baseUrl: t.url, actor: 'Sam' });
    const id = (await c.create({ name: 'Club race', date: '2026-12-21' })).event.id;
    await c.act(id, { type: 'set.add', setId: 'heats', name: 'Heats', rows: [{ id: 'r1', bib: '1' }] });
    await c.act(id, { type: 'live', setId: 'heats' });
    expect((await bare().info()).activity).toMatchObject({ liveSets: 1, sincePersonSeconds: 0 });
    await c.act(id, { type: 'live', setId: null });
    expect((await bare().info()).activity).toMatchObject({ liveSets: 0 });
  });
});
