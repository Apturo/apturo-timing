/**
 * How a course's gates are split into judging sections. Sections follow the course, so each is a
 * run of gates (5 to 9), every gate is in one, and none is empty. A split is kept as the first
 * gate of each section; no sections at all is an empty list.
 */
export type SectionStarts = readonly number[];

/** The most sections the setup offers. */
export const MAX_SECTIONS = 10;

/** `count` sections to start from: every gate in the first, but one for each of the others. */
export function splitCourse(gates: number, count: number): number[] {
  const n = Math.max(0, Math.min(count, gates));
  return Array.from({ length: n }, (_, i) => (i === 0 ? 1 : gates - n + i + 1));
}

/** The same split on a course with another number of gates: gates come and go at the end, and no section is left empty. */
export function fitSections(gates: number, starts: SectionStarts): number[] {
  const n = Math.min(starts.length, gates);
  return starts.slice(0, n).map((s, i) => Math.min(s, gates - n + i + 1));
}

/** Each section's first and last gate. */
export function sectionRanges(gates: number, starts: SectionStarts): { first: number; last: number }[] {
  return starts.map((first, i) => ({ first, last: (starts[i + 1] ?? gates + 1) - 1 }));
}

/** Which section a gate is in (0 for the first); -1 if the course has none. */
export function sectionOf(starts: SectionStarts, gate: number): number {
  let at = -1;
  starts.forEach((s, i) => { if (gate >= s) at = i; });
  return at;
}

/**
 * Move a gate to another section. Sections stay in course order, so the gates between it and that
 * section go with it (gate 5 to section 2 takes 6, 7… along), and a section in between keeps at
 * least one gate. Null when it can't go there: every section needs a gate, so gate 1 stays in the
 * first section and the last gate in the last.
 */
export function moveGate(gates: number, starts: SectionStarts, gate: number, to: number): number[] | null {
  const from = sectionOf(starts, gate);
  if (from < 0 || to < 0 || to >= starts.length || gate < 1 || gate > gates) return null;
  if (to === from) return [...starts];
  if (to > from) {
    // Later: section `to` starts at this gate or before, and each one before it a gate earlier still.
    if (gate < to + 1) return null;
    return starts.map((s, i) => (i > 0 && i <= to ? Math.min(s, gate - (to - i)) : s));
  }
  // Earlier: section `to` runs up to this gate, so the ones after it start later.
  if (gates - gate < starts.length - 1 - to) return null;
  return starts.map((s, i) => (i > to ? Math.max(s, gate + (i - to)) : s));
}
