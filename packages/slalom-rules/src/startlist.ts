/**
 * Making a set's first start list from the entries: classes in the organiser's order, each class
 * drawn or in the order people entered, bibs numbered on, and start times at an interval with an
 * extra gap between classes. Pure, so the preview and the real thing are the same.
 */

export interface StartEntry {
  id: string;
  classId: string;
  /** Who's racing, for the too-close warning: everyone in the boat (a C2 has two). */
  who: string[];
  /** For the warning's words. */
  name: string;
  /** When they entered (ISO), for "order entered". */
  enteredAt: string;
}

export interface StartListOptions {
  /** Classes in start order; entries in classes not listed are left out. */
  classOrder: string[];
  /** Within each class: a draw (random, from `seed`) or the order they entered. */
  order: 'draw' | 'entered';
  seed: number;
  firstBib: number;
  /** Bibs to skip (e.g. ones the club doesn't have). */
  skipBibs?: ReadonlySet<number>;
  /** "10:00" or "10:00:30"; empty for no start times. */
  firstStart: string;
  /** Seconds between starts. */
  interval: number;
  /** Extra seconds between the last start of one class and the first of the next. */
  classGap: number;
  /** Warn when one paddler's starts are less than this many minutes apart. */
  warnWithinMinutes: number;
}

export interface PlannedStart { entryId: string; classId: string; bib: string; sched: string }
export interface StartWarning { who: string; text: string }

/** "10:00" / "10:00:30" → seconds after midnight (days roll on past 24 h), or null. */
export function schedSeconds(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim());
  if (!m) return null;
  const [h, mi, se] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  return mi < 60 && se < 60 ? h * 3600 + mi * 60 + se : null;
}

/** Seconds after midnight → "10:00:30" (wrapping past midnight). */
export function schedText(sec: number): string {
  const s = ((Math.round(sec) % 86_400) + 86_400) % 86_400;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
}

/** A small seeded random number generator (mulberry32), so a draw can be shown first and then made the same. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function planStartList(entries: readonly StartEntry[], o: StartListOptions): { starts: PlannedStart[]; warnings: StartWarning[] } {
  const rand = rng(o.seed);
  const first = o.firstStart ? schedSeconds(o.firstStart) : null;
  let bib = o.firstBib - 1;
  const nextBib = () => { do bib++; while (o.skipBibs?.has(bib)); return String(bib); };
  let t = first;
  const starts: PlannedStart[] = [];
  const at = new Map<string, { sec: number; name: string; cls: string }[]>();
  o.classOrder.forEach((classId, ci) => {
    let list = entries.filter((e) => e.classId === classId).sort((a, b) => a.enteredAt.localeCompare(b.enteredAt) || a.id.localeCompare(b.id));
    if (o.order === 'draw') {
      list = [...list];
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [list[i], list[j]] = [list[j]!, list[i]!];
      }
    }
    if (!list.length) return;
    if (t !== null && ci > 0 && starts.length) t += o.classGap;
    for (const e of list) {
      const sched = t === null ? '' : schedText(t);
      starts.push({ entryId: e.id, classId, bib: nextBib(), sched });
      if (t !== null) {
        for (const w of e.who) {
          const xs = at.get(w) ?? [];
          xs.push({ sec: t, name: e.name, cls: classId });
          at.set(w, xs);
        }
        t += o.interval;
      }
    }
  });
  const warnings: StartWarning[] = [];
  for (const [who, xs] of at) {
    for (let i = 1; i < xs.length; i++) {
      const gap = xs[i]!.sec - xs[i - 1]!.sec;
      if (gap < o.warnWithinMinutes * 60) {
        warnings.push({ who, text: `${who} starts at ${schedText(xs[i - 1]!.sec).slice(0, 5)} and again at ${schedText(xs[i]!.sec).slice(0, 5)}: ${Math.round(gap / 60)} min apart` });
      }
    }
  }
  return { starts, warnings };
}

/**
 * Where a late entry goes once the start list is made: after the last start of its class, with
 * the next free bib, so nobody else's bib or start time moves. Its start time is the class's last
 * plus the interval; `clash` says when that's not before the next class's first start.
 */
export function lateStart(
  runs: readonly { classId: string | null; bib: string; sched: string; position: number }[], classId: string, interval: number,
): { afterPosition: number; bib: string; sched: string; clash: boolean } {
  const bibs = runs.map((r) => Number(r.bib)).filter((n) => Number.isFinite(n));
  const bib = String(bibs.length ? Math.max(...bibs) + 1 : 1);
  const mine = runs.filter((r) => r.classId === classId).sort((a, b) => a.position - b.position);
  const last = mine.at(-1) ?? [...runs].sort((a, b) => a.position - b.position).at(-1);
  const afterPosition = last?.position ?? 0;
  const lastSec = last ? schedSeconds(last.sched) : null;
  const sched = lastSec === null ? '' : schedText(lastSec + interval);
  const next = runs.filter((r) => r.position > afterPosition).sort((a, b) => a.position - b.position)[0];
  const nextSec = next ? schedSeconds(next.sched) : null;
  return { afterPosition, bib, sched, clash: sched !== '' && nextSec !== null && schedSeconds(sched)! >= nextSec };
}
