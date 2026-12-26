import type { Section } from './index.js';

/** Whose entry an official's ruling is, in place of a judge (crowd judging: it decides the gate, and isn't a vote). */
export const RULING = ':ruling';

/** A judge's phone: the gates chosen, and whether it's there now. */
export interface JudgeAt { name: string; gates: readonly number[]; here: boolean }
export interface Cover { number: number | null; first: number; last: number; judges: JudgeAt[]; /** Gates here nobody is judging now. */ open: number[] }

/** Who is judging each section now, and the gates nobody is. A course without sections is one part. */
export function coverage(gates: number, sections: readonly Section[], judges: readonly JudgeAt[]): Cover[] {
  const parts = sections.length ? sections : gates ? [{ number: null, first: 1, last: gates }] : [];
  const taken = new Set(judges.filter((j) => j.here).flatMap((j) => [...j.gates]));
  return parts.map((s) => ({
    number: s.number, first: s.first, last: s.last,
    judges: judges.filter((j) => j.gates.some((g) => g >= s.first && g <= s.last)),
    open: Array.from({ length: s.last - s.first + 1 }, (_, i) => s.first + i).filter((g) => !taken.has(g)),
  }));
}

/** "4", "4 and 5", "1 to 3, 7 and 9 to 12". */
export function gateList(gates: readonly number[]): string {
  const out: string[] = [], g = [...gates].sort((a, b) => a - b);
  for (let i = 0; i < g.length;) {
    let j = i;
    while (g[j + 1] === g[j]! + 1) j++;
    if (j - i >= 2) out.push(`${g[i]} to ${g[j]}`); else for (let k = i; k <= j; k++) out.push(String(g[k]));
    i = j + 1;
  }
  return out.length < 2 ? out.join('') : `${out.slice(0, -1).join(', ')} and ${out.at(-1)}`;
}
