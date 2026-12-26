/**
 * Canoe slalom rules that don't change between competitions: a gate's penalty (the last entry, or
 * the majority of the judges' marks with crowd judging), a run's Pen and Total, ranks within a class, and which gates are still to be judged.
 * Everything is worked out when read, never stored. Times are exact decimal strings (seconds),
 * never floating point, so nothing is rounded.
 */

export type Penalty = 0 | 2 | 50;
export const PENALTIES: readonly Penalty[] = [0, 2, 50];

/** A gate's penalty for one run, from every judge's mark (and the controller's ruling, if any). */
export interface GatePenalty {
  /** What counts; null: nobody has marked it yet (counts as 0 in Pen until then). */
  value: Penalty | null;
  /** How many judges gave each value. */
  votes: Record<Penalty, number>;
  /** The judges didn't all agree. */
  split: boolean;
  /** The most-given values tied; the lower one counts (the athlete gets the benefit of the doubt). */
  tie: boolean;
  /** The penalty controller ruled. */
  ruled: boolean;
}

/**
 * Crowd judging: the majority decides. The value most judges gave counts; on a tie the lower value counts and
 * the gate is flagged. A controller's ruling overrides the marks.
 */
export function gatePenalty(marks: readonly Penalty[], ruling: Penalty | null = null): GatePenalty {
  const votes: Record<Penalty, number> = { 0: 0, 2: 0, 50: 0 };
  for (const m of marks) votes[m]++;
  const given = PENALTIES.filter((p) => votes[p] > 0);
  const split = given.length > 1;
  if (ruling !== null) return { value: ruling, votes, split, tie: false, ruled: true };
  if (!given.length) return { value: null, votes, split: false, tie: false, ruled: false };
  const most = Math.max(...given.map((p) => votes[p]));
  const top = given.filter((p) => votes[p] === most);
  return { value: top[0]!, votes, split, tie: top.length > 1, ruled: false };
}

/** One person's entry for a gate, for deciding which counts. `cleared`: they emptied the gate. */
export interface GateEntry { value: Penalty | null; cleared: boolean; at: Date; judge: string }

/** The entry made last for a gate, whoever made it. Entries taken back (no value, not `cleared`) say nothing. */
export function latestEntry<T extends GateEntry>(entries: readonly T[]): T | null {
  let last: T | null = null;
  for (const e of entries) {
    if (e.value === null && !e.cleared) continue;
    const d = last ? e.at.getTime() - last.at.getTime() : 1;
    if (d > 0 || (d === 0 && e.judge > last!.judge)) last = e;
  }
  return last;
}

/** The usual way: the last entry for a gate is its penalty, whoever made it. */
export function lastPenalty(entries: readonly GateEntry[]): GatePenalty {
  const last = latestEntry(entries)?.value ?? null;
  return gatePenalty(last === null ? [] : [last]);
}

export interface Section { number: number; first: number; last: number }

/** A set's sections; a set without sections is one section covering every gate. */
export function sectionsOf(gates: number, sections: readonly Section[]): Section[] {
  return sections.length ? [...sections] : gates ? [{ number: 1, first: 1, last: gates }] : [];
}

/**
 * Gates still to be judged for a boat that has gone past them. A boat has gone past a section once
 * it has finished, or once any later section has marked it. A gate there with no mark is
 * outstanding. Returns the outstanding gates and the sections they're in ("waiting on S2").
 */
export function outstanding(gates: number, sections: readonly Section[], marked: (gate: number) => boolean, finished: boolean): { gates: number[]; sections: number[] } {
  const secs = sectionsOf(gates, sections);
  const out: number[] = [], waiting: number[] = [];
  secs.forEach((s, i) => {
    const later = secs.slice(i + 1).some((x) => range(x).some(marked));
    if (!finished && !later) return;
    const missing = range(s).filter((g) => !marked(g));
    if (missing.length) { out.push(...missing); waiting.push(s.number); }
  });
  return { gates: out, sections: waiting };
}
const range = (s: Section) => Array.from({ length: s.last - s.first + 1 }, (_, i) => s.first + i);

/** Pen: the sum of the gates' penalties (gates not yet marked count as 0). */
export const pen = (gs: readonly GatePenalty[]): number => gs.reduce((a, g) => a + (g.value ?? 0), 0);

/** Exact decimal seconds as a scaled integer: "95.31" → 9531n at 2 decimals. */
function scaled(s: string): { n: bigint; d: number } {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new RangeError(`Not a number of seconds: ${s}`);
  const d = m[3]?.length ?? 0;
  const n = BigInt(m[2]! + (m[3] ?? ''));
  return { n: m[1] ? -n : n, d };
}
function unscaled(n: bigint, d: number): string {
  const neg = n < 0n, a = (neg ? -n : n).toString().padStart(d + 1, '0');
  return `${neg ? '-' : ''}${d ? `${a.slice(0, -d)}.${a.slice(-d)}` : a}`;
}

/** Total: elapsed seconds plus penalty seconds, exact, with elapsed's decimals ("95.31" + 2 → "97.31"). */
export function total(elapsed: string, penalty: number): string {
  const { n, d } = scaled(elapsed);
  return unscaled(n + BigInt(penalty) * 10n ** BigInt(d), d);
}

/** Add two decimal-second strings exactly (or take the second away), with the longer one's decimals. */
export function addSeconds(a: string, b: string, sign: 1 | -1 = 1): string {
  const x = scaled(a), y = scaled(b), d = Math.max(x.d, y.d);
  return unscaled(x.n * 10n ** BigInt(d - x.d) + BigInt(sign) * y.n * 10n ** BigInt(d - y.d), d);
}

/** Compare two decimal-second strings exactly. */
export function compareSeconds(a: string, b: string): number {
  const x = scaled(a), y = scaled(b), d = Math.max(x.d, y.d);
  const p = x.n * 10n ** BigInt(d - x.d), q = y.n * 10n ** BigInt(d - y.d);
  return p < q ? -1 : p > q ? 1 : 0;
}

export type RunStatus = '' | 'DNS' | 'DNF' | 'DSQ';

/**
 * Rank within each class by Total (lowest first). Equal totals share a rank (1, 2, 2, 4). Runs
 * without a total, or marked DNS, DNF or DSQ, have no rank.
 */
export function ranks(runs: readonly { id: string; cls: string | null; total: string | null; status: RunStatus }[]): Map<string, number> {
  const out = new Map<string, number>();
  const byClass = new Map<string, { id: string; total: string }[]>();
  for (const r of runs) {
    if (r.status || r.total === null) continue;
    const k = r.cls ?? '';
    (byClass.get(k) ?? byClass.set(k, []).get(k)!).push({ id: r.id, total: r.total });
  }
  for (const list of byClass.values()) {
    list.sort((a, b) => compareSeconds(a.total, b.total));
    list.forEach((r, i) => out.set(r.id, i > 0 && compareSeconds(list[i - 1]!.total, r.total) === 0 ? out.get(list[i - 1]!.id)! : i + 1));
  }
  return out;
}

export * from './classes.js';
export * from './course.js';
export * from './racetypes.js';
export * from './results.js';
export * from './promotion.js';
export * from './startlist.js';
export * from './board.js';
export * from './judging.js';
