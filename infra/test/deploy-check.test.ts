import { describe, expect, it } from 'vitest';
import { info, raceOn, smoke, waitQuiet } from '../scripts/deploy-check.mjs';

const act = (a: Partial<{ upSeconds: number; sinceImpulseSeconds: number | null; sincePersonSeconds: number | null; liveSets: number }>) =>
  ({ upSeconds: 3600, sinceImpulseSeconds: null, sincePersonSeconds: null, liveSets: 0, ...a });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const asleep = () => new Response('<html>503</html>', { status: 503, headers: { 'content-type': 'text/html' } });

describe('raceOn', () => {
  it('is a live set with something happening in the last 2 hours', () => {
    expect(raceOn(act({ liveSets: 1, sinceImpulseSeconds: 30 }))).toMatch(/1 live set, last used 1 min ago/);
    expect(raceOn(act({ liveSets: 2, sinceImpulseSeconds: 9000, sincePersonSeconds: 600 }))).toMatch(/2 live sets/);
  });
  it('is not a race without a live set, or with one left live and idle', () => {
    expect(raceOn(act({ sinceImpulseSeconds: 5 }))).toBeNull();
    expect(raceOn(act({ liveSets: 1, upSeconds: 9000, sinceImpulseSeconds: 7300, sincePersonSeconds: 7300 }))).toBeNull();
    expect(raceOn(null)).toBeNull();
  });
  it('counts a ledger just woken with a live set as a race (nothing to say otherwise yet)', () => {
    expect(raceOn(act({ liveSets: 1, upSeconds: 40 }))).not.toBeNull();
  });
});

describe('waitQuiet', () => {
  it('deploys straight away when the ledger is asleep or idle', async () => {
    const lines: string[] = [];
    expect(await waitQuiet('https://x', { f: async () => asleep(), log: (l) => lines.push(l) })).toBe(true);
    expect(await waitQuiet('https://x', { f: async () => json({ activity: act({}) }), log: (l) => lines.push(l) })).toBe(true);
    expect(lines).toEqual(['The ledger is asleep, so no race is running: deploying.', 'No race running: deploying.']);
  });
  it('waits while a race runs, and goes once it ends', async () => {
    let calls = 0;
    const f = async () => json({ activity: act(++calls < 3 ? { liveSets: 1, sinceImpulseSeconds: 10 } : {}) });
    expect(await waitQuiet('https://x', { f, log: () => {}, everyMs: 1, maxMs: 1000 })).toBe(true);
    expect(calls).toBe(3);
  });
  it('gives up if the race goes on too long', async () => {
    const lines: string[] = [];
    const f = async () => json({ activity: act({ liveSets: 1, sinceImpulseSeconds: 10 }) });
    expect(await waitQuiet('https://x', { f, log: (l) => lines.push(l), everyMs: 5, maxMs: 12 })).toBe(false);
    expect(lines.at(-1)).toMatch(/Not deploying/);
  });
});

describe('smoke', () => {
  /** A pretend hosted ledger that starts answering with `release` after a couple of polls. */
  function site(release: string, opts: { metrics?: number; slalom?: (poll: number) => { canRead: boolean; problem: string | null } } = {}) {
    let polls = 0;
    return async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/wake') return json({ waking: true }, 202);
      if (path === '/v1/info') {
        if (++polls < 3) return asleep();
        return opts.slalom
          ? json({ app: 'slalom', release, mode: 'network', ledger: opts.slalom(polls), activity: act({}) })
          : json({ release, siteName: 'Staging', mode: 'network', activity: act({}) });
      }
      if (path === '/health') return json({ ok: true });
      if (path === '/') return new Response('<!doctype html><html></html>', { headers: { 'content-type': 'text/html' } });
      if (path === '/metrics') return new Response('no', { status: opts.metrics ?? 403 });
      return new Response('?', { status: 404 });
    };
  }

  it('passes when the new release answers and the console loads', async () => {
    const lines: string[] = [];
    expect(await smoke('https://x', 'abc', { f: site('abc'), log: (l) => lines.push(l), pollMs: 1 })).toBe(true);
    expect(lines).toEqual(['Release abc is running (Staging, network mode).', 'Smoke test passed.']);
  });
  it('fails when the old release is still the one answering, or /metrics is open', async () => {
    const lines: string[] = [];
    expect(await smoke('https://x', 'new', { f: site('old', { metrics: 200 }), log: (l) => lines.push(l), pollMs: 1, maxMs: 30 })).toBe(false);
    expect(lines).toEqual(['Problem: release new isn\'t answering (last seen: old)', 'Problem: /metrics is reachable from outside']);
  });
  it("waits for the slalom app to read its ledger (it wakes a sleeping one)", async () => {
    const lines: string[] = [];
    const slalom = (poll: number) => (poll < 5 ? { canRead: false, problem: "Can't reach the ledger" } : { canRead: true, problem: null });
    expect(await smoke('https://x', 'abc', { f: site('abc', { slalom }), log: (l) => lines.push(l), pollMs: 1 })).toBe(true);
    expect(lines).toEqual(['Release abc is running (slalom, network mode).', 'Smoke test passed.']);
  });
  it("fails when the slalom app can't read its ledger", async () => {
    const lines: string[] = [];
    const slalom = () => ({ canRead: false, problem: 'The ledger doesn\'t accept this app\'s key.' });
    expect(await smoke('https://x', 'abc', { f: site('abc', { slalom }), log: (l) => lines.push(l), pollMs: 1, maxMs: 30 })).toBe(false);
    expect(lines.at(-1)).toBe("Problem: the slalom app can't read its ledger: The ledger doesn't accept this app's key.");
  });
  it('treats a non-JSON answer as not answering', async () => {
    expect(await info('https://x', async () => asleep())).toBeNull();
  });
});
