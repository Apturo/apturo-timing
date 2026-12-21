import { parseTimeOfDay } from '@apturo-timing/exact-time';
import { describe, expect, it } from 'vitest';
import type { Action, Column, LogEntry } from './actions.js';
import { boatsOnCourse, elapsed, insertBySeq, orderWarnings, replay, type SheetImpulse, Timeline } from './replay.js';
import { foldLog, lastUndoable } from './state.js';
import { moveRowActions } from './move-row.js';
import { nearestTo, probableTime } from './probable.js';
import { newRowsOnly, parseStartList, runLabels } from './start-list.js';

const SRC = 'timy-a';
const ch = (c: string) => ({ uploaderId: SRC, channel: c });
const COLUMNS: Column[] = [
  { id: 'start', name: 'Start', role: 'start', channels: [ch('C0'), ch('C1'), ch('C2')], hidden: false },
  { id: 'split1', name: 'Split 1', role: 'split', channels: [ch('C3')], hidden: false },
  { id: 'finish', name: 'Finish', role: 'finish', channels: [ch('C5'), ch('C6'), ch('C7')], hidden: false },
];

class Sheet {
  log: LogEntry[] = [];
  imps: SheetImpulse[] = [];
  seq = 0;
  act(a: Action, actor = 'op') {
    const e = { seq: String(++this.seq), actor, at: '', action: a };
    this.log.push(e);
    return e;
  }
  timeline = new Timeline();
  /** `recvMs`: when it was received (ms since 1970); leave out for a single-day race. */
  fire(channel: string, time: string, recvMs?: number) {
    const seq = String(++this.seq);
    const tod = parseTimeOfDay(time);
    this.imps.push({ seq, uploaderId: SRC, channel, time: tod, flags: [], ...(recvMs !== undefined ? { at: this.timeline.at(tod.micros, recvMs) } : {}) });
    return seq;
  }
  get last() { return String(this.seq); }
  r(setId = 's1') { return replay(foldLog(this.log), setId, this.imps); }
}

function heats(bibs: string[]) {
  const s = new Sheet();
  s.act({ type: 'columns', columns: COLUMNS });
  s.act({ type: 'set.add', setId: 's1', name: 'Heats', rows: bibs.map((b) => ({ id: 'r' + b, bib: b, name: '', sched: '', label: '' })) });
  s.act({ type: 'live', setId: 's1', afterSeq: s.last });
  return s;
}
const t = (r: ReturnType<Sheet['r']>, row: string, col: string) => r.cell(row, col)?.time.text ?? null;

describe('placing impulses', () => {
  it('puts starts and finishes on boats in order, with overlap on course', () => {
    const s = heats(['11', '12', '13']);
    s.fire('C0', '10:00:00.0000');
    s.fire('C0', '10:01:00.0000');
    s.fire('C5', '10:01:35.1234');
    s.fire('C0', '10:02:00.0000');
    s.fire('C5', '10:02:40.5000');
    const r = s.r();
    expect(t(r, 'r11', 'finish')).toBe('10:01:35.1234');
    expect(t(r, 'r12', 'finish')).toBe('10:02:40.5000');
    expect(t(r, 'r13', 'start')).toBe('10:02:00.0000');
    expect(elapsed(r, 'r11')).toMatchObject({ micros: 95_123_400n });
    expect(r.next.get('finish')).toBe(2);
  });

  it('groups primary, backup and button into one crossing and uses the best', () => {
    const s = heats(['1']);
    s.fire('C1', '10:00:00.0020');
    s.fire('C0', '10:00:00.0010');
    s.fire('C2', '10:00:00.3000');
    const r = s.r();
    expect(r.crossings).toHaveLength(1);
    expect(r.crossings[0]).toMatchObject({ kind: 'primary', time: { text: '10:00:00.0010' } });
  });

  it('falls back to the backup when the primary missed', () => {
    const s = heats(['1']);
    s.fire('C1', '10:00:00.0020');
    s.fire('C2', '10:00:00.3000');
    expect(s.r().crossings[0]).toMatchObject({ kind: 'backup' });
  });

  it('starts a new crossing for a second impulse on the same channel', () => {
    const s = heats(['1', '2']);
    s.fire('C0', '10:00:00.0000');
    s.fire('C0', '10:00:00.5000');
    const r = s.r();
    expect(t(r, 'r2', 'start')).toBe('10:00:00.5000');
  });

  it('voiding a false finish moves later automatic times up', () => {
    const s = heats(['1', '2']);
    s.fire('C0', '10:00:00.0000');
    s.fire('C0', '10:01:00.0000');
    const splash = s.fire('C5', '10:00:30.0000');
    s.fire('C5', '10:01:30.0000');
    s.fire('C5', '10:02:30.0000');
    expect(t(s.r(), 'r1', 'finish')).toBe('10:00:30.0000');
    s.act({ type: 'void', seqs: [splash] });
    const r = s.r();
    expect(t(r, 'r1', 'finish')).toBe('10:01:30.0000');
    expect(t(r, 'r2', 'finish')).toBe('10:02:30.0000');
    expect(r.placement.get(splash)).toEqual({ tray: 'voided' });
  });

  it('a pointer skips a scratched boat, which then shows as DNS', () => {
    const s = heats(['14', '15']);
    s.act({ type: 'pointer', setId: 's1', pt: 'start', row: 'r15', afterSeq: s.last });
    s.fire('C0', '10:00:00.0000');
    const r = s.r();
    expect(t(r, 'r15', 'start')).toBe('10:00:00.0000');
    expect(r.dns.has('r14')).toBe(true);
  });

  it('a finish never goes on a boat that started after it', () => {
    const s = heats(['1']);
    s.fire('C0', '10:00:10.0000');
    const f = s.fire('C5', '10:00:05.0000');
    expect(s.r().placement.get(f)).toEqual({ tray: 'no row waiting' });
  });

  it('the finish marker skips a boat that started after the latest time, like placement does', () => {
    const s = heats(['11', '12', '13']);
    s.fire('C0', '22:00:00.0000');
    s.fire('C0', '08:00:00.0000');
    s.fire('C5', '08:01:30.0000');
    const r = s.r();
    expect(t(r, 'r12', 'finish')).toBe('08:01:30.0000');
    expect(t(r, 'r11', 'finish')).toBeNull();
    expect(r.next.get('finish')).toBe(-1);
    // A boat that has only just started still gets the marker.
    s.fire('C0', '08:02:00.0000');
    expect(s.r().next.get('finish')).toBe(2);
  });

  it('pinning swaps when the operator drags times past each other (overtaking)', () => {
    const s = heats(['1', '2']);
    s.fire('C0', '10:00:00.0000');
    s.fire('C0', '10:01:00.0000');
    const f1 = s.fire('C5', '10:02:00.0000');
    const f2 = s.fire('C5', '10:02:10.0000');
    s.act({ type: 'pin', seqs: [f1], row: 'r2' });
    s.act({ type: 'pin', seqs: [f2], row: 'r1' });
    const r = s.r();
    expect(t(r, 'r1', 'finish')).toBe('10:02:10.0000');
    expect(t(r, 'r2', 'finish')).toBe('10:02:00.0000');
  });

  it('locked rows take no automatic times', () => {
    const s = heats(['1', '2']);
    s.act({ type: 'rows.lock', setId: 's1', rowIds: ['r1'], copied: false, pins: [] });
    s.fire('C0', '10:00:00.0000');
    expect(t(s.r(), 'r2', 'start')).toBe('10:00:00.0000');
  });

  it('stop sends impulses nowhere; make live resumes', () => {
    const s = heats(['1', '2']);
    s.act({ type: 'live', setId: null, afterSeq: s.last });
    s.fire('C0', '10:00:00.0000');
    s.act({ type: 'live', setId: 's1', afterSeq: s.last });
    s.fire('C0', '10:01:00.0000');
    const r = s.r();
    expect(t(r, 'r1', 'start')).toBe('10:01:00.0000');
    expect(r.crossings).toHaveLength(1);
  });

  it('keyed-in hand times go on their own set and column and can be pinned', () => {
    const s = heats(['1']);
    s.fire('C0', '10:00:00.0000');
    s.imps.push({ seq: String(++s.seq), uploaderId: 'manual', channel: 'hand', time: parseTimeOfDay('10:01:40.12'), flags: ['keyed'], keyed: { setId: 's1', pointId: 'finish' } });
    s.act({ type: 'pin', seqs: [s.last], row: 'r1' });
    const r = s.r();
    expect(r.cell('r1', 'finish')).toMatchObject({ kind: 'hand' });
    expect(elapsed(r, 'r1')).toMatchObject({ micros: 100_120_000n, decimals: 4 });
  });

  it('ignores uploaders the event does not use', () => {
    const s = heats(['1']);
    s.act({ type: 'uploaders', uploaderIds: ['other-timy'] });
    s.fire('C0', '10:00:00.0000');
    expect(s.r().crossings).toHaveLength(0);
  });

  it('adds an ignored column for channels nobody has set up', () => {
    const s = heats(['1']);
    s.fire('C9', '10:00:00.0000');
    const r = s.r();
    expect(r.columns.at(-1)).toMatchObject({ name: 'C9', role: 'ignored', auto: true });
  });

  it('flags a missed start and out-of-order times', () => {
    const s = heats(['1']);
    s.act({ type: 'pin', seqs: [s.fire('C3', '10:00:50.0000')], row: 'r1' });
    s.act({ type: 'pin', seqs: [s.fire('C5', '10:00:40.0000')], row: 'r1' });
    const r = s.r();
    const w = orderWarnings(r, r.rows[0]!, r.columns);
    expect(w.get('start')?.kind).toBe('missed');
    expect(w.get('finish')?.kind).toBe('order');
    expect(w.get('split1')?.kind).toBe('order');
  });
});

describe('times past midnight', () => {
  // 2026-12-14 18:00:00 local, as ms since 1970, in a made-up time zone: only differences matter.
  const T0 = Date.UTC(2026, 11, 14, 5, 0, 0);
  const H = 3_600_000;

  it('keeps an overnight run in order and times it across midnight', () => {
    const s = heats(['1', '2']);
    s.fire('C0', '18:00:00.000', T0);
    s.fire('C0', '23:59:30.000', T0 + 6 * H - 30_000);
    s.fire('C5', '00:01:05.000', T0 + 6 * H + 65_000);
    s.fire('C5', '06:30:00.250', T0 + 12.5 * H);
    const r = s.r();
    expect(t(r, 'r1', 'finish')).toBe('00:01:05.000');
    expect(t(r, 'r2', 'finish')).toBe('06:30:00.250');
    expect(elapsed(r, 'r1')).toMatchObject({ micros: 21_665_000_000n });
    expect(elapsed(r, 'r2')).toMatchObject({ micros: 23_430_250_000n });
    expect(r.day(r.cell('r1', 'finish')!)).toBe(1);
    expect(r.day(r.cell('r1', 'start')!)).toBe(0);
    expect(orderWarnings(r, r.rows[1]!, r.columns.filter((c) => c.role !== 'split')).size).toBe(0);
  });

  it('runs over several days', () => {
    const s = heats(['1']);
    s.fire('C0', '09:00:00', T0);
    s.fire('C5', '08:00:00', T0 + 71 * H);
    const r = s.r();
    expect(elapsed(r, 'r1')).toMatchObject({ micros: 71n * 3_600_000_000n });
    expect(r.day(r.cell('r1', 'finish')!)).toBe(3);
  });

  it('ignores a constant gap between the device clock and the computer clock, and late uploads', () => {
    const tl = new Timeline();
    const day = 86_400_000_000n, hms = (h: number, m = 0) => BigInt((h * 3600 + m * 60) * 1e6);
    expect(tl.at(hms(23, 50), T0)).toBe(hms(23, 50));
    // Device 40 min ahead of the computer, and this impulse uploaded 3 hours late.
    expect(tl.at(hms(0, 30), T0 + 4 * H)).toBe(day + hms(0, 30));
    expect(tl.at(hms(23, 55), T0 + 10_000)).toBe(hms(23, 55));
  });
});

describe('the action log', () => {
  it('undo reverses an action, and undoing the undo redoes it', () => {
    const s = heats(['1', '2']);
    s.fire('C0', '10:00:00.0000');
    const v = s.act({ type: 'void', seqs: ['4'] });
    expect(s.r().cell('r1', 'start')).toBeUndefined();
    const u = s.act({ type: 'undo', target: v.seq });
    expect(t(s.r(), 'r1', 'start')).toBe('10:00:00.0000');
    s.act({ type: 'undo', target: u.seq });
    expect(s.r().cell('r1', 'start')).toBeUndefined();
  });

  it('undoes a grouped change in one step', () => {
    const s = heats(['1', '2']);
    s.fire('C0', '10:00:00.0000');
    s.fire('C0', '10:01:00.0000');
    const m = s.act({ type: 'many', actions: [{ type: 'pin', seqs: ['4'], row: 'r2' }, { type: 'pin', seqs: ['5'], row: 'r1' }] });
    expect(t(s.r(), 'r1', 'start')).toBe('10:01:00.0000');
    s.act({ type: 'undo', target: m.seq });
    expect(t(s.r(), 'r1', 'start')).toBe('10:00:00.0000');
  });

  it('finds the last undoable action per person', () => {
    const s = heats(['1']);
    const a = s.act({ type: 'settings', autoHide: true }, 'ann');
    s.act({ type: 'settings', keep: 5 }, 'bob');
    expect(lastUndoable(s.log, 'ann')?.seq).toBe(a.seq);
    s.act({ type: 'undo', target: a.seq }, 'ann');
    expect(lastUndoable(s.log, 'ann')).toBeNull();
    expect(lastUndoable(s.log)?.action.type).toBe('settings');
    s.act({ type: 'live', setId: null, afterSeq: s.last }, 'ann');
    expect(lastUndoable(s.log, 'ann')).toBeNull();
  });

  it("counts your AI assistant's changes as yours when asked", () => {
    const s = heats(['1']);
    const a = s.act({ type: 'settings', keep: 4 }, 'Ann via Claude');
    expect(lastUndoable(s.log, 'Ann')).toBeNull();
    expect(lastUndoable(s.log, (e) => e.actor === 'Ann' || e.actor.startsWith('Ann via '))?.seq).toBe(a.seq);
  });

  it('locked rows ignore edits and removal', () => {
    const s = heats(['1']);
    s.act({ type: 'rows.lock', setId: 's1', rowIds: ['r1'], copied: true, pins: [] });
    s.act({ type: 'row.update', setId: 's1', rowId: 'r1', patch: { bib: '99' } });
    s.act({ type: 'rows.remove', setId: 's1', rowIds: ['r1'] });
    expect(foldLog(s.log).sets[0]!.rows[0]).toMatchObject({ bib: '1', locked: true, copied: true });
  });
});

describe('start lists', () => {
  it('reads bib, start time and label pasted from Excel', () => {
    expect(parseStartList('Bib\tStart\n11\t10:00\n12\t10:01:00\tRerun\n\n13')).toEqual([
      { bib: '11', name: '', sched: '10:00:00', label: '' },
      { bib: '12', name: '', sched: '10:01:00', label: 'Rerun' },
      { bib: '13', name: '', sched: '', label: '' },
    ]);
  });

  it('reads names, with or without a header row', () => {
    expect(parseStartList('11\tJane Smith\t10:00\n12\tSmith, John\t10:01\tR2\n13 Ana de Souza 10:02:00 Rerun\n14 10:03 Kim Lee')).toEqual([
      { bib: '11', name: 'Jane Smith', sched: '10:00:00', label: '' },
      { bib: '12', name: 'Smith, John', sched: '10:01:00', label: 'R2' },
      { bib: '13', name: 'Ana de Souza', sched: '10:02:00', label: 'Rerun' },
      { bib: '14', name: 'Kim Lee', sched: '10:03:00', label: '' },
    ]);
  });

  it('takes columns from a header row, joining name columns and ignoring the rest', () => {
    const text = 'Club\tBib No.\tFirst name\tSurname\tClass\tStart time\n'
      + 'Hutt\t7\tJane\tSmith\tK1W\t9:30\n'
      + 'Hutt\tbad\tNo\tBib\tK1W\t9:31\n'
      + 'Kawau\t8\tTe Ao\tMarino\tC1M\t';
    expect(parseStartList(text)).toEqual([
      { bib: '7', name: 'Jane Smith', sched: '9:30:00', label: '' },
      { bib: '8', name: 'Te Ao Marino', sched: '', label: '' },
    ]);
  });

  it('lets a name be corrected on a locked row, but nothing else', () => {
    const s = heats(['1']);
    s.act({ type: 'rows.lock', setId: 's1', rowIds: ['r1'], copied: true, pins: [] });
    s.act({ type: 'row.update', setId: 's1', rowId: 'r1', patch: { bib: '99', name: 'Jane Smith' } });
    expect(foldLog(s.log).sets[0]!.rows[0]).toMatchObject({ bib: '1', name: 'Jane Smith', locked: true });
  });

  it('skips rows already in the list', () => {
    const s = heats(['11']);
    const rows = foldLog(s.log).sets[0]!.rows;
    expect(newRowsOnly(rows, [{ bib: '11', name: '', sched: '', label: '' }, { bib: '12', name: '', sched: '', label: '' }])).toHaveLength(1);
  });

  it('numbers repeated bibs, skipping labelled rows', () => {
    const rows = ['11', '11', '11', '12'].map((b, i) => ({ id: 'x' + i, bib: b, name: '', sched: '', label: i === 1 ? 'Rerun' : '', status: '' as const, locked: false, copied: false }));
    expect([...runLabels(rows).values()]).toEqual(['run 1', 'Rerun', 'run 2', '']);
  });
});

describe('moving a boat in the start order', () => {
  const move = (s: Sheet, row: string, delta: number) => {
    const acts = moveRowActions(s.log, s.imps, 's1', row, delta);
    s.act(acts.length === 1 ? acts[0]! : { type: 'many', actions: acts as never });
    return acts;
  };

  it('lets a held-up boat go later: the next start goes to the boat behind it', () => {
    const s = heats(['11', '12', '13']);
    s.fire('C0', '10:00:00.0');
    const acts = move(s, 'r12', 1);
    expect(acts).toEqual([{ type: 'row.move', setId: 's1', rowId: 'r12', delta: 1 }]); // no times to keep
    s.fire('C0', '10:01:00.0');
    s.fire('C0', '10:02:00.0');
    const r = s.r();
    expect([t(r, 'r11', 'start'), t(r, 'r13', 'start'), t(r, 'r12', 'start')]).toEqual(['10:00:00.0', '10:01:00.0', '10:02:00.0']);
  });

  it('keeps every time already on the sheet with its boat', () => {
    const s = heats(['11', '12', '13', '30']);
    s.fire('C0', '10:00:00.0');
    s.fire('C0', '10:01:00.0');
    s.fire('C5', '10:01:30.0');
    // Bib 30 dragged to the top, above boats that have started and finished.
    move(s, 'r30', -3);
    const r = s.r();
    expect([t(r, 'r11', 'start'), t(r, 'r12', 'start'), t(r, 'r11', 'finish'), t(r, 'r30', 'start')]).toEqual(['10:00:00.0', '10:01:00.0', '10:01:30.0', null]);
    // The next start goes to the first boat without one, which is now bib 30.
    s.fire('C0', '10:02:00.0');
    expect(t(s.r(), 'r30', 'start')).toBe('10:02:00.0');
  });

  it('is one step: one undo puts the order and the times back', () => {
    const s = heats(['11', '12', '13']);
    s.fire('C0', '10:00:00.0');
    s.fire('C0', '10:01:00.0');
    move(s, 'r13', -2);
    expect(foldLog(s.log).sets[0]!.rows.map((x) => x.bib)).toEqual(['13', '11', '12']);
    s.act({ type: 'undo', target: s.last });
    const r = s.r();
    expect(foldLog(s.log).sets[0]!.rows.map((x) => x.bib)).toEqual(['11', '12', '13']);
    expect([t(r, 'r11', 'start'), t(r, 'r12', 'start'), t(r, 'r13', 'start')]).toEqual(['10:00:00.0', '10:01:00.0', null]);
  });
});

describe('pausing a column', () => {
  it("keeps a paused column's new times off every boat until it's resumed", () => {
    const s = heats(['11', '12', '13']);
    s.fire('C0', '10:00:00.0');
    s.act({ type: 'hold', setId: 's1', pt: 'start', on: true, afterSeq: s.last });
    const spl = s.fire('C0', '10:00:30.0'); // a splash at the start while paused
    s.fire('C5', '10:01:30.0'); // other columns still receive
    let r = s.r();
    expect(r.held.has('start')).toBe(true);
    expect(r.placement.get(spl)).toEqual({ tray: 'paused' });
    expect([t(r, 'r11', 'start'), t(r, 'r12', 'start'), t(r, 'r11', 'finish')]).toEqual(['10:00:00.0', null, '10:01:30.0']);
    expect(r.next.get('start')).toBe(1); // the marker still shows where it will land
    s.act({ type: 'hold', setId: 's1', pt: 'start', on: false, afterSeq: s.last });
    s.fire('C0', '10:01:00.0');
    r = s.r();
    expect(r.held.size).toBe(0);
    expect(t(r, 'r12', 'start')).toBe('10:01:00.0');
    expect(r.placement.get(spl)).toEqual({ tray: 'paused' }); // stays off: Recover time can place it
  });
  it('is undone like anything else', () => {
    const s = heats(['11', '12']);
    const h = s.act({ type: 'hold', setId: 's1', pt: 'start', on: true, afterSeq: s.last });
    s.act({ type: 'undo', target: h.seq });
    s.fire('C0', '10:00:00.0');
    expect(t(s.r(), 'r11', 'start')).toBe('10:00:00.0');
  });
});

describe('probable time, for Recover time', () => {
  it("adds the usual gap from the boat's nearest time", () => {
    const s = heats(['11', '12', '13', '14']);
    s.fire('C0', '10:00:00.0'); s.fire('C3', '10:00:20.0');
    s.fire('C0', '10:01:00.0'); s.fire('C3', '10:01:22.0');
    s.fire('C0', '10:02:00.0'); s.fire('C3', '10:02:21.0');
    s.fire('C0', '10:03:00.0'); // bib 14 started; its split never fired
    const p = probableTime(s.r(), 'r14', 'split1')!;
    expect(p).toMatchObject({ text: '10:03:21.0', from: 'Start', boats: 3 });
    expect(p.gap).toBe(21_000_000n);
  });
  it('works back from a later time, and from the scheduled start when a boat has no times', () => {
    const s = new Sheet();
    s.act({ type: 'columns', columns: COLUMNS });
    s.act({ type: 'set.add', setId: 's1', name: 'Heats', rows: [['11', '10:00:00'], ['12', '10:01:00'], ['13', '10:02:00']].map(([b, t0]) => ({ id: 'r' + b, bib: b!, name: '', sched: t0!, label: '' })) });
    s.act({ type: 'live', setId: 's1', afterSeq: s.last });
    s.fire('C0', '10:00:02.0'); s.fire('C0', '10:01:04.0');
    expect(probableTime(s.r(), 'r13', 'start')).toMatchObject({ text: '10:02:03.0', from: 'scheduled start', boats: 2 });
    expect(probableTime(s.r(), 'r11', 'finish')).toBeNull(); // nobody has finished: nothing to go on
    // The nearest crossing to it.
    const r = s.r();
    expect(nearestTo(probableTime(r, 'r13', 'start')!, r.crossings)?.time.text).toBe('10:01:04.0');
  });
});

describe('clearing a cell (× on a time)', () => {
  const race = () => {
    const s = heats(['11', '12', '13', '14']);
    s.fire('C0', '10:00:00.0'); s.fire('C0', '10:01:00.0'); s.fire('C0', '10:02:00.0');
    const f11 = s.fire('C5', '10:01:30.0'), f12 = s.fire('C5', '10:02:31.0'), f13 = s.fire('C5', '10:03:32.0');
    return { s, f11, f12, f13 };
  };
  const finishes = (s: Sheet) => ['r11', 'r12', 'r13'].map((r) => t(s.r(), r, 'finish'));

  it('leaves the cell empty and every other time where it is', () => {
    const { s, f12 } = race();
    s.act({ type: 'many', actions: [{ type: 'void', seqs: [f12] }, { type: 'cell.clear', setId: 's1', row: 'r12', pt: 'finish', on: true }] });
    expect(finishes(s)).toEqual(['10:01:30.0', null, '10:03:32.0']);
    expect(s.r().cleared('r12', 'finish')).toBe(true);
    // The next finish doesn't drop into the cleared cell either.
    s.fire('C0', '10:03:00.0'); s.fire('C5', '10:04:33.0');
    expect([t(s.r(), 'r12', 'finish'), t(s.r(), 'r14', 'finish')]).toEqual([null, '10:04:33.0']);
  });
  it('is different from a false-time void, where later times move up', () => {
    const { s, f12 } = race();
    s.act({ type: 'void', seqs: [f12] });
    expect(finishes(s)).toEqual(['10:01:30.0', '10:03:32.0', null]);
  });
  it('takes a time keyed in or dragged there, and a cleared start is not DNS', () => {
    const { s } = race();
    const st12 = s.r().cell('r12', 'start')!.key;
    s.act({ type: 'many', actions: [{ type: 'void', seqs: [st12] }, { type: 'cell.clear', setId: 's1', row: 'r12', pt: 'start', on: true }] });
    let r = s.r();
    expect([t(r, 'r12', 'start'), t(r, 'r13', 'start')]).toEqual([null, '10:02:00.0']);
    expect(r.dns.has('r12')).toBe(false);
    const k = s.fire('C0', '10:01:00.5');
    s.act({ type: 'pin', seqs: [k], row: 'r12' });
    r = s.r();
    expect(t(r, 'r12', 'start')).toBe('10:01:00.5');
  });
});

describe('action ids', () => {
  it('takes the ids the console makes, and refuses anything that could break out of the page', async () => {
    const { Action, chanKey } = await import('./index.js');
    const uuid = '59b46f36-fc3a-4ac2-a440-34e18c4afc2b';
    expect(Action.safeParse({ type: 'choose', key: '5073', channel: chanKey({ uploaderId: uuid, channel: 'C6' }) }).success).toBe(true);
    expect(Action.safeParse({ type: 'pin', seqs: ['1'], row: uuid }).success).toBe(true);
    expect(Action.safeParse({ type: 'set.add', setId: uuid, name: 'Heats', rows: [{ id: 'r11', bib: '11' }] }).success).toBe(true);
    expect(Action.safeParse({ type: 'set.add', setId: '"><svg onload=x>', name: 'x', rows: [] }).success).toBe(false);
    expect(Action.safeParse({ type: 'pin', seqs: ['1'], row: 'a"b' }).success).toBe(false);
    expect(Action.safeParse({ type: 'choose', key: '1', channel: '<b>/C1' }).success).toBe(false);
  });
});

describe('columns the sheet makes by itself', () => {
  it('can be saved: hiding one sends every column, and the ledger takes their ids', async () => {
    const { Action, effectiveColumns, channelColumnId } = await import('./index.js');
    const uuid = '59b46f36-fc3a-4ac2-a440-34e18c4afc2b';
    const s = new Sheet();
    s.imps.push({ seq: '1', uploaderId: uuid, channel: 'C3', time: parseTimeOfDay('10:00:00.1234'), flags: [] });
    s.imps.push({ seq: '2', uploaderId: uuid, channel: 'TEST', time: parseTimeOfDay('10:00:01.000'), flags: ['test'] });
    const cols = effectiveColumns(foldLog(s.log), s.imps).map(({ auto: _a, ...c }) => c);
    expect(cols.length).toBeGreaterThan(0);
    cols[0]!.hidden = true;
    expect(Action.safeParse({ type: 'columns', columns: cols }).success).toBe(true);
    // One column per channel's ids too, and a channel key too long for the rule still fits.
    expect(Action.safeParse({ type: 'columns', columns: [{ id: channelColumnId('ch', { uploaderId: uuid, channel: 'C0' }), name: 'C0', role: 'start', channels: [{ uploaderId: uuid, channel: 'C0' }], hidden: false }] }).success).toBe(true);
    const long = channelColumnId('auto', { uploaderId: 'u'.repeat(64), channel: 'C'.repeat(64) });
    expect(long).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(long).not.toBe(channelColumnId('auto', { uploaderId: 'v'.repeat(64), channel: 'C'.repeat(64) }));
    // The same channel always gets the same id.
    expect(channelColumnId('auto', { uploaderId: uuid, channel: 'C3' })).toBe(channelColumnId('auto', { uploaderId: uuid, channel: 'C3' }));
  });
});

describe('logs from before uploaders were called that', () => {
  it('reads sourceId and the "sources" action as uploaders', async () => {
    const { Action, foldLog } = await import('./index.js');
    const cols = Action.parse({ type: 'columns', columns: [{ id: 'start', name: 'Start', role: 'start', channels: [{ sourceId: 'abc', channel: 'C0' }] }] });
    const ups = Action.parse({ type: 'sources', sourceIds: ['abc'] });
    expect(ups).toEqual({ type: 'uploaders', uploaderIds: ['abc'] });
    const st = foldLog([{ seq: '1', actor: '', at: '', action: cols }, { seq: '2', actor: '', at: '', action: ups }]);
    expect(st.columns![0]!.channels).toEqual([{ uploaderId: 'abc', channel: 'C0' }]);
    expect(st.uploaders).toEqual(['abc']);
    expect(Action.parse({ type: 'many', actions: [{ type: 'sources', sourceIds: [] }] })).toEqual({ type: 'many', actions: [{ type: 'uploaders', uploaderIds: [] }] });
  });
});

describe('swapping an uploader', () => {
  it("keeps the failed uploader's earlier times, takes the spare's from then on, and undoes cleanly", () => {
    const s = heats(['1', '2']);
    s.fire('C0', '10:00:00.0000');
    s.fire('C5', '10:01:30.0000');
    const swap = s.act({ type: 'swap', from: SRC, to: 'spare', afterSeq: s.last });
    s.fire('C0', '10:01:00.0000'); // the failed one firing again: not used
    s.imps.push({ seq: String(++s.seq), uploaderId: 'spare', channel: 'C0', time: parseTimeOfDay('10:01:00.5000'), flags: [] });
    s.imps.push({ seq: String(++s.seq), uploaderId: 'spare', channel: 'C5', time: parseTimeOfDay('10:02:40.0000'), flags: [] });
    const st = foldLog(s.log);
    expect(st.uploaders).toEqual(['spare']);
    expect(st.columns!.find((c) => c.id === 'start')!.channels[0]).toEqual({ uploaderId: 'spare', channel: 'C0' });
    let r = s.r();
    expect(t(r, 'r1', 'start')).toBe('10:00:00.0000');
    expect(t(r, 'r1', 'finish')).toBe('10:01:30.0000');
    expect(t(r, 'r2', 'start')).toBe('10:01:00.5000');
    expect(t(r, 'r2', 'finish')).toBe('10:02:40.0000');
    // Undo: the old uploader is back, and the spare's times are no longer the event's.
    s.act({ type: 'undo', target: swap.seq });
    r = s.r();
    expect(foldLog(s.log).uploaders).toEqual([]);
    expect(t(r, 'r2', 'start')).toBe('10:01:00.0000');
  });
});

describe('insertBySeq', () => {
  const seqs = (l: { seq: string }[]) => l.map((x) => x.seq);

  it('appends in-order arrivals and places late ones by seq', () => {
    const l: { seq: string }[] = [];
    for (const s of ['1', '2', '5', '9']) insertBySeq(l, { seq: s });
    insertBySeq(l, { seq: '7' });
    insertBySeq(l, { seq: '0' });
    insertBySeq(l, { seq: '10' });
    expect(seqs(l)).toEqual(['0', '1', '2', '5', '7', '9', '10']);
  });

  it('orders by number, not text, for seqs of different lengths', () => {
    const l = [{ seq: '9' }, { seq: '100' }];
    insertBySeq(l, { seq: '20' });
    expect(seqs(l)).toEqual(['9', '20', '100']);
  });

  it('loads a hundred thousand impulses quickly', () => {
    const l: { seq: string }[] = [];
    const t0 = performance.now();
    for (let i = 1; i <= 100_000; i++) insertBySeq(l, { seq: String(i) });
    expect(l).toHaveLength(100_000);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe('boats on course when a set goes live', () => {
  function before(fire: (s: Sheet) => void) {
    const s = new Sheet();
    s.act({ type: 'columns', columns: COLUMNS });
    s.act({ type: 'set.add', setId: 's1', name: 'Heats', rows: [{ id: 'r1', bib: '1', name: '', sched: '', label: '' }] });
    fire(s);
    return s;
  }
  const starts = (s: Sheet) => boatsOnCourse(foldLog(s.log), s.imps).map((g) => g.time.text);

  it('finds the starts with no finish yet', () => {
    const s = before((x) => {
      x.fire('C0', '09:00:00.0000'); // a beam test long before: too old to count
      x.fire('C0', '10:00:00.0000'); x.fire('C5', '10:01:30.0000');
      x.fire('C0', '10:01:00.0000');
      x.fire('C0', '10:02:00.0000');
      x.fire('C5', '10:02:40.0000');
      x.fire('C0', '10:03:00.0000');
    });
    expect(starts(s)).toEqual([]); // nothing is live yet
    s.act({ type: 'live', setId: 's1', afterSeq: s.last });
    expect(starts(s)).toEqual(['10:02:00.0000', '10:03:00.0000']);
  });

  it('counts a crossing once, backup and button included, and ignores voided starts', () => {
    const s = before((x) => {
      x.fire('C0', '10:00:00.0000'); x.fire('C1', '10:00:00.0010'); x.fire('C2', '10:00:00.2000');
      const splash = x.fire('C0', '10:00:30.0000');
      x.act({ type: 'void', seqs: [splash] });
    });
    s.act({ type: 'live', setId: 's1', afterSeq: s.last });
    expect(starts(s)).toEqual(['10:00:00.0000']);
  });

  it('is not thrown by a burst of stray starts long before', () => {
    const s = before((x) => {
      for (let i = 0; i < 20; i++) x.fire('C0', `09:50:00.${String(i).padStart(4, '0')}`);
      for (let m = 0; m < 10; m++) { x.fire('C0', `10:0${m}:00.0000`); x.fire('C5', `10:0${m}:50.0000`); }
      x.fire('C0', '10:10:00.0000');
    });
    s.act({ type: 'live', setId: 's1', afterSeq: s.last });
    expect(starts(s)).toEqual(['10:10:00.0000']);
  });

  it('is empty when every boat has finished, and once stopped', () => {
    const s = before((x) => { x.fire('C0', '10:00:00.0000'); x.fire('C5', '10:01:30.0000'); });
    s.act({ type: 'live', setId: 's1', afterSeq: s.last });
    expect(starts(s)).toEqual([]);
    const t2 = before((x) => x.fire('C0', '10:00:00.0000'));
    t2.act({ type: 'live', setId: null, afterSeq: t2.last });
    expect(starts(t2)).toEqual([]);
  });
});
