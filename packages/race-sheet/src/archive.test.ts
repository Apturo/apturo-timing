import { parseTimeOfDay } from '@apturo-timing/exact-time';
import { describe, expect, it } from 'vitest';
import type { Action, Column, LogEntry } from './actions.js';
import { archivedCopyAll, archiveSheets } from './archive.js';
import { type SheetImpulse, Timeline } from './replay.js';
import { foldLog } from './state.js';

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
  timeline = new Timeline();
  act(a: Action) { this.log.push({ seq: String(++this.seq), actor: 'op', at: '', action: a }); }
  fire(channel: string, time: string, recvMs?: number) {
    const seq = String(++this.seq);
    const tod = parseTimeOfDay(time);
    this.imps.push({ seq, uploaderId: SRC, channel, time: tod, flags: [], ...(recvMs !== undefined ? { at: this.timeline.at(tod.micros, recvMs) } : {}) });
    return seq;
  }
  get last() { return String(this.seq); }
  archive() { return archiveSheets(foldLog(this.log), this.imps); }
}

const row = (bib: string, extra: { id?: string; name?: string; label?: string; sched?: string } = {}) =>
  ({ id: extra.id ?? 'r' + bib, bib, name: extra.name ?? '', sched: extra.sched ?? '', label: extra.label ?? '' });

function heats(rows: ReturnType<typeof row>[]) {
  const s = new Sheet();
  s.act({ type: 'columns', columns: COLUMNS });
  s.act({ type: 'set.add', setId: 's1', name: 'Heats', rows });
  s.act({ type: 'live', setId: 's1', afterSeq: s.last });
  return s;
}

describe('archiving race sheets', () => {
  it('keeps start, finish and elapsed for each boat, exactly, and drops splits', () => {
    const s = heats([row('11', { name: 'Jane Smith', sched: '10:00:00' }), row('12')]);
    s.fire('C0', '10:00:00.0000');
    s.fire('C3', '10:00:40.0000');
    s.fire('C1', '10:01:00.0020');
    s.fire('C5', '10:01:35.1234');
    const [set] = s.archive();
    expect(set).toMatchObject({ id: 's1', name: 'Heats' });
    expect(set!.rows[0]).toEqual({
      rowId: 'r11', bib: '11', name: 'Jane Smith', run: '', sched: '10:00:00', status: '',
      start: { time: '10:00:00.0000', day: 0, kind: 'primary' },
      finish: { time: '10:01:35.1234', day: 0, kind: 'primary' },
      elapsed: '95.1234', elapsedMicros: '95123400', note: null,
    });
    // On course when archived: a start from the backup beam, no finish.
    expect(set!.rows[1]).toMatchObject({ start: { time: '10:01:00.0020', kind: 'backup' }, finish: null, elapsed: null, note: null });
    expect(JSON.stringify(set)).not.toContain('10:00:40');
  });

  it('numbers repeated bibs, and marks boats skipped at the start DNS', () => {
    const s = heats([row('14'), row('15', { id: 'a' }), row('15', { id: 'b' }), row('15', { id: 'c', label: 'Rerun' })]);
    s.act({ type: 'pointer', setId: 's1', pt: 'start', row: 'a', afterSeq: s.last });
    s.fire('C0', '10:00:00.000');
    const rows = s.archive()[0]!.rows;
    expect(rows.map((r) => [r.bib, r.run, r.status])).toEqual([['14', '', 'DNS'], ['15', 'run 1', ''], ['15', 'run 2', ''], ['15', 'Rerun', '']]);
  });

  it('notes a finish before its start, and a finish with no start', () => {
    const s = heats([row('1'), row('2')]);
    const f = s.fire('C5', '09:59:00.00');
    s.fire('C0', '10:00:00.00');
    s.act({ type: 'pin', seqs: [f], row: 'r1' });
    s.act({ type: 'pin', seqs: [s.fire('C5', '10:03:00.00')], row: 'r2' });
    const rows = s.archive()[0]!.rows;
    expect(rows[0]).toMatchObject({ elapsed: null, elapsedMicros: null, note: 'CHECK' });
    expect(rows[1]).toMatchObject({ start: null, note: 'no start' });
  });

  it('keeps which day of the set a time fell on', () => {
    const s = heats([row('1')]);
    const day = Date.UTC(2026, 11, 20, 23, 0, 0);
    s.fire('C0', '23:59:00.00', day);
    s.fire('C5', '00:01:30.00', day + 3 * 60_000);
    const r = s.archive()[0]!.rows[0]!;
    expect(r).toMatchObject({ start: { day: 0 }, finish: { day: 1 }, elapsed: '150.00' });
  });

  it('copies all like the live sheet, with Start and Finish only', () => {
    const s = heats([row('7', { name: 'A  B' }), row('8'), row('7', { id: 'r7b' })]);
    s.fire('C0', '10:00:00.00');
    s.fire('C5', '10:01:00.50');
    s.act({ type: 'row.update', setId: 's1', rowId: 'r8', patch: { status: 'DNF' } });
    expect(archivedCopyAll(s.archive()[0]!)).toBe([
      'Bib\tName\tRun\tStart\tFinish\tElapsed',
      '7\tA B\t1\t10:00:00.00\t10:01:00.50\t60.50',
      '8\t\t\t\t\tDNF',
      '7\t\t2\t\t\t',
    ].join('\n'));
  });
});
