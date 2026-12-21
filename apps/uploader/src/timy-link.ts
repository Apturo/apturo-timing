import { EventEmitter } from 'node:events';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { commands, encodeCommand, LineSplitter, parseLine, type TimyLine } from '@apturo-timing/timy';
import type { TimyAddress } from './config.js';

export interface TimyLinkOptions {
  address: TimyAddress;
  /** Commands to send after each connect. */
  init?: string[];
  syncClock?: boolean;
  log?: (msg: string) => void;
}

/**
 * Keeps a connection to the Timy open, reconnecting with back-off if it
 * drops, and emits each decoded line.
 */
export class TimyLink extends EventEmitter<{ line: [TimyLine]; connected: []; disconnected: []; failed: [string] }> {
  private stream: Duplex | null = null;
  private stopped = false;
  private retryMs = 1000;
  private timer: NodeJS.Timeout | null = null;
  connected = false;

  constructor(private readonly opts: TimyLinkOptions) {
    super();
  }

  start(): void {
    this.stopped = false;
    void this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const s = this.stream;
    this.stream = null;
    if (s) await new Promise<void>((r) => { s.once('close', () => r()); s.destroy(); setTimeout(r, 500); });
  }

  /** Send a command (without the line ending). */
  send(cmd: string): void {
    this.stream?.write(encodeCommand(cmd));
  }

  private log(msg: string): void {
    this.opts.log?.(msg);
  }

  private async open(): Promise<Duplex> {
    const a = this.opts.address;
    if (a.kind === 'tcp') {
      return new Promise((resolve, reject) => {
        const s = net.connect(a.port, a.host);
        s.setKeepAlive(true, 5000);
        s.once('connect', () => { s.off('error', reject); resolve(s); });
        s.once('error', reject);
      });
    }
    let SerialPort: typeof import('serialport').SerialPort;
    try {
      ({ SerialPort } = await import('serialport'));
    } catch {
      throw new Error('Serial support is not installed (the optional "serialport" package is missing)');
    }
    return new Promise((resolve, reject) => {
      const p = new SerialPort({ path: a.path, baudRate: a.baudRate, autoOpen: false });
      p.open((err) => (err ? reject(err) : resolve(p)));
    });
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    let s: Duplex;
    try {
      s = await this.open();
    } catch (e) {
      this.log(`Can't reach the Timy (${(e as Error).message}); retrying in ${this.retryMs / 1000} s`);
      this.emit('failed', (e as Error).message);
      this.retry();
      return;
    }
    if (this.stopped) { s.destroy(); return; }
    this.stream = s;
    this.connected = true;
    this.retryMs = 1000;
    this.log('Connected to the Timy');
    this.emit('connected');

    const split = new LineSplitter();
    s.setEncoding('latin1');
    s.on('data', (chunk: string) => {
      for (const l of split.push(chunk)) this.emit('line', parseLine(l));
    });
    s.on('error', (e) => this.log(`Timy connection error: ${e.message}`));
    s.on('close', () => {
      if (this.stream !== s) return;
      this.stream = null;
      this.connected = false;
      this.emit('disconnected');
      if (!this.stopped) {
        this.log('Lost the Timy connection; reconnecting');
        this.retry();
      }
    });

    for (const c of this.opts.init ?? []) this.send(c);
    if (this.opts.syncClock) {
      const now = new Date();
      this.send(commands.syncDate(now));
      this.send(commands.syncTime(now));
    }
  }

  private retry(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.connect(), this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, 10_000);
  }
}
