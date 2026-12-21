import http from 'node:http';
import type net from 'node:net';
import { startTestLedger, type TestLedger } from '@apturo-timing/ledger/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkLedger, ledgerUrlFrom, rankPorts, serialAddress, tcpAddressFrom } from '../src/main/checks.js';

describe('ledgerUrlFrom', () => {
  it('fills in http and port 3100 for local addresses', () => {
    expect(ledgerUrlFrom('192.168.1.10')).toBe('http://192.168.1.10:3100');
    expect(ledgerUrlFrom(' 192.168.1.10:3200 ')).toBe('http://192.168.1.10:3200');
    expect(ledgerUrlFrom('timing.local')).toBe('http://timing.local:3100');
    expect(ledgerUrlFrom('shed')).toBe('http://shed:3100');
  });
  it('uses https for names with dots, and keeps what was typed when it has a scheme', () => {
    expect(ledgerUrlFrom('ledger.apturo.app')).toBe('https://ledger.apturo.app');
    expect(ledgerUrlFrom('https://ledger.apturo.app/')).toBe('https://ledger.apturo.app');
    expect(ledgerUrlFrom('http://10.0.0.5')).toBe('http://10.0.0.5');
  });
  it('refuses what can\'t be a ledger address', () => {
    expect(ledgerUrlFrom('')).toBeNull();
    expect(ledgerUrlFrom('ftp://x')).toBeNull();
    expect(ledgerUrlFrom('http://user:pw@x')).toBeNull();
  });
});

describe('Timy addresses', () => {
  it('reads network adapter addresses', () => {
    expect(tcpAddressFrom('192.168.1.50:4001')).toBe('tcp://192.168.1.50:4001');
    expect(tcpAddressFrom('tcp://adapter.local:23')).toBe('tcp://adapter.local:23');
    expect(tcpAddressFrom('192.168.1.50')).toBeNull();
    expect(tcpAddressFrom('x:70000')).toBeNull();
  });
  it('builds serial addresses for macOS and Windows', () => {
    expect(serialAddress('/dev/tty.usbserial-A1')).toBe('serial:///dev/tty.usbserial-A1?baud=9600');
    expect(serialAddress('COM3', 19200)).toBe('serial:///COM3?baud=19200');
  });
});

describe('rankPorts', () => {
  it('offers USB serial adapters first, once each, without the Mac\'s own ports', () => {
    const r = rankPorts([
      { path: '/dev/tty.Bluetooth-Incoming-Port' },
      { path: '/dev/tty.debug-console' },
      { path: '/dev/tty.usbserial-A1', manufacturer: 'FTDI', vendorId: '0403' },
      { path: '/dev/cu.usbserial-A1', manufacturer: 'FTDI', vendorId: '0403' },
      { path: '/dev/tty.modem' },
    ]);
    expect(r.map((p) => p.path)).toEqual(['/dev/tty.usbserial-A1', '/dev/tty.modem']);
    expect(r[0]).toMatchObject({ label: 'FTDI', likely: true });
    expect(r[1]!.likely).toBe(false);
  });
  it('uses Windows\' friendly names', () => {
    const r = rankPorts([{ path: 'COM4', friendlyName: 'USB Serial Port (COM4)', vendorId: '067B', pnpId: 'USB\\VID_067B' }]);
    expect(r[0]).toMatchObject({ path: 'COM4', label: 'USB Serial Port', likely: true });
  });
});

describe('checkLedger', () => {
  let ledger: TestLedger;
  let other: http.Server;
  let otherUrl: string;
  beforeAll(async () => {
    ledger = await startTestLedger({ SITE_NAME: 'Mangahao timing' });
    other = http.createServer((_req, res) => { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<h1>Router</h1>'); });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', () => r()));
    otherUrl = `127.0.0.1:${(other.address() as net.AddressInfo).port}`;
  });
  afterAll(async () => {
    await ledger?.close();
    await new Promise<void>((r) => other?.close(() => r()));
  });

  it('wakes a sleeping hosted ledger and waits for it', async () => {
    let asleep = true;
    let wakes = 0;
    const lb = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/v1/wake') { wakes++; setTimeout(() => { asleep = false; }, 200); res.writeHead(202).end('{}'); return; }
      if (asleep) { res.writeHead(503, { 'content-type': 'text/html' }).end('<html>503 Service Temporarily Unavailable</html>'); return; }
      const t = new URL(ledger.url);
      req.pipe(http.request({ host: t.hostname, port: t.port, path: req.url, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode!, r.headers); r.pipe(res); }));
    });
    await new Promise<void>((r) => lb.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(lb.address() as net.AddressInfo).port}`;
    try {
      const r = await checkLedger('network', url, { wakePollMs: 100 });
      expect(r).toMatchObject({ ok: true, siteName: 'Mangahao timing' });
      expect(wakes).toBe(1);
    } finally {
      lb.closeAllConnections();
      await new Promise<void>((r) => lb.close(() => r()));
    }
  });

  it('says so when a sleeping ledger doesn\'t start', async () => {
    const lb = http.createServer((req, res) => { res.writeHead(req.url === '/v1/wake' ? 202 : 503, { 'content-type': 'text/html' }).end('<html>503</html>'); });
    await new Promise<void>((r) => lb.listen(0, '127.0.0.1', () => r()));
    try {
      const r = await checkLedger('network', `http://127.0.0.1:${(lb.address() as net.AddressInfo).port}`, { wakePollMs: 20, wakeWaitMs: 100 });
      expect(r).toMatchObject({ ok: false, problem: 'asleep' });
    } finally {
      await new Promise<void>((r) => lb.close(() => r()));
    }
  });

  it('says what it found, how fast, and how the clocks compare', async () => {
    const r = await checkLedger('network', ledger.url);
    expect(r).toMatchObject({ ok: true, siteName: 'Mangahao timing', mode: 'local', url: ledger.url });
    if (!r.ok) return;
    expect(r.roundTripMs).toBeGreaterThanOrEqual(0);
    expect(Math.abs(r.clockOffsetMs!)).toBeLessThan(1000);
  });

  it('tells apart nothing there, something else there, and a broken ledger', async () => {
    const spare = http.createServer();
    await new Promise<void>((r) => spare.listen(0, '127.0.0.1', () => r()));
    const port = (spare.address() as net.AddressInfo).port;
    await new Promise<void>((r) => spare.close(() => r()));
    const closed = await checkLedger('network', `127.0.0.1:${port}`);
    expect(closed).toMatchObject({ ok: false, problem: 'refused' });
    expect(await checkLedger('network', otherUrl)).toMatchObject({ ok: false, problem: 'not-a-ledger' });
    const broken = (async () => new Response(JSON.stringify({ ok: false }), { status: 503 })) as typeof fetch;
    expect(await checkLedger('network', 'shed', { fetch: broken })).toMatchObject({ ok: false, problem: 'database' });
    expect(await checkLedger('network', '')).toMatchObject({ ok: false, problem: 'bad-address' });
  });

  it('for Apturo, tells "no internet" from "not available yet"', async () => {
    const dnsFails = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); }) as typeof fetch;
    const base = { fetch: dnsFails, networkUp: () => true };
    expect(await checkLedger('apturo', 'https://ledger.apturo.app', { ...base, resolve: async () => ({}) }))
      .toMatchObject({ ok: false, problem: 'not-available' });
    expect(await checkLedger('apturo', 'https://ledger.apturo.app', { ...base, resolve: async () => { throw new Error('no'); } }))
      .toMatchObject({ ok: false, problem: 'no-internet' });
    expect(await checkLedger('apturo', 'https://ledger.apturo.app', { fetch: dnsFails, networkUp: () => false }))
      .toMatchObject({ ok: false, problem: 'no-network' });
    expect(await checkLedger('network', 'timing.local', base)).toMatchObject({ ok: false, problem: 'not-found' });
  });

  it('reports a timeout', async () => {
    const slow = ((_u: string, init: RequestInit) => new Promise((_r, reject) => {
      init.signal!.addEventListener('abort', () => reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })));
    })) as typeof fetch;
    expect(await checkLedger('network', 'shed', { fetch: slow, timeoutMs: 50 })).toMatchObject({ ok: false, problem: 'timeout' });
  });
});
