import { addSeconds, compareSeconds, type RunStatus } from './index.js';
import { comesLater, raceType } from './racetypes.js';

/**
 * A race's results, worked out from its runs each time they're read (never stored): each run by
 * itself and, from the race type, the overall result: the best run, the runs added together, or
 * the final first and then the rounds before it. ICF Canoe Slalom Competition Rules 2025: level
 * best runs are split by the other run (12.5.5.f), and invalid results go DNF, DSQ, DNS.
 */

/** Added-together runs: what a run with no valid time counts as, in seconds. */
export const MISSED_RUN = '500';

/** A run as the results need it. `total`: null until it's finished. */
export interface ResultRun {
  id: string; setId: string; paddlerId: string; classId: string | null; status: RunStatus;
  elapsed: string | null; pen: number; total: string | null;
  /** Gates passed and not marked yet: the total can still change. */
  open: readonly number[];
  started: boolean;
}

/**
 * One run in a paddler's row. `out`: not in that run. `wait`: still to go. `course`: started, not finished.
 */
export interface ResultCell {
  state: 'time' | 'out' | 'wait' | 'course' | 'DNF' | 'DSQ' | 'DNS';
  total: string | null; elapsed: string | null; pen: number; open: number[];
  /** It's the one (or one of those) the result comes from. */
  counts: boolean;
  /** Counted as MISSED_RUN in an added-together result. */
  missed: boolean;
}

export interface ResultRow {
  /** The run to take the paddler's bib and name from: their latest. */
  runId: string;
  /** Null: no place (no valid result, or still to come). */
  rank: number | null;
  cells: ResultCell[];
  /** Seconds, or null with `state` saying why. */
  result: string | null;
  state: ResultCell['state'];
  /** Behind the first of their group. */
  behind: string | null;
  /** Level with someone: placed by their other run (`split`), or sharing the place (`shared`). */
  tie: '' | 'split' | 'shared';
}
export interface ResultGroup { /** The round they got to, when it's not the last with anyone in it. */ notIn: string | null; rows: ResultRow[] }
export interface ResultClass {
  classId: string | null;
  groups: ResultGroup[];
  /** Runs still to go or on the course, and finished runs with a gate not marked. */
  toCome: number; unmarked: number;
}
export interface ResultView {
  /** `overall`, or the run's id. */
  id: string;
  name: string;
  how: 'run' | 'best' | 'sum' | 'staged';
  /** The runs in `cells`, in order. */
  runs: string[];
  classes: ResultClass[];
}

const BAD = ['DNF', 'DSQ', 'DNS'] as const;
const badness = (s: ResultCell['state']) => { const i = (BAD as readonly string[]).indexOf(s); return i < 0 ? 3 : i; };
const live = (s: ResultCell['state']) => s === 'wait' || s === 'course';

function cellOf(r: ResultRun | undefined, empty: ResultCell['state']): ResultCell {
  const state = !r ? empty : r.status || (r.total !== null ? 'time' : r.started ? 'course' : 'wait');
  const timed = state === 'time';
  return { state, total: timed ? r!.total : null, elapsed: timed ? r!.elapsed : null, pen: timed ? r!.pen : 0, open: timed ? [...r!.open] : [], counts: false, missed: false };
}

interface Draft { runId: string; cells: ResultCell[]; result: string | null; state: ResultCell['state']; /** Splits level results, in order. */ then: (string | null)[] }

const compareThen = (a: Draft, b: Draft): number => {
  for (let i = 0; i < Math.max(a.then.length, b.then.length); i++) {
    const x = a.then[i] ?? null, y = b.then[i] ?? null;
    if (x === y) continue;
    if (x === null) return 1;
    if (y === null) return -1;
    const c = compareSeconds(x, y);
    if (c) return c;
  }
  return 0;
};

/** Places for a group: valid results first, then those still to come, then DNF, DSQ, DNS. `placeAll`: the invalid ones get the last places too. */
function place(list: Draft[], base: number, placeAll: boolean): ResultRow[] {
  const byResult = (a: Draft, b: Draft) => compareSeconds(a.result!, b.result!) || compareThen(a, b);
  const ok = list.filter((x) => x.result !== null).sort(byResult);
  const coming = list.filter((x) => x.result === null && live(x.state)).sort((a, b) => Number(b.state === 'course') - Number(a.state === 'course') || compareThen(a, b));
  const bad = list.filter((x) => x.result === null && !live(x.state)).sort((a, b) => badness(a.state) - badness(b.state) || compareThen(a, b));
  const rows: ResultRow[] = [];
  const row = (x: Draft, rank: number | null, tie: ResultRow['tie'] = '', behind: string | null = null) => rows.push({ runId: x.runId, cells: x.cells, result: x.result, state: x.state, rank, tie, behind });
  ok.forEach((x, i) => {
    const near = [ok[i - 1], ok[i + 1]].filter((o): o is Draft => !!o && compareSeconds(o.result!, x.result!) === 0);
    const shared = near.some((o) => compareThen(o, x) === 0);
    const before = ok[i - 1];
    const rank = before && byResult(before, x) === 0 ? rows[i - 1]!.rank : base + i + 1;
    row(x, rank, shared ? 'shared' : near.length ? 'split' : '', i ? addSeconds(x.result!, ok[0]!.result!, -1) : null);
  });
  for (const x of coming) row(x, null);
  bad.forEach((x, i) => {
    const before = bad[i - 1];
    const same = before && before.state === x.state && compareThen(before, x) === 0;
    row(x, !placeAll ? null : same ? rows[rows.length - 1]!.rank : base + ok.length + coming.length + i + 1);
  });
  return rows;
}

const valid = (cells: ResultCell[]) => cells.filter((c) => c.total !== null).sort((a, b) => compareSeconds(a.total!, b.total!));
/** With no valid run: still to come if any is, else the best of the invalid ones. */
const without = (cells: ResultCell[]): ResultCell['state'] => (cells.some((c) => c.state === 'course') ? 'course' : cells.some((c) => c.state === 'wait') ? 'wait'
  : cells.map((c) => c.state).sort((a, b) => badness(a) - badness(b))[0] ?? 'wait');

/** The best run counts; the others, best first, split level ones. */
function best(runId: string, cells: ResultCell[], then: (string | null)[] = []): Draft {
  const v = valid(cells);
  if (v[0]) v[0].counts = true;
  return { runId, cells, result: v[0]?.total ?? null, state: v[0] ? 'time' : without(cells), then: [...v.slice(1).map((c) => c.total), ...then] };
}

/** Every run is added up, a missed one as MISSED_RUN. No result until they've all been run, or with no valid run at all. */
function sum(runId: string, cells: ResultCell[]): Draft {
  let all = '0', any = false, coming: ResultCell['state'] | null = null;
  for (const c of cells) {
    if (live(c.state)) { coming = coming === 'course' ? coming : c.state; continue; }
    c.counts = true;
    c.missed = c.total === null;
    any ||= !c.missed;
    all = addSeconds(all, c.total ?? MISSED_RUN);
  }
  if (coming) return { runId, cells, result: null, state: coming, then: [cells.some((c) => c.counts) ? all : null] };
  if (any) return { runId, cells, result: all, state: 'time', then: [] };
  for (const c of cells) { c.counts = false; c.missed = false; }
  return { runId, cells, result: null, state: without(cells), then: [] };
}

/** The semi-final and final: by name, or by place in the race if they've been renamed. */
export function laterRounds<S extends { name: string }>(type: string | null, all: readonly S[]): S[] {
  const t = raceType(type);
  if (t?.group !== 'Heats and finals') return [];
  const heats = t.runs.filter((r) => !r.later).length;
  return all.filter((s, i) => comesLater(t.id, s.name) || (i >= heats && !/^heat/i.test(s.name)));
}

export function raceResults(d: { raceType: string | null; sets: readonly { id: string; name: string }[]; classes: readonly { id: string }[]; runs: readonly ResultRun[] }): ResultView[] {
  const type = raceType(d.raceType);
  // One competitor: a paddler in a class (someone racing K1 and C1 has two results).
  const byClass = new Map<string | null, Map<string, Map<string, ResultRun>>>();
  for (const r of d.runs) {
    const people = byClass.get(r.classId) ?? byClass.set(r.classId, new Map()).get(r.classId)!;
    const mine = people.get(r.paddlerId) ?? people.set(r.paddlerId, new Map()).get(r.paddlerId)!;
    // In one run twice is a rerun: the later one counts, once it has a result.
    const have = mine.get(r.setId);
    if (!have || r.total !== null || r.status || (have.total === null && !have.status)) mine.set(r.setId, r);
  }
  const order = [...d.classes.map((c) => c.id), null].filter((c) => byClass.has(c));
  const inSet = new Set(d.runs.map((r) => `${r.setId}|${r.classId}`));
  const people = (c: string | null) => [...byClass.get(c)!.values()];
  const latest = (m: Map<string, ResultRun>) => [...d.sets].reverse().map((s) => m.get(s.id)).find(Boolean)!.id;
  const finish = (classId: string | null, groups: ResultGroup[], cells: ResultCell[]): ResultClass => ({
    classId, groups: groups.filter((g) => g.rows.length), toCome: cells.filter((c) => live(c.state)).length, unmarked: cells.filter((c) => c.open.length).length,
  });

  const views: ResultView[] = d.sets.map((s) => ({
    id: s.id, name: s.name, how: 'run', runs: [s.id],
    classes: order.filter((c) => inSet.has(`${s.id}|${c}`)).map((c) => {
      const list = people(c).filter((m) => m.has(s.id)).map((m) => best(m.get(s.id)!.id, [cellOf(m.get(s.id), 'out')]));
      return finish(c, [{ notIn: null, rows: place(list, 0, false) }], list.flatMap((x) => x.cells));
    }),
  }));
  if (!type || d.sets.length < 2) return views;

  const runs = d.sets.map((s) => s.id);
  if (type.group === 'Club race') {
    const how = type.id === 'combined' ? 'sum' as const : 'best' as const;
    views.unshift({
      id: 'overall', name: 'Result', how, runs,
      classes: order.map((c) => {
        // Not in a run that has its class's boats: they missed it. No boats in it yet: still to come.
        const list = people(c).map((m) => (how === 'sum' ? sum : best)(latest(m), runs.map((id) => cellOf(m.get(id), inSet.has(`${id}|${c}`) ? 'DNS' : 'wait'))));
        return finish(c, [{ notIn: null, rows: place(list, 0, false) }], list.flatMap((x) => x.cells));
      }),
    });
    return views;
  }

  // Heats first, then each round after them.
  const later = laterRounds(type.id, d.sets);
  const rounds = [d.sets.filter((s) => !later.includes(s)), ...later.map((s) => [s])].filter((r) => r.length);
  views.unshift({
    id: 'overall', name: 'Overall', how: 'staged', runs,
    classes: order.map((c) => {
      const all = people(c), groups: ResultGroup[] = [], cells: ResultCell[] = [];
      let left = all, base = 0, above: string | null = null;
      for (let k = rounds.length - 1; k >= 0; k--) {
        const here = left.filter((m) => rounds[k]!.some((s) => m.has(s.id)));
        left = left.filter((m) => !here.includes(m));
        if (!here.length) continue;
        const list = here.map((m) => {
          const byRun = new Map(runs.map((id) => [id, cellOf(m.get(id), 'out')]));
          // Level in this round: the round before decides, then the one before that.
          const before = rounds.slice(0, k).reverse().map((r) => valid(r.map((s) => byRun.get(s.id)!))[0]?.total ?? null);
          const x = best(latest(m), rounds[k]!.map((s) => byRun.get(s.id)!), before);
          return { ...x, cells: runs.map((id) => byRun.get(id)!) };
        });
        cells.push(...list.flatMap((x) => x.cells));
        // Reaching a later round keeps you ahead of everyone who didn't, even without a valid run in it.
        groups.push({ notIn: above, rows: place(list, base, k > 0) });
        base += here.length;
        above = rounds[k]![0]!.name;
      }
      return finish(c, groups, cells);
    }),
  });
  return views;
}

/** The parts of an event's detail (as the API gives it) that its results come from. */
export interface EventForResults {
  event: { raceType: string | null };
  points: readonly { id: string; role: string }[];
  sets: readonly { id: string; name: string }[];
  classes: readonly { id: string }[];
  runs: readonly { id: string; setId: string; paddlerId: string; classId: string | null; status: RunStatus }[];
  times: readonly { runId: string; pointId: string; time: string | null }[];
  elapsed: readonly { runId: string; seconds: string }[];
  results: readonly { runId: string; pen: number; total: string | null; outstanding: readonly number[] }[];
}
export function eventResults(d: EventForResults): ResultView[] {
  const start = d.points.find((p) => p.role === 'start')?.id;
  const started = new Set(d.times.filter((t) => t.pointId === start && t.time).map((t) => t.runId));
  const elapsed = new Map(d.elapsed.map((e) => [e.runId, e.seconds])), result = new Map(d.results.map((r) => [r.runId, r]));
  return raceResults({
    raceType: d.event.raceType, sets: d.sets, classes: d.classes,
    runs: d.runs.map((r) => {
      const x = result.get(r.id);
      return { id: r.id, setId: r.setId, paddlerId: r.paddlerId, classId: r.classId, status: r.status, elapsed: elapsed.get(r.id) ?? null, pen: x?.pen ?? 0, total: x?.total ?? null, open: x?.outstanding ?? [], started: started.has(r.id) };
    }),
  });
}
