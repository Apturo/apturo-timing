import { EventEmitter } from 'node:events';
import { createWriteStream, promises as fs, type WriteStream } from 'node:fs';
import path from 'node:path';
import { DiskQueue } from '@apturo-timing/uploader';
import { type UtilityProcess, utilityProcess } from 'electron';
import type { FromEngine, ToEngine } from '../shared/engine-messages.js';
import type { EngineStats, FeedEntry, UploaderSettings, UploaderView } from '../shared/types.js';
import { assess, type Timing } from './health.js';

const LOG_LINES = 3000;
/** Impulses kept for the live view, per uploader. */
const FEED_MAX = 300;
const p2 = (n: number, w = 2) => String(n).padStart(w, '0');
/** Local time, as people read it: 2026-12-21 14:03:56.032 */
export function stamp(d = new Date()): string {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${p2(d.getMilliseconds(), 3)}`;
}
const LOG_FILE_MAX = 5 * 1024 * 1024;

interface Entry {
  proc: UtilityProcess | null;
  run: UploaderView['run'];
  stats: EngineStats | null;
  startedAt: number | null;
  timyLostSince: number | null;
  queuedSince: number | null;
  restartMs: number;
  restartTimer: NodeJS.Timeout | null;
  /** Resolves when the running process has exited. */
  exited: Promise<void> | null;
  stopping: boolean;
}

export interface ManagerOptions {
  dataDir: string;
  enginePath: string;
  software: string;
  /** Seconds between check-ins. */
  checkInSeconds: number;
}

/**
 * Runs each uploader in its own background process, restarts any that stop
 * unexpectedly, and keeps their logs and latest figures.
 */
export class UploaderManager extends EventEmitter<{ changed: []; log: [string, string]; feed: [string, FeedEntry] }> {
  private readonly entries = new Map<string, Entry>();
  private readonly feeds = new Map<string, FeedEntry[]>();
  private readonly logs = new Map<string, string[]>();
  private readonly files = new Map<string, WriteStream>();
  freeBytes: number | null = null;

  constructor(private readonly opts: ManagerOptions) {
    super();
  }

  queueDir(id: string): string {
    return path.join(this.opts.dataDir, 'uploaders', id);
  }

  logFile(id: string): string {
    return path.join(this.opts.dataDir, 'logs', `${id}.log`);
  }

  private entry(id: string): Entry {
    let e = this.entries.get(id);
    if (!e) {
      e = { proc: null, run: 'stopped', stats: null, startedAt: null, timyLostSince: null, queuedSince: null, restartMs: 1000, restartTimer: null, exited: null, stopping: false };
      this.entries.set(id, e);
    }
    return e;
  }

  /** Add a line to an uploader's log (or the app's, with id "app"). */
  log(id: string, line: string): void {
    const stamped = `${stamp()} ${line}`;
    const lines = this.logs.get(id) ?? [];
    lines.push(stamped);
    if (lines.length > LOG_LINES) lines.splice(0, lines.length - LOG_LINES);
    this.logs.set(id, lines);
    let f = this.files.get(id);
    if (!f) {
      const file = this.logFile(id);
      void fs.mkdir(path.dirname(file), { recursive: true }).catch(() => {});
      // Keep one older file beside the current one.
      void fs.stat(file).then((st) => (st.size > LOG_FILE_MAX ? fs.rename(file, `${file}.1`) : undefined)).catch(() => {});
      f = createWriteStream(file, { flags: 'a' });
      f.on('error', () => {});
      this.files.set(id, f);
    }
    f.write(stamped + '\n');
    this.emit('log', id, stamped);
  }

  /** The latest impulses (oldest first), as the live view shows them. Kept while the app runs. */
  feed(id: string): FeedEntry[] {
    return (this.feeds.get(id) ?? []).map((e) => ({ ...e }));
  }

  private queued(id: string, e: FeedEntry): void {
    const list = this.feeds.get(id) ?? [];
    // A restarted uploader may queue an id again (it can't, but never show it twice).
    if (list.some((x) => x.id === e.id)) return;
    list.push(e);
    if (list.length > FEED_MAX) list.splice(0, list.length - FEED_MAX);
    this.feeds.set(id, list);
    this.emit('feed', id, { ...e });
  }

  private delivered(id: string, results: { id: string; seq: string | null; status: FeedEntry['status'] }[], at: string): void {
    const list = this.feeds.get(id) ?? [];
    for (const r of results) {
      const e = list.find((x) => x.id === r.id);
      if (!e || e.status !== 'waiting') continue;
      e.status = r.status;
      e.seq = r.seq;
      e.deliveredAt = at;
      this.emit('feed', id, { ...e });
    }
  }

  /** Send a test impulse through a running uploader. */
  sendTest(id: string, testId: string): void {
    const proc = this.entries.get(id)?.proc;
    if (!proc) throw new Error('It isn\'t running. Resume it first.');
    const m: ToEngine = { type: 'test', id: testId };
    proc.postMessage(m);
  }

  /** The simulator: a real impulse on `channel` through a running uploader. */
  simulate(id: string, impulseId: string, channel: string): void {
    const proc = this.entries.get(id)?.proc;
    if (!proc) throw new Error('It isn\'t running. Resume it first.');
    const m: ToEngine = { type: 'simulate', id: impulseId, channel };
    proc.postMessage(m);
  }

  /** One uploader's log, or everything with each line labelled by whose it is. */
  logLines(id: string | null, names: Map<string, string> = new Map()): string[] {
    if (id) return [...(this.logs.get(id) ?? [])];
    const all: string[] = [];
    for (const [who, lines] of this.logs) {
      const label = who === 'app' ? '' : `[${names.get(who) ?? who.slice(0, 8)}] `;
      for (const l of lines) all.push(`${l.slice(0, 23)} ${label}${l.slice(24)}`);
    }
    return all.sort();
  }

  /** Start uploading for a set-up, unpaused uploader. Does nothing if it's already running. */
  start(s: UploaderSettings): void {
    if (!s.ledgerUrl || s.paused) return;
    const e = this.entry(s.id);
    if (e.proc || e.restartTimer) return;
    e.stopping = false;
    this.spawn(s, e);
  }

  private spawn(s: UploaderSettings, e: Entry): void {
    e.restartTimer = null;
    e.run = e.run === 'restarting' ? 'restarting' : 'starting';
    const proc = utilityProcess.fork(this.opts.enginePath, [], { serviceName: `Apturo Uploader: ${s.name}`, stdio: 'pipe' });
    e.proc = proc;
    let resolveExit!: () => void;
    e.exited = new Promise((r) => { resolveExit = r; });
    proc.stdout?.on('data', (b: Buffer) => { for (const l of b.toString().split('\n')) if (l.trim()) this.log(s.id, l); });
    proc.stderr?.on('data', (b: Buffer) => { for (const l of b.toString().split('\n')) if (l.trim()) this.log(s.id, l); });
    proc.on('spawn', () => {
      const env: Record<string, string> = {
        LEDGER_URL: s.ledgerUrl!,
        TIMY: s.timy,
        QUEUE_DIR: this.queueDir(s.id),
        UPLOADER_NAME: s.name,
        UPLOADER_DEVICE: 'ALGE Timy',
        TIMY_INIT: s.timyInit,
        TIMY_SYNC_CLOCK: String(s.syncClock),
        CHECKIN_EVERY_SECONDS: String(this.opts.checkInSeconds),
      };
      const m: ToEngine = { type: 'start', env, software: this.opts.software };
      proc.postMessage(m);
      e.startedAt = Date.now();
      e.timyLostSince = Date.now();
    });
    proc.on('message', (m: FromEngine) => {
      if (m.type === 'log') this.log(s.id, m.line);
      else if (m.type === 'queued') this.queued(s.id, { ...m.impulse, test: m.impulse.flags.includes('test'), status: 'waiting', seq: null, deliveredAt: null });
      else if (m.type === 'delivered') this.delivered(s.id, m.results, m.at);
      else if (m.type === 'failed') this.log(s.id, `Couldn't start: ${m.message}`);
      else if (m.type === 'stats') {
        const now = Date.now();
        if (e.run !== 'running') {
          e.run = 'running';
          // Running for a minute means it's healthy again; until then, back off.
          setTimeout(() => { if (e.proc === proc) e.restartMs = 1000; }, 60_000).unref();
        }
        e.timyLostSince = m.stats.timyConnected ? null : (e.timyLostSince ?? now);
        e.queuedSince = m.stats.queued > 0 ? (e.queuedSince ?? now) : null;
        e.stats = m.stats;
        this.emit('changed');
      }
    });
    proc.on('exit', (code) => {
      resolveExit();
      if (e.proc !== proc) return;
      e.proc = null;
      e.exited = null;
      if (e.stopping) {
        e.run = 'stopped';
        e.stats = null;
      } else {
        this.log(s.id, `The uploader stopped unexpectedly (exit code ${code}); starting it again in ${e.restartMs / 1000} s`);
        e.run = 'restarting';
        e.restartTimer = setTimeout(() => this.spawn(s, e), e.restartMs);
        e.restartMs = Math.min(e.restartMs * 2, 30_000);
      }
      this.emit('changed');
    });
    this.emit('changed');
  }

  /** Stop an uploader and wait for it to finish (undelivered impulses stay on disk). */
  async stop(id: string): Promise<void> {
    const e = this.entries.get(id);
    if (!e) return;
    e.stopping = true;
    if (e.restartTimer) { clearTimeout(e.restartTimer); e.restartTimer = null; }
    const proc = e.proc;
    if (proc) {
      const m: ToEngine = { type: 'stop' };
      proc.postMessage(m);
      const exited = e.exited ?? Promise.resolve();
      const killed = await Promise.race([exited.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 8000))]);
      if (killed) { proc.kill(); await exited; }
    }
    e.proc = null;
    e.run = 'stopped';
    e.stats = null;
    e.startedAt = null;
    this.emit('changed');
  }

  async restart(s: UploaderSettings): Promise<void> {
    await this.stop(s.id);
    this.start(s);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.stop(id)));
    for (const f of this.files.values()) f.end();
    this.files.clear();
  }

  isRunning(id: string): boolean {
    const e = this.entries.get(id);
    return !!e && (e.proc !== null || e.restartTimer !== null);
  }

  /** The background process's id, for the automated tests' crash check. */
  pidOf(id: string): number | undefined {
    return this.entries.get(id)?.proc?.pid;
  }

  checkInNow(id: string): void {
    const m: ToEngine = { type: 'checkin' };
    this.entries.get(id)?.proc?.postMessage(m);
  }

  view(s: UploaderSettings): UploaderView {
    const e = this.entry(s.id);
    const t: Timing = {
      now: Date.now(),
      startedAt: e.startedAt,
      timyLostSince: e.timyLostSince,
      queuedSince: e.queuedSince,
      ledgerStaleMs: Math.max(90_000, this.opts.checkInSeconds * 3000),
      freeBytes: this.freeBytes,
    };
    return { settings: s, run: e.run, stats: e.stats, ...assess(s, e.run, e.stats, t) };
  }

  /** Impulses on disk not yet delivered, read from the queue itself when the uploader isn't running. */
  async waiting(id: string): Promise<number> {
    const e = this.entries.get(id);
    if (e?.stats) return e.stats.queued;
    return DiskQueue.waiting(this.queueDir(id));
  }
}
