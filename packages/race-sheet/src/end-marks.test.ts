import { parseTimeOfDay } from '@apturo-timing/exact-time';
import { describe, expect, it } from 'vitest';
import type { Action, Column, LogEntry } from './actions.js';
import { endMarks } from './end-marks.js';
import { replay, type SheetImpulse } from './replay.js';
import { foldLog } from './state.js';

const ch = (c: string) => ({ uploaderId: 'timy', channel: c });
const COLUMNS: Column[] = [
  { id: 'start', name: 'Start', role: 'start', channels: [ch('C0')], hidden: false },
  { id: 'split1', name: 'Split 1', role: 'split', channels: [ch('C3')], hidden: false },
  { id: 'finish', name: 'Finish', role: 'finish', channels: [ch('C5')], hidden: false },
];

describe('marking a set when it stops', () => {
  it('marks a start with no finish DNF and no times DNS; leaves statuses, locks and finish-only rows', () => {
    const log: LogEntry[] = [], imps: SheetImpulse[] = [];
    let seq = 0;
    const act = (a: Action) => log.push({ seq: String(++seq), actor: 'op', at: '', action: a });
    const fire = (c: string, time: string) => { imps.push({ seq: String(++seq), uploaderId: 'timy', channel: c, time: parseTimeOfDay(time), flags: [] }); return String(seq); };
    act({ type: 'columns', columns: COLUMNS });
    act({ type: 'set.add', setId: 's', name: 'Heats', rows: ['11', '12', '13', '14', '15', '16'].map((b) => ({ id: 'r' + b, bib: b, name: '', sched: '', label: '' })) });
    act({ type: 'live', setId: 's', afterSeq: String(seq) });
    fire('C0', '10:00:00.00');
    fire('C5', '10:01:30.00');
    fire('C0', '10:01:00.00');
    const late = fire('C5', '10:03:00.00'); // lands on 12, then moved to 14
    act({ type: 'pin', seqs: [late], row: 'r14' });
    act({ type: 'row.update', setId: 's', rowId: 'r15', patch: { status: 'DNS' } });
    act({ type: 'rows.lock', setId: 's', rowIds: ['r16'], copied: false, pins: [] });
    const st = foldLog(log);
    const m = endMarks(replay(st, 's', imps), st.sets[0]!.rows);
    expect(m.dnf.map((r) => r.bib)).toEqual(['12']);
    expect(m.dns.map((r) => r.bib)).toEqual(['13']);
    expect(m.noStart.map((r) => r.bib)).toEqual(['14']);
  });

  it('marks nothing without a finish column', () => {
    const st = foldLog([{ seq: '1', actor: 'op', at: '', action: { type: 'set.add', setId: 's', name: 'H', rows: [{ id: 'a', bib: '1', name: '', sched: '', label: '' }] } }]);
    expect(endMarks(replay(st, 's', []), st.sets[0]!.rows)).toEqual({ dnf: [], dns: [], noStart: [] });
  });
});
