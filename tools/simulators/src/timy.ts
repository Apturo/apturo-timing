import { EventEmitter } from 'node:events';
import net from 'node:net';
import { encodeCommand, formatImpulseLine, formatTick, LineSplitter } from '@apturo-timing/timy';
import { seededRandom } from './random.js';

/**
 * A pretend ALGE Timy on a TCP port, as if reached through a serial-to-
 * Ethernet adapter. It sends clock ticks and impulse lines in the Timy's
 * layout, accepts the Timy's commands, and can run a simulated race with the
 * usual faults: missed beams, splashes and false finishes.
 *
 * Wiring defaults to the race sheet's placeholder: start C0 primary, C1
 * backup, C2 button; split 1 C3; split 2 C4; finish C5 primary, C6 backup,
 * C7 button.
 *
 * Besides the Timy's own commands it understands two for testing, which a
 * real Timy would ignore: SIMFIRE<channel> fires a channel now, and SIMBOAT
 * sends one boat down the course.
 */

export interface Wiring {
  start: number[];
  splits: number[][];
  finish: number[];
}
export const SHED_WIRING: Wiring = { start: [0, 1, 2], splits: [[3], [4]], finish: [5, 6, 7] };

export interface Faults {
  /** Chance a primary beam misses a boat. */
  missPrimary: number;
  missBackup: number;
  missButton: number;
  missSplit: number;
  /** Chance of a stray impulse on the finish primary (a splash or bird) during a run. */
  splash: number;
}
export const DEFAULT_FAULTS: Faults = { missPrimary: 0.06, missBackup: 0.06, missButton: 0.2, missSplit: 0.05, splash: 0.08 };
export const NO_FAULTS: Faults = { missPrimary: 0, missBackup: 0, missButton: 0, missSplit: 0, splash: 0 };

export interface TimySimulatorOptions {
  port?: number;
  host?: string;
  /** Send a clock tick every second. */
  ticks?: boolean;
  wiring?: Wiring;
  faults?: Faults;
  seed?: number;
  /** Decimal places on impulse times (the Timy gives up to 4). */
  decimals?: number;
  /** Start a boat every this many seconds; 0 for no automatic race. */
  boatEverySeconds?: number;
  /** Run time range in seconds. */
  runSeconds?: [number, number];
}

export interface SimulatedImpulse {
  number: number;
  channel: number;
  time: string;
  line: string;
}

const p2 = (n: number) => String(n).padStart(2, '0');

export class TimySimulator extends EventEmitter<{
  line: [string];
  command: [string];
  impulse: [SimulatedImpulse];
  listening: [number];
}> {
  private server: net.Server | null = null;
  private readonly clients = new Set<net.Socket>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private tickTimer: NodeJS.Timeout | null = null;
  private boatTimer: NodeJS.Timeout | null = null;
  /** Timy clock = PC clock + offset (changed by SYNM). */
  private offsetMs = 0;
  private nextNumber = 1;
  private readonly rand: () => number;
  readonly memory: SimulatedImpulse[] = [];
  readonly commandsReceived: string[] = [];

  constructor(private readonly opts: TimySimulatorOptions = {}) {
    super();
    this.rand = seededRandom(opts.seed ?? Date.now());
  }

  get wiring(): Wiring { return this.opts.wiring ?? SHED_WIRING; }
  get faults(): Faults { return this.opts.faults ?? DEFAULT_FAULTS; }

  /** Start listening. Resolves with the port. */
  async start(): Promise<number> {
    const server = net.createServer((sock) => this.accept(sock));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.opts.port ?? 0, this.opts.host ?? '127.0.0.1', () => resolve());
    });
    const port = (server.address() as net.AddressInfo).port;
    if (this.opts.ticks ?? true) this.scheduleTick();
    const every = this.opts.boatEverySeconds ?? 0;
    if (every > 0) {
      this.boat();
      this.boatTimer = setInterval(() => this.boat(), every * 1000);
    }
    this.emit('listening', port);
    return port;
  }

  async stop(): Promise<void> {
    if (this.tickTimer) clearTimeout(this.tickTimer);
    if (this.boatTimer) clearInterval(this.boatTimer);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const c of this.clients) c.destroy();
    this.clients.clear();
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
  }

  /** Drop every connection, as if the cable were pulled. Clients may reconnect. */
  disconnectAll(): void {
    for (const c of this.clients) c.destroy();
    this.clients.clear();
  }

  /** The Timy's current time of day. */
  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }

  /** Fire a channel now (or at a given Timy time). Returns the impulse sent. */
  fire(channel: number, at: Date = this.now()): SimulatedImpulse {
    const decimals = this.opts.decimals ?? 4;
    const ms = at.getMilliseconds();
    // Sub-millisecond digits from the random generator, so times look like a real 1/10000 s clock.
    const frac = (String(ms).padStart(3, '0') + String(Math.floor(this.rand() * 1000)).padStart(3, '0')).slice(0, decimals);
    const time = `${p2(at.getHours())}:${p2(at.getMinutes())}:${p2(at.getSeconds())}${decimals ? '.' + frac : ''}`;
    const imp: SimulatedImpulse = { number: this.nextNumber++, channel, time, line: '' };
    imp.line = formatImpulseLine({ number: imp.number, channel, time });
    this.memory.push(imp);
    this.send(imp.line);
    this.emit('impulse', imp);
    return imp;
  }

  /** Send one boat down the course: start, splits and finish, with random faults. */
  boat(): void {
    const r = this.rand, f = this.faults, w = this.wiring;
    const [lo, hi] = this.opts.runSeconds ?? [85, 130];
    const run = lo + r() * (hi - lo);
    this.crossing(w.start, 0);
    w.splits.forEach((chs, i) => {
      if (r() >= f.missSplit) this.crossing(chs, (run * (i + 1)) / (w.splits.length + 1));
    });
    this.crossing(w.finish, run);
    if (r() < f.splash) this.later(run * (0.3 + 0.5 * r()), () => this.fire(w.finish[0]!));
  }

  /** One crossing of a timing point: primary, then backup a few ms later, then the button. */
  private crossing(chs: number[], afterSeconds: number): void {
    const r = this.rand, f = this.faults;
    const [primary, backup, button] = chs;
    const base = afterSeconds * 1000;
    if (primary !== undefined && !(chs.length > 1 && r() < f.missPrimary)) this.later(base, () => this.fire(primary));
    if (backup !== undefined && r() >= f.missBackup) this.later(base + 1 + r() * 4, () => this.fire(backup));
    if (button !== undefined && r() >= f.missButton) this.later(base + 150 + r() * 350, () => this.fire(button));
  }

  private later(ms: number, fn: () => void): void {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, Math.max(0, ms));
    this.timers.add(t);
  }

  private scheduleTick(): void {
    const wait = 1000 - (this.now().getMilliseconds() % 1000);
    this.tickTimer = setTimeout(() => {
      const d = this.now();
      this.send(formatTick(`${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`));
      this.scheduleTick();
    }, wait);
  }

  private send(line: string): void {
    const data = encodeCommand(line);
    for (const c of this.clients) c.write(data);
    this.emit('line', line);
  }

  private accept(sock: net.Socket): void {
    this.clients.add(sock);
    const split = new LineSplitter();
    sock.setEncoding('latin1');
    sock.on('data', (chunk: string) => split.push(chunk).forEach((l) => this.command(l.trim())));
    sock.on('close', () => this.clients.delete(sock));
    sock.on('error', () => this.clients.delete(sock));
  }

  private command(cmd: string): void {
    if (!cmd) return;
    this.commandsReceived.push(cmd);
    this.emit('command', cmd);
    let m: RegExpExecArray | null;
    if (cmd === 'CLR') {
      this.memory.length = 0;
      this.nextNumber = 1;
    } else if ((m = /^SYNM(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(cmd))) {
      const now = new Date();
      const want = new Date(now);
      want.setHours(Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4].padEnd(3, '0').slice(0, 3)) : 0);
      this.offsetMs = want.getTime() - now.getTime();
    } else if ((m = /^SIMFIRE(\d)$/.exec(cmd))) {
      this.fire(Number(m[1]));
    } else if (cmd === 'SIMBOAT') {
      this.boat();
    }
    // CHK, EMU, DTC, SYND and DTP are accepted and otherwise ignored.
  }
}
