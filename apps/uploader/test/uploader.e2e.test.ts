import { promises as fs } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type Impulse, LedgerClient } from '@apturo-timing/ledger-client';
import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { NO_FAULTS, TimySimulator } from '@apturo-timing/simulators';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { type FeedEvent, simulatedImpulse, Uploader } from '../src/uploader.js';

/** A TCP proxy in front of the ledger that can be switched off, to play "network down". */
function switchableProxy(targetPort: number) {
  const sockets = new Set<net.Socket>();
  let up = true;
  const server = net.createServer((c) => {
    if (!up) { c.destroy(); return; }
    const t = net.connect(targetPort, '127.0.0.1');
    sockets.add(c); sockets.add(t);
    c.pipe(t); t.pipe(c);
    const end = () => { c.destroy(); t.destroy(); sockets.delete(c); sockets.delete(t); };
    c.on('error', end); t.on('error', end); c.on('close', end); t.on('close', end);
  });
  return {
    listen: () => new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port))),
    down() { up = false; for (const s of sockets) s.destroy(); sockets.clear(); },
    up() { up = true; },
    close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
  };
}

const until = async (cond: () => Promise<boolean> | boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('timed out waiting');
};

let ledger: TestLedger;
let key: string;
let uploaderId: string;
let sim: TimySimulator;
let simPort: number;
let proxy: ReturnType<typeof switchableProxy>;
let ledgerUrl: string;
let dir: string;
const uploaders: Uploader[] = [];

beforeAll(async () => {
  ledger = await startTestLedger();
  const s = await ledger.admin().createUploader({ name: 'Simulated Timy' });
  key = s.key.key;
  uploaderId = s.uploader.id;
  proxy = switchableProxy(Number(new URL(ledger.url).port));
  ledgerUrl = `http://127.0.0.1:${await proxy.listen()}`;
});
afterAll(async () => { await proxy?.close(); await ledger?.close(); });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uploader-'));
  sim = new TimySimulator({ ticks: true, faults: NO_FAULTS, seed: 7 });
  simPort = await sim.start();
  proxy.up();
});
afterEach(async () => {
  for (const u of uploaders.splice(0)) await u.stop();
  await sim.stop();
  await fs.rm(dir, { recursive: true, force: true });
});

function startUploader(env: Record<string, string | undefined> = {}, log: (m: string) => void = () => {}, onFeed?: (e: FeedEvent) => void) {
  const u = new Uploader(
    loadConfig({ LEDGER_URL: ledgerUrl, LEDGER_KEY: key, TIMY: `tcp://127.0.0.1:${simPort}`, QUEUE_DIR: dir, STATUS_EVERY_SECONDS: '0', ...env }),
    log,
    onFeed ? { onFeed } : {},
  );
  uploaders.push(u);
  return u.start().then(() => u);
}

async function ledgerImpulses(): Promise<Impulse[]> {
  return (await ledger.admin().listImpulses({ uploaderId, limit: 1000 })).impulses;
}

it('delivers every impulse once, with the Timy line kept exactly', async () => {
  const before = (await ledgerImpulses()).length;
  const u = await startUploader();
  await until(() => u.stats.timyConnected);
  const fired = [0, 1, 2, 5, 6, 7].map((ch) => sim.fire(ch));
  await until(async () => (await ledgerImpulses()).length === before + fired.length);
  const got = (await ledgerImpulses()).slice(before);
  expect(got.map((g) => [g.channel, g.deviceTime, g.deviceNumber, g.raw])).toEqual(
    fired.map((f) => [`C${f.channel}`, f.time, f.number, f.line]),
  );
  expect(got.every((g) => g.deviceReceivedAt)).toBe(true);
  // What the desktop app shows.
  expect(u.stats.lastImpulse).toMatchObject({ channel: 'C7', time: fired.at(-1)!.time });
  expect(u.stats.lastLedgerContact).not.toBeNull();
  expect(u.stats.keyRefused).toBe(false);
});

it('tells a live view about each impulse when queued and when the ledger has it', async () => {
  const feed: FeedEvent[] = [];
  const u = await startUploader({}, () => {}, (e) => feed.push(e));
  await until(() => u.stats.timyConnected);
  const f = sim.fire(3);
  await until(() => feed.some((e) => e.type === 'delivered'));
  const queued = feed.find((e) => e.type === 'queued');
  expect(queued?.type === 'queued' && queued.impulse).toMatchObject({ channel: 'C3', deviceTime: f.time });
  const done = feed.find((e) => e.type === 'delivered');
  expect(done?.type === 'delivered' && done.results[0]).toMatchObject({ status: 'created', seq: expect.stringMatching(/^\d+$/) });
});

it('sends a test impulse to the ledger on channel TEST, without the Timy', async () => {
  // No Timy at all: the test still goes through the queue to the ledger.
  const lines: string[] = [];
  const feed: FeedEvent[] = [];
  const u = await startUploader({ TIMY: 'tcp://127.0.0.1:9' }, (m) => lines.push(m), (e) => feed.push(e));
  const sent = await u.sendTest();
  await until(async () => (await ledgerImpulses()).some((i) => i.id === sent.id));
  const got = (await ledgerImpulses()).find((i) => i.id === sent.id)!;
  expect(got).toMatchObject({ channel: 'TEST', flags: ['test'], deviceNumber: null, deviceTime: sent.deviceTime });
  expect(got.deviceTime).toMatch(/^\d\d:\d\d:\d\d\.\d{3}$/);
  await until(() => lines.some((l) => l.startsWith('Test impulse reached the ledger')));
  expect(feed.map((e) => e.type)).toEqual(['queued', 'delivered']);
  // A test doesn't count as the Timy's.
  expect(u.stats.lastImpulse).toBeNull();
});

it('simulates a channel: a real impulse on that channel, flagged simulated, without the Timy', async () => {
  const feed: FeedEvent[] = [];
  const u = await startUploader({ TIMY: 'tcp://127.0.0.1:9' }, () => {}, (e) => feed.push(e));
  const sent = await u.simulate('C2');
  await until(async () => (await ledgerImpulses()).some((i) => i.id === sent.id));
  const got = (await ledgerImpulses()).find((i) => i.id === sent.id)!;
  expect(got).toMatchObject({ channel: 'C2', flags: ['simulated'], deviceNumber: null, deviceTime: sent.deviceTime });
  expect(got.deviceTime).toMatch(/^\d\d:\d\d:\d\d\.\d{3}$/);
  expect(u.stats.lastImpulse).toMatchObject({ channel: 'C2' });
  await expect(u.simulate('TEST')).rejects.toThrow(/can't be a channel/);
  await expect(u.simulate('C 1')).rejects.toThrow(/can't be a channel/);
});

it('says when the ledger refuses its key', async () => {
  const u = await startUploader({ LEDGER_KEY: 'ldg_not_a_real_key', CHECKIN_EVERY_SECONDS: '1' });
  await until(() => u.stats.keyRefused);
  expect(u.stats.lastLedgerContact).toBeNull();
});

it('queues while the ledger is unreachable and catches up in order', async () => {
  const before = (await ledgerImpulses()).length;
  const u = await startUploader();
  await until(() => u.stats.timyConnected);
  proxy.down();
  const fired = Array.from({ length: 5 }, (_, i) => sim.fire(i));
  await until(() => u.stats.queued === 5);
  expect((await ledgerImpulses()).length).toBe(before);
  proxy.up();
  await until(async () => (await ledgerImpulses()).length === before + 5, 40_000);
  expect((await ledgerImpulses()).slice(before).map((g) => g.deviceTime)).toEqual(fired.map((f) => f.time));
});

it('keeps queued impulses across an uploader restart', async () => {
  const before = (await ledgerImpulses()).length;
  proxy.down();
  const u1 = await startUploader();
  await until(() => u1.stats.timyConnected);
  const fired = [sim.fire(3), sim.fire(4)];
  await until(() => u1.stats.queued === 2);
  await u1.stop();
  uploaders.splice(uploaders.indexOf(u1), 1);

  proxy.up();
  await startUploader();
  await until(async () => (await ledgerImpulses()).length === before + 2, 20_000);
  expect((await ledgerImpulses()).slice(before).map((g) => g.deviceTime)).toEqual(fired.map((f) => f.time));
});

it('reconnects when the Timy connection drops', async () => {
  const before = (await ledgerImpulses()).length;
  const u = await startUploader();
  await until(() => u.stats.timyConnected);
  sim.disconnectAll();
  await until(() => !u.stats.timyConnected);
  await until(() => u.stats.timyConnected, 10_000);
  const f = sim.fire(5);
  await until(async () => (await ledgerImpulses()).some((g) => g.deviceTime === f.time && g.channel === 'C5'));
  expect((await ledgerImpulses()).length).toBe(before + 1);
});

it('reports the Timy clock offset from official ticks', async () => {
  const u = await startUploader();
  await until(() => u.stats.clockOffsetMs !== null, 3000);
  expect(Math.abs(u.stats.clockOffsetMs!)).toBeLessThan(1500);
  expect(u.statusLine()).toMatch(/Timy connected/);
});

it('checks in with the Timy connection and clock', async () => {
  const u = await startUploader({ CHECKIN_EVERY_SECONDS: '1' });
  await until(() => u.stats.timyConnected && u.stats.clockOffsetMs !== null, 5000);
  await until(async () => (await ledger.admin().getUploader(uploaderId)).status?.deviceConnected === true, 5000);
  const st = (await ledger.admin().getUploader(uploaderId)).status!;
  expect(st).toMatchObject({ online: true, software: expect.stringMatching(/^apturo-uploader/) });
  expect(Math.abs(st.clockOffsetMs!)).toBeLessThan(1500);
  expect(u.stats.uploaderName).toBe('Simulated Timy');
  expect(Math.abs(u.stats.computerOffsetMs!)).toBeLessThan(1000);
});

it('notices Timy impulses fired while it was stopped, logs them and reports them at check-in', async () => {
  const logs: string[] = [];
  const u1 = await startUploader();
  await until(() => u1.stats.timyConnected);
  const first = sim.fire(0);
  await until(async () => (await ledgerImpulses()).some((g) => g.deviceNumber === first.number));
  await u1.stop();
  uploaders.splice(uploaders.indexOf(u1), 1);

  // Fired while nothing was listening: never received.
  for (let i = 0; i < 3; i++) sim.fire(5);
  const u2 = await startUploader({ CHECKIN_EVERY_SECONDS: '1' }, (m) => logs.push(m));
  await until(() => u2.stats.timyConnected);
  const next = sim.fire(0);
  expect(next.number).toBe(first.number + 4);
  const want = `#${first.number + 1}–#${first.number + 3}`;
  await until(() => logs.some((l) => l.includes(`Timy impulses ${want} never reached this uploader`)));
  await until(async () => ((await ledger.admin().getUploader(uploaderId)).status?.missed ?? []).length === 1, 5000);
  expect((await ledger.admin().getUploader(uploaderId)).status!.missed[0]).toMatchObject({ from: first.number + 1, to: first.number + 3 });
});

it('registers itself on a local-mode ledger and keeps its key', async () => {
  const u = await startUploader({ LEDGER_KEY: undefined, UPLOADER_NAME: 'Self box' });
  await until(() => u.stats.uploaderName === 'Self box');
  const saved = await fs.stat(path.join(dir, 'key.json'));
  expect(saved.mode & 0o777).toBe(0o600);
  const self = (await ledger.admin().listUploaders()).find((x) => x.name === 'Self box')!;
  await until(() => u.stats.timyConnected);
  const f = sim.fire(2);
  await until(async () => (await ledger.admin().listImpulses({ uploaderId: self.id })).impulses.some((g) => g.deviceTime === f.time));
  // Restarting uses the same key: no second uploader.
  await u.stop();
  uploaders.splice(uploaders.indexOf(u), 1);
  const again = await startUploader({ LEDGER_KEY: undefined, UPLOADER_NAME: 'Self box' });
  await until(() => again.stats.uploaderName === 'Self box');
  expect((await ledger.admin().listUploaders()).filter((x) => x.name === 'Self box')).toHaveLength(1);
});

it('shows a pairing code on a network-mode ledger, queues meanwhile, and delivers once paired', async () => {
  const net = await startTestLedger({ LEDGER_MODE: 'network', PUBLIC_URL: 'http://localhost:3999', LEDGER_ADMIN_TOKEN: 'a'.repeat(32) });
  try {
    const logs: string[] = [];
    const u = await startUploader({ LEDGER_URL: net.url, LEDGER_KEY: undefined, PAIRING_POLL_SECONDS: '0.2', UPLOADER_NAME: 'Portable start' }, (m) => logs.push(m));
    await until(() => !!u.stats.pairingCode);
    expect(logs.join('\n')).toContain(`#/pair/${u.stats.pairingCode}`);
    await until(() => u.stats.timyConnected);
    const f = sim.fire(0);
    await until(() => u.stats.queued === 1);
    const op = new LedgerClient({ baseUrl: net.url, token: 'a'.repeat(32) });
    const up = await op.claimPairing({ code: u.stats.pairingCode! });
    expect(up.name).toBe('Portable start');
    await until(() => u.stats.pairingCode === null && u.stats.uploaderName === 'Portable start');
    await until(async () => (await op.listImpulses({ uploaderId: up.id })).impulses.some((g) => g.deviceTime === f.time));
  } finally {
    await net.close();
  }
});

/**
 * Plays a hosted ledger that's asleep: everything gets a load balancer's 503 page
 * until someone asks it to wake, then (after a moment) it passes requests through.
 */
function sleepingLedger(target: string) {
  let asleep = true;
  const wakes: number[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/wake') {
      wakes.push(Date.now());
      setTimeout(() => { asleep = false; }, 300);
      res.writeHead(202, { 'content-type': 'application/json' }).end('{"waking":true}');
      return;
    }
    if (asleep) { res.writeHead(503, { 'content-type': 'text/html' }).end('<html><body>503 Service Temporarily Unavailable</body></html>'); return; }
    const t = new URL(target);
    const up = http.request({ host: t.hostname, port: t.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    req.pipe(up);
  });
  return {
    wakes,
    listen: () => new Promise<string>((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`))),
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

it('wakes a sleeping ledger when it has impulses to deliver, and only once a minute', async () => {
  const sleeper = sleepingLedger(ledger.url);
  const url = await sleeper.listen();
  try {
    const before = (await ledgerImpulses()).length;
    const logs: string[] = [];
    const u = await startUploader({ LEDGER_URL: url, CHECKIN_EVERY_SECONDS: '0' }, (m) => logs.push(m));
    await until(() => u.stats.timyConnected);
    // Nothing to deliver: no reason to wake it.
    await new Promise((r) => setTimeout(r, 1500));
    expect(sleeper.wakes).toHaveLength(0);

    const fired = sim.fire(0);
    await until(async () => (await ledgerImpulses()).length === before + 1, 20_000);
    expect((await ledgerImpulses()).at(-1)!.deviceTime).toBe(fired.time);
    expect(sleeper.wakes).toHaveLength(1);
    expect(logs.some((l) => /asleep/.test(l))).toBe(true);
    expect(logs.some((l) => /HTTP 503/.test(l))).toBe(true);
  } finally {
    await sleeper.close();
  }
});

it("puts a simulated time on the Timy's clock when it knows how far apart the clocks are", () => {
  const now = new Date(2026, 11, 23, 10, 0, 0, 0);
  expect(simulatedImpulse('C0', now, 'x').deviceTime).toBe('10:00:00.000');
  expect(simulatedImpulse('C0', now, 'x', 1500).deviceTime).toBe('10:00:01.500');
  expect(simulatedImpulse('C0', now, 'x', -250).deviceTime).toBe('09:59:59.750');
});
