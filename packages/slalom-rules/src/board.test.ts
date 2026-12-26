import { describe, expect, it } from 'vitest';
import { boardRun, type EventForBoard, liveBoard } from './board.js';

/** Runs as "90+2", "DNF", "course", "wait" or ''. */
const event = (raceType: string, names: string[], people: Record<string, string[]>, liveSetId: string | null = null): EventForBoard & { event: { raceType: string; liveSetId: string | null } } => {
  const runs = Object.entries(people).flatMap(([p, xs]) => xs.flatMap((x, i) => (x ? [{ x, p, setId: names[i]!, id: `${names[i]}:${p}` }] : [])));
  const time = (x: string) => /^\d/.test(x), pen = (x: string) => Number(x.split('+')[1] ?? 0), secs = (x: string) => x.split('+')[0]!;
  return {
    event: { raceType, liveSetId }, points: [{ id: 's', role: 'start' }], sets: names.map((n) => ({ id: n, name: n, gates: [{ number: 1 }, { number: 2 }] })), classes: [{ id: 'K1M' }],
    runs: runs.map((r) => ({ id: r.id, setId: r.setId, paddlerId: r.p, classId: 'K1M', status: (/^D/.test(r.x) ? r.x : '') as '' })),
    times: runs.filter((r) => time(r.x) || r.x === 'course').map((r) => ({ runId: r.id, pointId: 's', time: '10:00:00' })),
    elapsed: runs.filter((r) => time(r.x)).map((r) => ({ runId: r.id, seconds: secs(r.x) })),
    gates: runs.filter((r) => pen(r.x)).map((r) => ({ runId: r.id, gate: 2, value: pen(r.x) })),
    results: runs.map((r) => ({ runId: r.id, pen: pen(r.x), total: time(r.x) ? String(Number(secs(r.x)) + pen(r.x)) : null, outstanding: [] })),
  };
};
const rows = (b: ReturnType<typeof liveBoard>) => b.classes[0]!.rows.map((r) => `${r.rank ?? '–'} ${r.runId.split(':')[1]} ${r.result ?? r.state}`);
const boat = (b: ReturnType<typeof liveBoard>, p: string) => b.classes[0]!.boats.find((x) => x.runId.endsWith(`:${p}`))!;

describe('the live board', () => {
  it('has places, who is on the course and what it takes to lead', () => {
    const b = liveBoard(event('single', ['Run 1'], { Al: ['90+2'], Bo: ['91'], Cy: ['course'], Di: ['wait'], Ed: ['DNF'] }), 'Run 1', [], new Map());
    expect(rows(b)).toEqual(['1 Bo 91', '2 Al 92', '– Ed DNF']);
    expect(['Al', 'Cy', 'Di', 'Ed'].map((p) => boat(b, p).state)).toEqual(['time', 'course', 'wait', 'DNF']);
    expect([boat(b, 'Cy').toLead, boat(b, 'Al').marks, b.gates]).toEqual(['91', [{ gate: 2, value: 2 }], 2]);
  });
  it('compares a split with the fastest of everyone else there so far', () => {
    const d = event('single', ['Run 1'], { Al: ['90'], Bo: ['91'], Cy: ['course'], Di: ['course'] });
    const b = liveBoard(d, 'Run 1', ['Split 1', 'Split 2'], new Map([['Run 1:Al', ['40.5', '70']], ['Run 1:Bo', ['39.75', null]], ['Run 1:Cy', ['39.5', '71.25']], ['Run 1:Di', [null, null]]]));
    expect(boat(b, 'Cy').splits).toEqual([{ time: '39.5', gap: '-0.25' }, { time: '71.25', gap: '1.25' }]);
    expect(boat(b, 'Al').splits[1]!.gap).toBe('-1.25');
    expect(boat(b, 'Di').splits).toEqual([null, null]);
    expect(liveBoard(event('single', ['Run 1'], { Al: ['course'] }), 'Run 1', ['S'], new Map([['Run 1:Al', ['40']]])).classes[0]!.boats[0]!.splits).toEqual([{ time: '40', gap: null }]);
  });
  it('ranks a second run by the best run, or by the runs together', () => {
    const people = { Al: ['90', '95'], Bo: ['91', 'course'], Cy: ['DNF', 'course'], Di: ['89', 'wait'] };
    const best = liveBoard(event('best', ['Run 1', 'Run 2'], people), 'Run 2', [], new Map());
    expect(rows(best)).toEqual(['1 Di 89', '2 Al 90', '3 Bo 91']);
    expect([boat(best, 'Bo').toLead, boat(best, 'Di').leads]).toEqual(['89', true]);
    const sum = liveBoard(event('combined', ['Run 1', 'Run 2'], people), 'Run 2', [], new Map());
    expect(rows(sum)).toEqual(['1 Al 185']);
    // Bo has 91 already, so 94 draws level; Cy's missed run counts as 500.
    expect([boat(sum, 'Bo').toLead, boat(sum, 'Cy').toLead]).toEqual(['94', '-315']);
  });
  it('shows only finalists in a final', () => {
    expect(rows(liveBoard(event('heats-final', ['Heats', 'Final'], { Al: ['90', '95'], Bo: ['91', 'DNF'], Cy: ['89', ''] }), 'Final', [], new Map()))).toEqual(['1 Al 95', '2 Bo DNF']);
  });
  it('picks the live run, else the last with times, else the first with boats', () => {
    const p = { Al: ['90', 'wait'] };
    expect(boardRun(event('best', ['Run 1', 'Run 2'], p, 'Run 2'))).toBe('Run 2');
    expect(boardRun(event('best', ['Run 1', 'Run 2'], p))).toBe('Run 1');
    expect(boardRun(event('best', ['Run 1', 'Run 2'], { Al: ['wait'] }))).toBe('Run 1');
    expect(boardRun(event('best', ['Run 1', 'Run 2'], {}))).toBeNull();
  });
});
