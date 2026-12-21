/**
 * The ALGE Timy's PC protocol: text lines ending in a carriage return.
 *
 * These formats are working notes that have not yet been checked against
 * ALGE's documentation or a real Timy, so the decoder is deliberately
 * tolerant: anything it doesn't recognise comes back as `unknown` with the
 * raw line, and callers should keep raw lines for audit.
 */

export type ImpulseStatus = 'ok' | 'cleared' | 'invalid' | 'other';

export type TimyLine =
  | {
      kind: 'tick';
      /** Time of day as sent, e.g. "17:05:07.0". */
      time: string;
      /** A whole second of official time of day (the first decimal is 0). */
      official: boolean;
      raw: string;
    }
  | {
      kind: 'impulse';
      status: ImpulseStatus;
      /** The status character as sent: ' ' normal, 'c' cleared, '?' invalid, others unknown. */
      statusChar: string;
      /** The Timy's impulse number. It restarts when the memory is cleared. */
      number: number;
      /** Channel number, e.g. 0 for C0. */
      channel: number;
      /** Entered by hand on the Timy rather than by a sensor. */
      manual: boolean;
      /** Time of day exactly as sent, e.g. "17:05:07.6410". */
      time: string;
      /** Whatever follows the time on the line. */
      rest: string;
      raw: string;
    }
  | { kind: 'bib'; bib: number; raw: string }
  | { kind: 'unknown'; raw: string };

const TICK_RE = /^(\d{2}:\d{2}:\d{2}\.\d+)$/;
//                status number      C channel manual   time of day
const IMPULSE_RE = /^(.)(\d{4}) C(\d)([M ]) ?\s*(\d{1,2}:\d{2}:\d{2}(?:\.\d{1,6})?)(.*)$/;
const BIB_RE = /^n(\d{1,5})$/;

const STATUS: Record<string, ImpulseStatus> = { ' ': 'ok', c: 'cleared', '?': 'invalid' };

/** Decode one line (without its line ending). */
export function parseLine(input: string): TimyLine {
  const raw = input;
  const line = input.replace(/[\r\n]+$/, '');
  let m = TICK_RE.exec(line);
  if (m) return { kind: 'tick', time: m[1]!, official: line[9] === '0', raw };
  m = IMPULSE_RE.exec(line);
  if (m) {
    const statusChar = m[1]!;
    return {
      kind: 'impulse',
      status: STATUS[statusChar] ?? 'other',
      statusChar,
      number: Number(m[2]),
      channel: Number(m[3]),
      manual: m[4] === 'M',
      time: m[5]!,
      rest: m[6]!,
      raw,
    };
  }
  m = BIB_RE.exec(line);
  if (m) return { kind: 'bib', bib: Number(m[1]), raw };
  return { kind: 'unknown', raw };
}

/** Ledger flags for an impulse: manual, cleared, invalid, or status-x for an unrecognised status. */
export function impulseFlags(i: Extract<TimyLine, { kind: 'impulse' }>): string[] {
  const flags: string[] = [];
  if (i.manual) flags.push('manual');
  if (i.status === 'cleared') flags.push('cleared');
  else if (i.status === 'invalid') flags.push('invalid');
  else if (i.status === 'other') {
    const c = i.statusChar.toLowerCase();
    flags.push(/^[a-z0-9]$/.test(c) ? `status-${c}` : 'status-other');
  }
  return flags;
}

/** Channel name as used in the ledger, e.g. "C0". */
export const channelName = (channel: number): string => `C${channel}`;

/** Splits a byte stream into lines on CR, LF or CRLF. Empty lines are dropped. */
export class LineSplitter {
  private buf = '';

  /** Feed a chunk; returns the complete lines it finished. */
  push(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split(/\r\n|\r|\n/);
    this.buf = parts.pop() ?? '';
    return parts.filter((p) => p.length > 0);
  }

  /** Whatever is left without a line ending. */
  flush(): string | null {
    const rest = this.buf;
    this.buf = '';
    return rest.length ? rest : null;
  }
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** Commands for the Timy, without the trailing carriage return (see encodeCommand). */
export const commands = {
  checksumOn: () => 'CHK1',
  checksumOff: () => 'CHK0',
  emulation: () => 'EMU1',
  /** Delay time for a channel in seconds, e.g. delay(0, 0.2) => "DTC000.20". */
  delay: (channel: number, seconds: number) => `DTC${channel}${seconds.toFixed(2).padStart(5, '0')}`,
  clear: () => 'CLR',
  /** Date part of a clock sync. */
  syncDate: (d: Date) => `SYND${p2(d.getFullYear() % 100)}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`,
  /** Time part of a clock sync: "SYNMHH:MM:SS.0000". */
  syncTime: (d: Date) => `SYNM${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.0000`,
  print: (text: string) => `DTP${text.replace(/[\r\n]/g, ' ')}`,
} as const;

export const encodeCommand = (cmd: string): string => `${cmd}\r`;

/** Build an impulse line in the Timy's layout. Used by the simulator and tests. */
export function formatImpulseLine(i: {
  number: number; channel: number; time: string; manual?: boolean; statusChar?: string; rest?: string;
}): string {
  const status = i.statusChar ?? ' ';
  const num = String(i.number % 10000).padStart(4, '0');
  return `${status}${num} C${i.channel}${i.manual ? 'M' : ' '} ${i.time}${i.rest ?? ' 00'}`;
}

/** A clock tick line, e.g. formatTick("17:05:07") => "17:05:07.0". */
export const formatTick = (hhmmss: string, tenth = 0): string => `${hhmmss}.${tenth}`;
