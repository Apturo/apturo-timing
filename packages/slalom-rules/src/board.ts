import { addSeconds, compareSeconds, type RunStatus } from './index.js';
import { type EventForResults, eventResults, MISSED_RUN, type ResultCell, type ResultClass } from './results.js';

/**
 * The live board spectators watch: one run (the live one), class by class, with who's on the
 * course, how their splits compare, and the places as they stand. Places are those of the race
 * so far: in a second run that's the best run or the runs together, in a final just the finalists.
 */
export interface EventForBoard extends EventForResults {
  sets: readonly { id: string; name: string; gates: readonly { number: number }[] }[];
  gates: readonly { runId: string; gate: number; value: number | null }[];
}
export interface BoardSplit {
  /** Seconds from the start. */
  time: string;
  /** Against the fastest anyone else in the class has been there in this run: less than 0 is faster. Null: they're the first. */
  gap: string | null;
}
export interface BoardBoat {
  runId: string;
  state: 'wait' | 'course' | 'time' | Exclude<RunStatus, ''>;
  elapsed: string | null; total: string | null; pen: number;
  marks: { gate: number; value: number }[];
  /** Gates still to be marked, once they've finished. */
  open: number[];
  splits: (BoardSplit | null)[];
  /** What this run's total has to be under to take the lead (null: nobody has a result yet). `leads`: they have it already. */
  toLead: string | null; leads: boolean;
}
export interface BoardRow { runId: string; rank: number | null; result: string | null; state: ResultCell['state']; behind: string | null; pen: number }
export interface BoardClass { classId: string | null; boats: BoardBoat[]; rows: BoardRow[] }
export interface Board { how: 'run' | 'best' | 'sum' | 'staged'; gates: number; splits: string[]; classes: BoardClass[] }

/** The run to show: the live one, else the last with anything in it, else the first with boats. */
export function boardRun(d: EventForResults & { event: { liveSetId?: string | null } }): string | null {
  const live = d.sets.find((s) => s.id === d.event.liveSetId);
  if (live) return live.id;
  const begun = new Set([...d.times.filter((t) => t.time).map((t) => t.runId), ...d.runs.filter((r) => r.status).map((r) => r.id)]);
  const has = (s: { id: string }, only: boolean) => d.runs.some((r) => r.setId === s.id && (!only || begun.has(r.id)));
  return ([...d.sets].reverse().find((s) => has(s, true)) ?? d.sets.find((s) => has(s, false)))?.id ?? null;
}

/** `splits`: each run's seconds from its start at every split point, in course order (null: not there yet). */
export function liveBoard(d: EventForBoard, setId: string, splitNames: readonly string[], splits: ReadonlyMap<string, readonly (string | null)[]>): Board {
  const i = d.sets.findIndex((s) => s.id === setId), sets = d.sets.slice(0, i + 1), ids = new Set(sets.map((s) => s.id));
  const view = eventResults({ ...d, sets, runs: d.runs.filter((r) => ids.has(r.setId)) })[0]!;
  const result = new Map(d.results.map((r) => [r.runId, r])), elapsed = new Map(d.elapsed.map((e) => [e.runId, e.seconds]));
  const start = d.points.find((p) => p.role === 'start')?.id;
  const started = new Set(d.times.filter((t) => t.pointId === start && t.time).map((t) => t.runId));
  const marks = new Map<string, { gate: number; value: number }[]>();
  for (const g of d.gates) if (g.value !== null) (marks.get(g.runId) ?? marks.set(g.runId, []).get(g.runId)!).push({ gate: g.gate, value: g.value });
  const here = d.runs.filter((r) => r.setId === setId);
  const classOf = (c: ResultClass): BoardClass | null => {
    const mine = here.filter((r) => r.classId === c.classId);
    if (!mine.length) return null;
    // In a final, only the finalists: the first group.
    const all = c.groups[0]?.rows ?? [];
    const placed = all.filter((r) => r.result !== null), leader = placed[0];
    const at = (n: number, not: string) => mine.flatMap((r) => (r.id !== not && splits.get(r.id)?.[n]) || []).sort(compareSeconds)[0];
    return {
      classId: c.classId,
      boats: mine.map((r) => {
        const x = result.get(r.id), row = all.find((o) => o.runId === r.id), total = x?.total ?? null;
        // Runs added together: what they bring from the runs before counts towards the lead.
        const before = view.how === 'sum' && row ? row.cells.slice(0, -1).reduce((a, cell) => addSeconds(a, cell.total ?? MISSED_RUN), '0') : null;
        const gates = (marks.get(r.id) ?? []).sort((a, b) => a.gate - b.gate);
        return {
          runId: r.id, state: r.status || (total !== null ? 'time' : started.has(r.id) ? 'course' : 'wait'),
          elapsed: elapsed.get(r.id) ?? null, total, pen: gates.reduce((a, g) => a + g.value, 0), marks: gates, open: total !== null && !r.status ? [...(x?.outstanding ?? [])] : [],
          splits: splitNames.map((_, n) => {
            const time = splits.get(r.id)?.[n] ?? null;
            if (time === null) return null;
            const best = at(n, r.id);
            return { time, gap: best === undefined ? null : addSeconds(time, best, -1) };
          }),
          toLead: leader ? (before ? addSeconds(leader.result!, before, -1) : leader.result) : null, leads: !!leader && leader.runId === r.id,
        };
      }),
      rows: all.filter((r) => r.state !== 'wait' && r.state !== 'course').map((r) => ({
        runId: r.runId, rank: r.rank, result: r.result, state: r.state, behind: r.behind, pen: r.cells.filter((x) => x.counts).reduce((a, x) => a + x.pen, 0),
      })),
    };
  };
  return { how: view.how, gates: d.sets[i]!.gates.length, splits: [...splitNames], classes: view.classes.map(classOf).filter((c): c is BoardClass => !!c) };
}
