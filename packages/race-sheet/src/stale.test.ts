import { parseTimeOfDay } from '@apturo-timing/exact-time';
import { describe, expect, it } from 'vitest';
import type { Action, Column, LogEntry } from './actions.js';
import type { SheetImpulse } from './replay.js';
import { staleChange, staleMessage } from './stale.js';

const SRC = 'timy-a';
const ch = (c: string) => ({ uploaderId: SRC, channel: c });
const COLUMNS: Column[] = [
  { id: 'start', name: 'Start', role: 'start', channels: [ch('C0')], hidden: false },
  { id: 'finish', name: 'Finish', role: 'finish', channels: [ch('C5')], hidden: false },
];

class Sheet {
  log: LogEntry[] = [];
  imps: SheetImpulse[] = [];
  seq = 0;
  act(a: Action, actor = 'Ann') { const e = { seq: String(++this.seq), actor, at: '', action: a }; this.log.push(e); return e.seq; }
  fire(channel: string, time: string) {
    const seq = String(++this.seq);
    this.imps.push({ seq, uploaderId: SRC, channel, time: parseTimeOfDay(time), flags: [] });
    return seq;
  }
  get last() { return String(this.seq); }
  /** Would `actor`'s change, made having seen up to `seenSeq`, be refused? */
  check(action: Action | null, seenSeq: string, actor = 'Ann', cells?: { row: string; col: string }[]) {
    return staleChange(this.log, this.imps, action, { seenSeq, mine: (e) => e.actor === actor, cells });
  }
}

/** Three boats started and two finished, all from Ann's set-up. */
function race() {
  const s = new Sheet();
  s.act({ type: 'columns', columns: COLUMNS });
  s.act({ type: 'set.add', setId: 'h', name: 'Heats', rows: ['11', '12', '13'].map((b) => ({ id: 'r' + b, bib: b, name: '', sched: '', label: '' })) });
  s.act({ type: 'live', setId: 'h', afterSeq: s.last });
  const st = ['10:00:00.00', '10:01:00.00', '10:02:00.00'].map((t) => s.fire('C0', t));
  const fin = ['10:01:30.00', '10:02:40.00'].map((t) => s.fire('C5', t));
  return { s, st, fin };
}

describe('stale changes', () => {
  it('lets a change through when nobody else changed anything since', () => {
    const { s, fin } = race();
    s.act({ type: 'pin', seqs: [fin[1]!], row: 'r13' }, 'Ann');
    expect(s.check({ type: 'void', seqs: [fin[1]!] }, '0', 'Ann').changed).toEqual([]);
  });

  it('refuses moving a time someone else moved after you last looked', () => {
    const { s, fin } = race();
    const seen = s.last;
    s.act({ type: 'pin', seqs: [fin[1]!], row: 'r13' }, 'Bob');
    const r = s.check({ type: 'pin', seqs: [fin[1]!], row: 'r11' }, seen);
    expect(r).toEqual({ changed: ["bib 13's Finish (10:02:40.00)"], by: ['Bob'] });
    expect(staleMessage(r)).toBe("Bob changed bib 13's Finish (10:02:40.00) a moment ago. Check it and try again.");
  });

  it('refuses moving a time into a cell someone else just filled', () => {
    const { s, fin } = race();
    const extra = s.fire('C5', '10:03:10.00'); // lands on 13
    const seen = s.last;
    s.act({ type: 'void', seqs: [extra] }, 'Bob');
    s.act({ type: 'pin', seqs: [fin[0]!], row: 'r13' }, 'Bob');
    expect(s.check({ type: 'pin', seqs: [fin[1]!], row: 'r13' }, seen).changed).toContain("bib 13's Finish");
  });

  it('ignores other people\'s changes to other boats, and new impulses', () => {
    const { s, st } = race();
    const seen = s.last;
    s.act({ type: 'row.update', setId: 'h', rowId: 'r11', patch: { name: 'Jo' } }, 'Bob');
    s.fire('C5', '10:03:00.00');
    expect(s.check({ type: 'void', seqs: [st[2]!] }, seen).changed).toEqual([]);
  });

  it('never counts your own changes still on their way', () => {
    const { s, fin } = race();
    const seen = s.last;
    s.act({ type: 'pin', seqs: [fin[1]!], row: 'r13' }, 'Ann');
    expect(s.check({ type: 'void', seqs: [fin[1]!] }, seen, 'Ann').changed).toEqual([]);
  });

  it('refuses a copy (lock) when someone changed that boat\'s times meanwhile', () => {
    const { s, st, fin } = race();
    const seen = s.last;
    s.act({ type: 'void', seqs: [fin[0]!] }, 'Bob');
    const lock: Action = { type: 'rows.lock', setId: 'h', rowIds: ['r11'], copied: true, pins: [{ seqs: [st[0]!], row: 'r11' }, { seqs: [fin[0]!], row: 'r11' }] };
    const r = s.check(lock, seen);
    expect(r.changed).toEqual(["bib 11's Finish (10:01:30.00)"]);
    expect(staleMessage(r, true)).toMatch(/while you were copying, so what you copied may be out of date/);
  });

  it('refuses a boat change when someone else just changed that boat', () => {
    const { s } = race();
    const seen = s.last;
    s.act({ type: 'row.update', setId: 'h', rowId: 'r12', patch: { status: 'DNF' } }, 'Bob');
    expect(s.check({ type: 'row.update', setId: 'h', rowId: 'r12', patch: { bib: '21' } }, seen).changed).toEqual(['bib 12']);
  });

  it('refuses an undo that would overwrite someone else\'s later change', () => {
    const { s, fin } = race();
    const mine = s.act({ type: 'pin', seqs: [fin[1]!], row: 'r13' }, 'Ann');
    const seen = s.last;
    s.act({ type: 'void', seqs: [fin[1]!] }, 'Bob');
    expect(s.check({ type: 'undo', target: mine }, seen).changed).toEqual(["bib 13's Finish (10:02:40.00)"]);
  });

  it('checks the cell a time is being keyed into', () => {
    const { s, fin } = race();
    const seen = s.last;
    s.act({ type: 'pin', seqs: [fin[1]!], row: 'r13' }, 'Bob');
    expect(s.check(null, seen, 'Ann', [{ row: 'r13', col: 'finish' }]).changed).toEqual(["bib 13's Finish"]);
    expect(s.check(null, seen, 'Ann', [{ row: 'r11', col: 'start' }]).changed).toEqual([]);
  });
});

describe('stale key-ins', () => {
  it('counts a time someone else keyed into the cell', () => {
    const { s } = race();
    const seen = s.last;
    const k = String(++s.seq);
    s.imps.push({ seq: k, uploaderId: 'manual', channel: 'hand', time: parseTimeOfDay('10:02:41.00'), flags: ['keyed'], keyed: { setId: 'h', pointId: 'finish' } });
    s.act({ type: 'pin', seqs: [k], row: 'r13' }, 'Bob');
    expect(s.check(null, seen, 'Ann', [{ row: 'r13', col: 'finish' }]).changed).toEqual(["bib 13's Finish"]);
  });
});
