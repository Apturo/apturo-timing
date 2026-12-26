import { type EventForResults, eventResults, laterRounds, type ResultRow } from './results.js';

/**
 * Who goes through to a semi-final or final: the best of the round before, as its results rank
 * them. How many is always the organiser's choice (the ICF changes its numbers most years, and
 * other races put their own in the invitation), so no numbers are kept here.
 */

export interface PromotionClass {
  classId: string | null;
  /** Everyone with a valid result, best first. Without one, nobody goes through by themselves. */
  ranked: ResultRow[];
  /** Runs before this round still to finish, and finished ones with a gate not marked: places can still change. */
  toCome: number; unmarked: number;
}

/** The round `setId` is filled from, or null if who's in it doesn't depend on earlier runs. */
export function promotionFrom(d: EventForResults, setId: string): { from: string; classes: PromotionClass[] } | null {
  const i = d.sets.findIndex((s) => s.id === setId);
  if (i < 1 || !laterRounds(d.event.raceType, d.sets).some((s) => s.id === setId)) return null;
  const sets = d.sets.slice(0, i), ids = new Set(sets.map((s) => s.id));
  // The overall result as it stood before this round (one heat run: that run's own).
  const view = eventResults({ ...d, sets, runs: d.runs.filter((r) => ids.has(r.setId)) })[0]!;
  return {
    from: sets.at(-1)!.name,
    classes: view.classes.map((c) => ({ classId: c.classId, ranked: (c.groups[0]?.rows ?? []).filter((r) => r.result !== null), toCome: c.toCome, unmarked: c.unmarked })),
  };
}

/**
 * The first `count` who are racing on (`out`: taken out, by run id, so the next moves up).
 * Anyone sharing the last place goes through too.
 */
export function goThrough(ranked: readonly ResultRow[], count: number, out: ReadonlySet<string> = new Set()): ResultRow[] {
  const racing = ranked.filter((r) => !out.has(r.runId));
  const last = racing[Math.min(count, racing.length) - 1];
  return count < 1 || !last ? [] : racing.filter((r) => r.rank! <= last.rank!);
}

export interface PromotionChoice {
  classes: readonly { classId: string | null; count: number; out: readonly string[] }[];
  /** The first start, HH:MM (or with seconds); '' for no start times. */
  first: string;
  /** Minutes between boats, and between the last of one class and the first of the next. */
  every: number; gap: number;
  /** `slowest`: the fastest starts last, as finals usually do. */
  order: 'slowest' | 'fastest';
}

const DAY = 86_400;
const clock = (s: number) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');

/** The start list: class by class, each with the run they're going through from and a start time. */
export function promotionList(classes: readonly PromotionClass[], choice: PromotionChoice): { runId: string; classId: string | null; sched: string }[] {
  const [h, m, s = 0] = choice.first.split(':').map(Number) as [number, number, number?];
  let at = choice.first ? h * 3600 + m * 60 + s : null;
  const list: { runId: string; classId: string | null; sched: string }[] = [];
  for (const c of classes) {
    const mine = choice.classes.find((x) => x.classId === c.classId);
    const through = mine ? goThrough(c.ranked, mine.count, new Set(mine.out)) : [];
    if (!through.length) continue;
    if (at !== null && list.length) at += Math.round(Math.max(0, choice.gap - choice.every) * 60);
    for (const r of choice.order === 'slowest' ? [...through].reverse() : through) {
      list.push({ runId: r.runId, classId: c.classId, sched: at === null ? '' : clock(at % DAY) });
      if (at !== null) at += Math.round(choice.every * 60);
    }
  }
  return list;
}
