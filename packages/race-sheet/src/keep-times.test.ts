import { parseTimeOfDay } from '@apturo-timing/exact-time';
import { describe, expect, it } from 'vitest';
import type { Action, Column, LogEntry } from './actions.js';
import { keepTimes, movedMessage } from './keep-times.js';
import { replay, type SheetImpulse } from './replay.js';
import { foldLog, lastUndoable } from './state.js';

const ch = (c: string) => ({ uploaderId: 'timy', channel: c });
const COLUMNS: Column[] = [
  { id: 'start', name: 'Start', role: 'start', channels: [ch('C0')], hidden: false },
  { id: 'finish', name: 'Finish', role: 'finish', channels: [ch('C5')], hidden: false },
];

/** A race sheet whose every change goes through keepTimes, as the ledger does. */
class Sheet {
  log: LogEntry[] = [];
  imps: SheetImpulse[] = [];
  seq = 0;
  raw(a: Action) { this.log.push({ seq: String(++this.seq), actor: 'op', at: '', action: a }); }
  act(a: Action) {
    const { action, moved } = keepTimes(this.log, this.imps, a);
    if (moved.length) throw new Error(movedMessage(a, moved));
    this.raw(action);
    return action;
  }
  fire(channel: string, time: string) {
    const seq = String(++this.seq);
    this.imps.push({ seq, uploaderId: 'timy', channel, time: parseTimeOfDay(time), flags: [] });
    return seq;
  }
  undo() { this.act({ type: 'undo', target: lastUndoable(this.log)!.seq }); }
  r() { return replay(foldLog(this.log), 's1', this.imps); }
  /** Start/finish per bib, e.g. "1 10:00:00/10:01:30". */
  get sheet() {
    const R = this.r();
    return R.rows.map((r) => `${r.bib} ${R.cell(r.id, 'start')?.time.text ?? '--'}/${R.cell(r.id, 'finish')?.time.text ?? '--'}`);
  }
}

/** Bibs 1 to 4; 1, 2 and 3 have started and finished, a minute apart. */
function raced() {
  const s = new Sheet();
  s.raw({ type: 'columns', columns: COLUMNS });
  s.raw({ type: 'set.add', setId: 's1', name: 'Heats', rows: ['1', '2', '3', '4'].map((b) => ({ id: 'r' + b, bib: b, name: '', sched: '', label: '' })) });
  s.raw({ type: 'live', setId: 's1', afterSeq: String(s.seq) });
  s.fire('C0', '10:00:00'); s.fire('C0', '10:01:00'); s.fire('C5', '10:01:30');
  s.fire('C0', '10:02:00'); s.fire('C5', '10:02:40'); s.fire('C5', '10:03:35');
  return s;
}
const AS_RACED = ['1 10:00:00/10:01:30', '2 10:01:00/10:02:40', '3 10:02:00/10:03:35', '4 --/--'];

describe('every time stays where it landed', () => {
  it('marking a boat DNS or DNF keeps its times, and every other boat keeps theirs', () => {
    const s = raced();
    s.act({ type: 'row.update', setId: 's1', rowId: 'r2', patch: { status: 'DNS' } });
    expect(s.sheet).toEqual(AS_RACED);
    s.act({ type: 'row.update', setId: 's1', rowId: 'r2', patch: { status: '' } });
    expect(s.sheet).toEqual(AS_RACED);
  });

  it("clearing a start leaves the boat's finish where it is", () => {
    const s = raced();
    const st2 = s.r().cell('r2', 'start')!.imps.map((m) => m.seq);
    s.act({ type: 'many', actions: [{ type: 'void', seqs: st2 }, { type: 'cell.clear', setId: 's1', row: 'r2', pt: 'start', on: true }] });
    expect(s.sheet).toEqual(['1 10:00:00/10:01:30', '2 --/10:02:40', '3 10:02:00/10:03:35', '4 --/--']);
  });

  it('a false time is voided and nothing else moves; the boat can still take its real time', () => {
    const s = raced();
    s.fire('C0', '10:03:00'); // bib 4 starts
    const f3 = s.r().cell('r3', 'finish')!.imps.map((m) => m.seq);
    s.act({ type: 'void', seqs: f3 });
    expect(s.sheet).toEqual(['1 10:00:00/10:01:30', '2 10:01:00/10:02:40', '3 10:02:00/--', '4 10:03:00/--']);
    s.fire('C5', '10:03:50');
    expect(s.sheet.at(2)).toBe('3 10:02:00/10:03:50');
    // And the next start still goes after the last one, not back into an empty cell.
    s.fire('C0', '10:04:00');
    expect(s.r().cell('r4', 'start')!.time.text).toBe('10:03:00');
  });

  it('refuses to remove a boat with times, and says why', () => {
    const s = raced();
    expect(() => s.act({ type: 'rows.remove', setId: 's1', rowIds: ['r2'] })).toThrow(/Bib 2 has times on the sheet/);
    s.act({ type: 'rows.remove', setId: 's1', rowIds: ['r4'] });
    expect(s.sheet).toEqual(AS_RACED.slice(0, 3));
  });

  it('inserting a boat above boats with times keeps their times', () => {
    const s = raced();
    s.act({ type: 'rows.add', setId: 's1', at: 1, rows: [{ id: 'r9', bib: '9', name: '', sched: '', label: '' }] });
    expect(s.sheet).toEqual(['1 10:00:00/10:01:30', '9 --/--', '2 10:01:00/10:02:40', '3 10:02:00/10:03:35', '4 --/--']);
  });

  it("hiding the start column keeps the other columns' times on their boats", () => {
    const s = raced();
    s.act({ type: 'columns', columns: [{ ...COLUMNS[0]!, hidden: true }, COLUMNS[1]!] });
    const R = s.r();
    expect(['r1', 'r2', 'r3'].map((r) => R.cell(r, 'finish')?.time.text)).toEqual(['10:01:30', '10:02:40', '10:03:35']);
  });

  it('unpin no longer moves a time', () => {
    const s = raced();
    const f2 = s.r().cell('r2', 'finish')!.imps.map((m) => m.seq);
    s.act({ type: 'pin', seqs: f2, row: 'r4' });
    s.act({ type: 'unpin', seqs: f2 });
    expect(s.sheet).toEqual(['1 10:00:00/10:01:30', '2 10:01:00/--', '3 10:02:00/10:03:35', '4 --/10:02:40']);
  });

  it('undo keeps times that landed since, and takes back what it reverses', () => {
    const s = raced();
    const f3 = s.r().cell('r3', 'finish')!.imps.map((m) => m.seq);
    s.act({ type: 'many', actions: [{ type: 'void', seqs: f3 }, { type: 'cell.clear', setId: 's1', row: 'r3', pt: 'finish', on: true }] });
    s.act({ type: 'row.update', setId: 's1', rowId: 'r1', patch: { status: 'DNF' } });
    s.undo(); // the DNF
    expect(s.sheet).toEqual(['1 10:00:00/10:01:30', '2 10:01:00/10:02:40', '3 10:02:00/--', '4 --/--']);
    s.undo(); // the clear: bib 3's finish comes back
    expect(s.sheet).toEqual(AS_RACED);
  });

  it('a drag moves only the time dragged, and refuses a cell that already has a time', () => {
    const s = raced();
    const f2 = s.r().cell('r2', 'finish')!.imps.map((m) => m.seq);
    expect(() => s.act({ type: 'pin', seqs: f2, row: 'r3' })).toThrow(/bib 3's Finish \(10:03:35\)/);
    s.act({ type: 'pin', seqs: f2, row: 'r4' });
    expect(s.sheet).toEqual(['1 10:00:00/10:01:30', '2 10:01:00/--', '3 10:02:00/10:03:35', '4 --/10:02:40']);
  });

  it("doesn't show held times as pinned", () => {
    const s = raced();
    s.act({ type: 'row.update', setId: 's1', rowId: 'r2', patch: { status: 'DNS' } });
    const R = s.r();
    const p = R.placement.get(R.cell('r3', 'start')!.key)!;
    expect(p).toMatchObject({ row: 'r3', pinned: true, kept: true });
  });

  it('leaves changes that cannot move a time alone', () => {
    const s = raced();
    const a: Action = { type: 'row.update', setId: 's1', rowId: 'r2', patch: { name: 'Ana' } };
    expect(s.act(a)).toBe(a);
  });
});
