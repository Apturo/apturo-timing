import { promises as dns } from 'node:dns';
import os from 'node:os';
import type { LedgerCheck, LedgerKind, LedgerProblem, SerialPortChoice } from '../shared/types.js';

/** The ledger's usual port, assumed when someone types just an address on the local network. */
export const LEDGER_PORT = 3100;

/**
 * Turn what someone typed into a ledger URL. "192.168.1.10" and "timing.local"
 * get http and port 3100; a name with dots and no port gets https. Returns null
 * when it can't be an address.
 */
export function ledgerUrlFrom(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  if (!hasScheme) {
    const host = s.split(/[/:]/)[0]!;
    const local = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.endsWith('.local') || !host.includes('.') || host === 'localhost';
    s = `${local ? 'http' : 'https'}://${s}`;
    try {
      const u = new URL(s);
      if (local && !u.port) u.port = String(LEDGER_PORT);
      s = u.toString();
    } catch { return null; }
  }
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname || u.username || u.password) return null;
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

/** The error code under a fetch failure (undici wraps it in `cause`). */
function codeOf(e: unknown): string {
  const err = e as { name?: string; code?: string; cause?: { code?: string; name?: string } };
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'TIMEOUT';
  return err?.cause?.code ?? err?.code ?? err?.cause?.name ?? '';
}

function hasNetwork(): boolean {
  return Object.values(os.networkInterfaces()).some((list) => (list ?? []).some((a) => !a.internal));
}

const fail = (url: string | null, problem: LedgerProblem, message: string, hints: string[] = []): LedgerCheck =>
  ({ ok: false, url, problem, message, hints });

export interface CheckOptions {
  timeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
  resolve?: (host: string) => Promise<unknown>;
  networkUp?: () => boolean;
  /** How long to wait for a sleeping ledger to start (hosted ledgers stop when idle). */
  wakeWaitMs?: number;
  /** How often to look while it's starting. */
  wakePollMs?: number;
}

/**
 * Can this computer reach a ledger at `address`? Asks its health check, then
 * what it is, and compares clocks. Failures say which of the likely things
 * went wrong, in plain words.
 */
export async function checkLedger(kind: LedgerKind, address: string, opts: CheckOptions = {}): Promise<LedgerCheck> {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const networkUp = opts.networkUp ?? hasNetwork;
  const url = ledgerUrlFrom(address);
  if (!url) return fail(null, 'bad-address', 'That doesn\'t look like an address.', ['Type it like 192.168.1.10:3100 or timing.local.']);

  const get = (path: string) => doFetch(url + path, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
  const sent = Date.now();
  let woke = false;
  let health: Response;
  try {
    health = await get('/health');
  } catch (e) {
    const code = codeOf(e);
    if (!networkUp()) {
      return fail(url, 'no-network', 'This computer isn\'t connected to a network.', ['Turn on Wi-Fi or plug in the network cable, then try again.']);
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME') {
      if (kind === 'apturo') {
        // Tell "no internet" apart from "Apturo's ledger isn't there yet": does Apturo's own name resolve?
        const parent = new URL(url).hostname.split('.').slice(-2).join('.');
        const resolve = opts.resolve ?? ((h: string) => dns.lookup(h));
        const internet = await resolve(parent).then(() => true, () => false);
        return internet
          ? fail(url, 'not-available', 'Apturo\'s ledger isn\'t available yet.', ['Choose a ledger on the local network for now, or try again later.'])
          : fail(url, 'no-internet', 'Can\'t reach the internet.', ['Check this computer\'s Wi-Fi or mobile hotspot, then try again.', 'At a course with no internet, choose a ledger on the local network.']);
      }
      return fail(url, 'not-found', `Can't find a computer called ${new URL(url).hostname}.`, ['Check the spelling, or use its number address (like 192.168.1.10).']);
    }
    if (code === 'ECONNREFUSED') {
      return fail(url, 'refused', 'Nothing answered at that address.', [
        'Check the ledger is running on that computer.',
        `Check the port number (the ledger usually uses ${LEDGER_PORT}).`,
      ]);
    }
    if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EHOSTDOWN') {
      return fail(url, 'unreachable', 'Can\'t reach that computer from here.', ['Check both computers are on the same network (the same Wi-Fi or switch).']);
    }
    if (code === 'TIMEOUT' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
      return fail(url, 'timeout', 'No answer in time.', [
        'Check both computers are on the same network.',
        'The other computer\'s firewall may be blocking the ledger.',
      ]);
    }
    if (/CERT|SSL|TLS/i.test(code)) {
      return fail(url, 'tls', 'The ledger\'s security certificate isn\'t valid.', ['Check this computer\'s date and time are right.', 'If it\'s on the local network, try http:// instead.']);
    }
    return fail(url, 'other', `Couldn't connect (${code || (e as Error).message}).`, []);
  }

  const notLedger = () => fail(url, 'not-a-ledger', 'Something answered, but it isn\'t an Apturo ledger.', ['Check the address and port number.']);
  let healthBody = (await health.json().catch(() => null)) as { ok?: boolean } | null;
  if ([502, 503, 504].includes(health.status) && healthBody?.ok !== false) {
    // A proxy answering for a ledger that isn't running: a hosted ledger that's asleep. Ask it to start, and wait.
    woke = true;
    await doFetch(url + '/v1/wake', { method: 'POST', signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
    const until = Date.now() + (opts.wakeWaitMs ?? 150_000);
    for (;;) {
      await new Promise((r) => setTimeout(r, opts.wakePollMs ?? 3000));
      health = await get('/health').catch(() => health);
      if (![502, 503, 504].includes(health.status) || Date.now() > until) break;
    }
    healthBody = (await health.clone().json().catch(() => null)) as { ok?: boolean } | null;
    if ([502, 503, 504].includes(health.status) && healthBody?.ok !== false) {
      return fail(url, 'asleep', 'The ledger was asleep and hasn\'t started yet.', ['Wait a minute, then try again.', 'If it still doesn\'t start, tell whoever runs the ledger.']);
    }
  }
  if (health.status === 503 && healthBody?.ok === false) {
    return fail(url, 'database', 'The ledger answered, but its database isn\'t working.', ['Whoever runs the ledger needs to check it.']);
  }
  if (!health.ok || healthBody?.ok !== true) return notLedger();

  let info: { mode?: string; siteName?: string; serverTime?: string } | null;
  let asked: number;
  let back: number;
  try {
    asked = Date.now();
    const r = await get('/v1/info');
    back = Date.now();
    info = r.ok ? ((await r.json()) as typeof info) : null;
  } catch {
    return notLedger();
  }
  if (!info || (info.mode !== 'local' && info.mode !== 'network')) return notLedger();
  const serverTime = info.serverTime ? Date.parse(info.serverTime) : NaN;
  return {
    ok: true,
    url,
    siteName: info.siteName ?? 'Ledger',
    mode: info.mode,
    // After waking, time just the last request.
    roundTripMs: back - (woke ? asked : sent),
    // The ledger read its clock about halfway through the request.
    clockOffsetMs: Number.isFinite(serverTime) ? Math.round((asked + back) / 2 - serverTime) : null,
  };
}

/** What the serial port library lists. */
export interface RawPort {
  path: string;
  manufacturer?: string | undefined;
  friendlyName?: string | undefined;
  vendorId?: string | undefined;
  productId?: string | undefined;
  serialNumber?: string | undefined;
  pnpId?: string | undefined;
}

/** USB-to-serial chips seen in RS232 adapters (FTDI, Prolific, Silicon Labs, WCH). */
const USB_SERIAL_VENDORS = new Set(['0403', '067b', '10c4', '1a86']);

/**
 * Serial ports worth offering, most likely first, with names people
 * recognise. Leaves out the Mac's built-in Bluetooth and debug ports.
 */
export function rankPorts(raw: RawPort[]): SerialPortChoice[] {
  const ignore = /bluetooth|debug-console|wlan-debug|airpods|beats|^\/dev\/(tty|cu)\.(iphone|ipad)/i;
  const seen = new Set<string>();
  const out: SerialPortChoice[] = [];
  for (const p of raw) {
    if (ignore.test(p.path) || ignore.test(p.friendlyName ?? '')) continue;
    // macOS lists each port twice (tty. and cu.); offer one.
    const key = p.path.replace('/dev/cu.', '/dev/tty.');
    if (seen.has(key)) continue;
    seen.add(key);
    const vendor = p.vendorId?.toLowerCase();
    const usb = !!vendor || /usb/i.test(p.path) || /usb/i.test(p.pnpId ?? '');
    const likely = usb && (!vendor || USB_SERIAL_VENDORS.has(vendor) || /alge|timy/i.test(p.manufacturer ?? ''));
    const name = p.friendlyName?.replace(/\s*\(COM\d+\)$/, '') || p.manufacturer || (usb ? 'USB serial' : 'Serial port');
    const short = p.path.replace(/^\/dev\//, '');
    out.push({
      path: p.path,
      label: /alge|timy/i.test(`${p.manufacturer} ${p.friendlyName}`) ? `${name} (looks like a Timy)` : name,
      detail: short,
      likely,
    });
  }
  return out.sort((a, b) => Number(b.likely) - Number(a.likely) || a.detail.localeCompare(b.detail));
}

/** Serial ports on this computer. Empty if serial support isn't installed. */
export async function listPorts(): Promise<SerialPortChoice[]> {
  try {
    const { SerialPort } = await import('serialport');
    return rankPorts(await SerialPort.list());
  } catch {
    return [];
  }
}

/** "192.168.1.50:4001" or "tcp://…" → tcp://host:port; null if it isn't one. */
export function tcpAddressFrom(input: string): string | null {
  const s = input.trim().replace(/^tcp:\/\//i, '');
  const m = /^([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\]):(\d{1,5})$/.exec(s);
  if (!m) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return `tcp://${m[1]}:${port}`;
}

/** serial:///dev/tty.usbserial-1?baud=9600, or serial:///COM3?baud=9600 on Windows. */
export const serialAddress = (path: string, baud = 9600): string =>
  `serial://${path.startsWith('/') ? '' : '/'}${encodeURI(path)}?baud=${baud}`;
