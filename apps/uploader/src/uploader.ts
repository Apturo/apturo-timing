import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Channel, type ImpulseInput, LedgerClient, LedgerError, type PostStatus, SIMULATED_FLAG, TEST_CHANNEL, TEST_FLAG } from '@apturo-timing/ledger-client';
import { channelName, impulseFlags, type TimyLine } from '@apturo-timing/timy';
import { parseTimyAddress, type UploaderConfig } from './config.js';
import { ComputerClock } from './computer-clock.js';
import { DiskQueue } from './disk-queue.js';
import { gapText, type NumberGap, NumberWatch } from './number-watch.js';
import { TimyLink } from './timy-link.js';

/** Sent with each check-in. */
export const SOFTWARE = 'apturo-uploader 0.1.0';
/** How often an uploader with impulses waiting may ask a sleeping ledger to start. */
export const WAKE_EVERY_MS = 60_000;

export interface UploaderStats {
  /** The code to type into the console, while waiting for someone to (network mode). */
  pairingCode: string | null;
  /** What the ledger calls this uploader, once it has a key that works. */
  uploaderName: string | null;
  lastCheckIn: string | null;
  timyConnected: boolean;
  queued: number;
  delivered: number;
  conflicts: number;
  rejected: number;
  lastTick: string | null;
  /** Timy clock minus this computer's clock, in ms, from the last official tick. */
  clockOffsetMs: number | null;
  /** This computer's clock minus the ledger's, in ms, from the last check-in. */
  computerOffsetMs: number | null;
  lastError: string | null;
  /** The last impulse from the Timy. */
  lastImpulse: { channel: string; time: string; at: string } | null;
  /** When the ledger last answered (a delivery or a check-in). */
  lastLedgerContact: string | null;
  /** The ledger refused this uploader's key (removed in the console, say). */
  keyRefused: boolean;
  /** Timy impulses that never reached this uploader, from the last 12 hours. */
  missed: NumberGap[];
}

export interface UploaderOptions {
  /** Sent with each check-in, e.g. "apturo-uploader-desktop 0.1.0 (macOS)". */
  software?: string;
  /** Told about each impulse as it's queued, and again when the ledger has it: for a live view. */
  onFeed?: (e: FeedEvent) => void;
}

/** What the ledger said about one impulse. rejected: it never will accept it (kept in rejected.jsonl). */
export interface Delivery { id: string; seq: string | null; status: PostStatus | 'rejected' }

export type FeedEvent =
  | { type: 'queued'; impulse: ImpulseInput }
  | { type: 'delivered'; results: Delivery[]; at: string };

const p2 = (n: number, w = 2) => String(n).padStart(w, '0');

/**
 * A test impulse (channel TEST, flag test), timed by this computer's clock.
 * It goes through the queue to the ledger like a real time, but never onto a race sheet.
 */
export function testImpulse(now: Date, software: string, id: string = randomUUID()): ImpulseInput {
  return {
    id,
    channel: TEST_CHANNEL,
    deviceTime: `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}.${p2(now.getMilliseconds(), 3)}`,
    deviceNumber: null,
    flags: [TEST_FLAG],
    raw: null,
    deviceReceivedAt: now.toISOString(),
    meta: { test: { from: software } },
  };
}

/**
 * An impulse from the simulator: a real time on a real channel, as if the device had fired it,
 * flagged `simulated`. Timed by this computer's clock moved onto the Timy's (clockOffsetMs) when
 * that's known, so it sits among the Timy's own times.
 */
export function simulatedImpulse(channel: string, now: Date, software: string, clockOffsetMs: number | null = null, id: string = randomUUID()): ImpulseInput {
  if (!Channel.safeParse(channel).success || channel === TEST_CHANNEL) throw new Error(`"${channel}" can't be a channel: use letters and digits, such as C0`);
  const t = new Date(now.getTime() + (clockOffsetMs ?? 0));
  return {
    id,
    channel,
    deviceTime: `${p2(t.getHours())}:${p2(t.getMinutes())}:${p2(t.getSeconds())}.${p2(t.getMilliseconds(), 3)}`,
    deviceNumber: null,
    flags: [SIMULATED_FLAG],
    raw: null,
    deviceReceivedAt: now.toISOString(),
    meta: { simulated: { from: software } },
  };
}

/** Turn a decoded impulse line into what the ledger stores. */
export function toImpulseInput(line: Extract<TimyLine, { kind: 'impulse' }>, receivedAt: Date): ImpulseInput {
  return {
    id: randomUUID(),
    channel: channelName(line.channel),
    deviceTime: line.time,
    deviceNumber: line.number,
    flags: impulseFlags(line),
    raw: line.raw,
    deviceReceivedAt: receivedAt.toISOString(),
  };
}

/**
 * Timy -> disk queue -> ledger. Every impulse is on disk before anything
 * else happens, then delivered in order in batches. Delivery retries with
 * back-off until the ledger accepts it, across restarts.
 */
export class Uploader {
  private queue!: DiskQueue<ImpulseInput>;
  private numbers!: NumberWatch;
  private link!: TimyLink;
  private client: LedgerClient | null = null;
  private readonly computerClock = new ComputerClock();
  private running = false;
  private loops: Promise<void>[] = [];
  private statusTimer: NodeJS.Timeout | null = null;
  private readonly sleepers = new Set<() => void>();
  readonly stats: UploaderStats = {
    pairingCode: null, uploaderName: null, lastCheckIn: null,
    timyConnected: false, queued: 0, delivered: 0, conflicts: 0, rejected: 0,
    lastTick: null, clockOffsetMs: null, computerOffsetMs: null, lastError: null,
    lastImpulse: null, lastLedgerContact: null, keyRefused: false, missed: [],
  };

  constructor(
    private readonly config: UploaderConfig,
    private readonly log: (msg: string) => void = console.log,
    private readonly options: UploaderOptions = {},
  ) {}

  private get keyFile(): string {
    return path.join(this.config.QUEUE_DIR, 'key.json');
  }

  /** Wait, but wake early when stopping. */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); this.sleepers.delete(done); resolve(); };
      const t = setTimeout(done, ms);
      this.sleepers.add(done);
    });
  }

  /**
   * The key to post with: LEDGER_KEY, else the one kept from last time, else a
   * new one from the ledger. Local mode registers this uploader straight away;
   * network mode shows a code for someone to type into the console, and waits.
   * Impulses keep queuing on disk meanwhile.
   */
  private async getKey(): Promise<string | null> {
    if (this.config.LEDGER_KEY) return this.config.LEDGER_KEY;
    try {
      const saved = JSON.parse(await fs.readFile(this.keyFile, 'utf8')) as { key?: string };
      if (saved.key?.startsWith('ldg_')) return saved.key;
    } catch { /* none yet */ }
    const bare = new LedgerClient({ baseUrl: this.config.LEDGER_URL });
    const name = this.config.UPLOADER_NAME ?? (os.hostname().replace(/\.local$/, '').slice(0, 100) || 'Uploader');
    let backoff = 2000;
    while (this.running) {
      try {
        const r = await bare.startPairing({ name, ...(this.config.UPLOADER_DEVICE ? { device: this.config.UPLOADER_DEVICE } : {}) });
        if (r.status === 'paired') {
          await this.saveKey(r.key);
          this.log(`Registered with the ledger as "${r.uploader?.name ?? name}"`);
          return r.key;
        }
        this.stats.pairingCode = r.code;
        const base = this.config.LEDGER_URL.replace(/\/+$/, '');
        this.log(`Pairing code ${r.code}. Sign in at ${base}, open Uploaders and type it in (or open ${base}/#/pair/${r.code}). It works for 15 minutes.`);
        const mine = new LedgerClient({ baseUrl: this.config.LEDGER_URL, token: r.key });
        backoff = 2000;
        while (this.running) {
          await this.sleep(this.config.PAIRING_POLL_SECONDS * 1000);
          if (!this.running) break;
          const st = await mine.pairingStatus().catch((e: unknown) => {
            this.stats.lastError = e instanceof LedgerError ? `HTTP ${e.status}` : (e as Error).message;
            return null;
          });
          if (st?.status === 'paired') {
            await this.saveKey(r.key);
            this.stats.pairingCode = null;
            this.log(`Paired: this is "${st.uploader?.name ?? name}" now`);
            return r.key;
          }
          if (st?.status === 'expired') { this.log('Nobody typed the pairing code in; here is a new one'); break; }
        }
      } catch (e) {
        const msg = e instanceof LedgerError ? `HTTP ${e.status}` : (e as Error).message;
        this.wakeIfAsleep(e);
        if (this.stats.lastError !== msg) this.log(`Can't reach the ledger to get a key (${msg}); retrying`);
        this.stats.lastError = msg;
        await this.sleep(backoff);
        backoff = Math.min(backoff * 2, 60_000);
      }
    }
    return null;
  }

  /** Kept beside the queue, readable only by this user. */
  private async saveKey(key: string): Promise<void> {
    const tmp = this.keyFile + '.tmp';
    await fs.writeFile(tmp, JSON.stringify({ key, savedAt: new Date().toISOString() }), { mode: 0o600 });
    await fs.rename(tmp, this.keyFile);
  }

  async start(): Promise<void> {
    this.queue = await DiskQueue.open<ImpulseInput>(this.config.QUEUE_DIR);
    if (this.queue.size) this.log(`${this.queue.size} ${this.queue.size === 1 ? 'impulse' : 'impulses'} waiting from last time`);
    this.numbers = await NumberWatch.open(this.config.QUEUE_DIR);
    this.stats.queued = this.queue.size;
    this.stats.delivered = this.queue.delivered;
    this.stats.missed = this.numbers.recent();
    this.link = new TimyLink({
      address: parseTimyAddress(this.config.TIMY),
      init: this.config.TIMY_INIT.split(',').map((s) => s.trim()).filter(Boolean),
      syncClock: this.config.TIMY_SYNC_CLOCK,
      log: this.log,
    });
    this.link.on('line', (l) => void this.onLine(l));
    this.link.on('connected', () => { this.stats.timyConnected = true; this.nudge(); });
    this.link.on('disconnected', () => { this.stats.timyConnected = false; this.nudge(); });
    this.running = true;
    this.link.start();
    const key = this.getKey().then((k) => {
      if (k) this.client = new LedgerClient({ baseUrl: this.config.LEDGER_URL, token: k });
      return k;
    });
    this.loops = [
      key.then((k) => (k ? this.deliverLoop() : undefined)),
      key.then((k) => (k && this.config.CHECKIN_EVERY_SECONDS > 0 ? this.checkInLoop() : undefined)),
    ];
    if (this.config.STATUS_EVERY_SECONDS > 0) {
      this.statusTimer = setInterval(() => this.log(this.statusLine()), this.config.STATUS_EVERY_SECONDS * 1000);
    }
  }

  /**
   * Queue a test impulse for the ledger, to check the route from here to the
   * console without a Timy. Delivered like any other, in order.
   */
  async sendTest(id?: string): Promise<ImpulseInput> {
    if (!this.running) throw new Error('The uploader isn\'t running');
    const imp = testImpulse(new Date(), this.options.software ?? SOFTWARE, id);
    await this.queue.append(imp);
    this.stats.queued = this.queue.size;
    this.options.onFeed?.({ type: 'queued', impulse: imp });
    this.log(`Test impulse queued for the ledger (${imp.deviceTime})`);
    return imp;
  }

  /**
   * The simulator: queue a real impulse on `channel`, timed now, as if the Timy had fired it.
   * It goes on race sheets like any other time.
   */
  async simulate(channel: string, id?: string): Promise<ImpulseInput> {
    if (!this.running) throw new Error('The uploader isn\'t running');
    const imp = simulatedImpulse(channel, new Date(), this.options.software ?? SOFTWARE, this.stats.timyConnected ? this.stats.clockOffsetMs : null, id);
    await this.queue.append(imp);
    this.stats.queued = this.queue.size;
    this.stats.lastImpulse = { channel: imp.channel, time: imp.deviceTime, at: imp.deviceReceivedAt! };
    this.options.onFeed?.({ type: 'queued', impulse: imp });
    this.log(`Simulated ${imp.channel} at ${imp.deviceTime}`);
    return imp;
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const w of [...this.sleepers]) w();
    if (this.statusTimer) clearInterval(this.statusTimer);
    await this.link?.stop();
    await this.queue?.close();
    await this.numbers?.saved();
    await Promise.all(this.loops);
  }

  /** Tell the ledger this uploader is alive, whether the Timy is connected, and how its clock compares. */
  async checkIn(): Promise<void> {
    if (!this.client) return;
    const now = () => ({ wall: Date.now(), steady: performance.now() });
    const sent = now();
    const r = await this.client.checkIn({
      deviceConnected: this.stats.timyConnected,
      clockOffsetMs: this.stats.clockOffsetMs,
      computerOffsetMs: this.stats.computerOffsetMs,
      queued: this.queue.size,
      software: this.options.software ?? SOFTWARE,
      missed: this.numbers.recent(),
    });
    const back = now();
    this.computerClock.add(sent, back, Date.parse(r.serverTime));
    const first = this.stats.computerOffsetMs === null;
    this.stats.computerOffsetMs = this.computerClock.offsetMs;
    // The ledger can't tell how the device's clock compares until it knows this: don't leave it for 30 s.
    if (first && this.stats.computerOffsetMs !== null) this.nudge();
    if (this.stats.uploaderName !== r.uploader.name) this.log(`Checked in with the ledger as "${r.uploader.name}"`);
    this.stats.uploaderName = r.uploader.name;
    this.stats.lastCheckIn = new Date(back.wall).toISOString();
    this.stats.lastLedgerContact = this.stats.lastCheckIn;
    this.stats.keyRefused = false;
    this.stats.missed = this.numbers.recent();
  }

  /** Check in now, rather than waiting up to 30 s, when something the console shows has changed. */
  private nudge(): void {
    if (this.client && this.running && this.config.CHECKIN_EVERY_SECONDS > 0) void this.checkIn().catch(() => { /* the loop reports failures */ });
  }

  private async checkInLoop(): Promise<void> {
    let failing = '';
    while (this.running) {
      try {
        await this.checkIn();
        failing = '';
      } catch (e) {
        if (e instanceof LedgerError && e.status === 401) this.stats.keyRefused = true;
        const msg = e instanceof LedgerError ? (e.status === 401 ? 'the ledger refused the uploader key (401)' : `HTTP ${e.status}`) : (e as Error).message;
        if (failing !== msg) this.log(`Can't check in with the ledger (${msg})`);
        failing = msg;
      }
      await this.sleep(this.config.CHECKIN_EVERY_SECONDS * 1000);
    }
  }

  statusLine(): string {
    const s = this.stats;
    if (s.pairingCode) return `Waiting for pairing code ${s.pairingCode} to be typed into the console; ${this.queue.size} impulses waiting`;
    const off = s.clockOffsetMs === null ? 'unknown' : `${s.clockOffsetMs >= 0 ? '+' : ''}${(s.clockOffsetMs / 1000).toFixed(3)} s`;
    return `Timy ${s.timyConnected ? 'connected' : 'NOT connected'}, last tick ${s.lastTick ?? 'none'} (Timy - PC ${off}); ` +
      `waiting ${this.queue.size}, delivered ${this.queue.delivered}` +
      (s.conflicts ? `, conflicts ${s.conflicts}` : '') + (s.rejected ? `, rejected ${s.rejected}` : '') +
      (s.lastError ? `; last error: ${s.lastError}` : '');
  }

  private async onLine(l: TimyLine): Promise<void> {
    const now = new Date();
    if (l.kind === 'impulse') {
      const imp = toImpulseInput(l, now);
      await this.queue.append(imp);
      this.stats.queued = this.queue.size;
      this.options.onFeed?.({ type: 'queued', impulse: imp });
      this.stats.lastImpulse = { channel: channelName(l.channel), time: l.time, at: now.toISOString() };
      const gap = this.numbers.see(l.number, now);
      if (gap) {
        this.stats.missed = this.numbers.recent();
        this.log(`Timy impulses ${gapText(gap)} never reached this uploader: they fired while it wasn't running or connected. Find them in the Timy's memory or printout.`);
        this.nudge();
      }
    } else if (l.kind === 'tick') {
      this.stats.lastTick = l.time;
      if (l.official) {
        const [h, m, s] = l.time.split(/[:.]/).map(Number);
        const timy = new Date(now);
        timy.setHours(h!, m!, s!, 0);
        let diff = timy.getTime() - now.getTime();
        if (diff > 43_200_000) diff -= 86_400_000;
        if (diff < -43_200_000) diff += 86_400_000;
        const first = this.stats.clockOffsetMs === null;
        this.stats.clockOffsetMs = diff;
        if (first) this.nudge();
      }
    } else if (l.kind === 'unknown' && l.raw.trim()) {
      this.log(`Unrecognised line from the Timy: ${JSON.stringify(l.raw)}`);
    }
  }

  private lastWakeAt = 0;

  /**
   * Hosted ledgers stop when idle and start again when asked. If the ledger
   * doesn't answer (no connection, or a proxy saying it's unavailable), ask it to
   * start, at most once a minute. Harmless where ledgers never sleep.
   */
  private wakeIfAsleep(e: unknown): void {
    const asleep = !(e instanceof LedgerError) || [502, 503, 504].includes(e.status);
    if (!asleep || Date.now() - this.lastWakeAt < WAKE_EVERY_MS) return;
    if (this.lastWakeAt === 0) this.log('Asking the ledger to start, in case it is asleep');
    this.lastWakeAt = Date.now();
    void new LedgerClient({ baseUrl: this.config.LEDGER_URL }).wake().catch(() => { /* it may not be reachable at all */ });
  }

  private async deliverLoop(): Promise<void> {
    let backoff = 1000;
    while (this.running) {
      await this.queue.waitForEntries(1000);
      if (!this.running) break;
      const batch = this.queue.peek(this.config.BATCH_MAX);
      if (!batch.length || !this.client) continue;
      try {
        const res = await this.client.postImpulses({ impulses: batch });
        for (const r of res.results) {
          const b = batch.find((x) => x.id === r.id);
          if (b?.flags?.includes(TEST_FLAG) && r.status !== 'conflict') this.log(`Test impulse reached the ledger (number ${r.seq ?? '?'} there)`);
          if (r.status === 'conflict') {
            this.stats.conflicts++;
            this.log(`Ledger already has a different impulse with id ${r.id}; keeping ours in rejected.jsonl`);
            await this.keepRejected(batch.find((b) => b.id === r.id), 'conflict');
          }
        }
        await this.queue.ack(batch.length);
        this.options.onFeed?.({ type: 'delivered', results: res.results, at: new Date().toISOString() });
        this.stats.delivered = this.queue.delivered;
        this.stats.queued = this.queue.size;
        this.stats.lastError = null;
        this.stats.lastLedgerContact = new Date().toISOString();
        this.stats.keyRefused = false;
        backoff = 1000;
      } catch (e) {
        if (e instanceof LedgerError && e.status === 400) {
          // The ledger will never accept this batch as it is. Keep it for a person to look at and move on.
          this.stats.rejected += batch.length;
          this.log(`Ledger rejected ${batch.length} impulses as invalid: ${JSON.stringify(e.body)}; kept in rejected.jsonl`);
          for (const b of batch) await this.keepRejected(b, 'invalid');
          await this.queue.ack(batch.length);
          this.options.onFeed?.({ type: 'delivered', results: batch.map((b) => ({ id: b.id, seq: null, status: 'rejected' as const })), at: new Date().toISOString() });
          continue;
        }
        const msg = e instanceof LedgerError
          ? e.status === 401 ? 'the ledger refused the uploader key (401)' : `HTTP ${e.status}`
          : (e as Error).message;
        if (e instanceof LedgerError && e.status === 401) this.stats.keyRefused = true;
        this.wakeIfAsleep(e);
        if (this.stats.lastError !== msg) this.log(`Can't deliver to the ledger (${msg}); retrying`);
        this.stats.lastError = msg;
        await this.sleep(backoff);
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  private async keepRejected(entry: ImpulseInput | undefined, why: string): Promise<void> {
    if (!entry) return;
    await fs.appendFile(path.join(this.config.QUEUE_DIR, 'rejected.jsonl'), JSON.stringify({ why, at: new Date().toISOString(), entry }) + '\n');
  }
}
