/**
 * The kinds of race to choose from when making one: which runs it starts with, and how they count.
 * From the ICF Canoe Slalom Competition Rules 2025 (5.2, 5.3 and 12.5), the 2026 appendices and
 * Paddle UK's 2026 race formats. How many go through to a semi-final or final isn't here: the ICF
 * changes the numbers most years, and other races put their own in the invitation.
 */
export interface RaceType {
  id: string;
  group: 'Club race' | 'Heats and finals';
  name: string;
  /** How the runs count, for paddlers and organisers alike. */
  about: string;
  /** Where it's used, as an example. */
  like?: string;
  /** `later`: who's in it depends on the runs before it. */
  runs: readonly { name: string; later?: true }[];
}

const run = (name: string) => ({ name }), later = (name: string) => ({ name, later: true as const });
export const RACE_TYPES: readonly RaceType[] = [
  { id: 'best', group: 'Club race', name: 'Best of two runs', about: 'Each paddler\'s best run counts', runs: [run('Run 1'), run('Run 2')] },
  { id: 'combined', group: 'Club race', name: 'Combined runs', about: 'Each paddler\'s runs are added together', runs: [run('Run 1'), run('Run 2')] },
  { id: 'single', group: 'Club race', name: 'One run', about: 'One run each', runs: [run('Run 1')] },
  { id: 'heats-final', group: 'Heats and finals', name: 'Heats and final', about: 'One heat run, and the fastest go to the final', like: 'ICF World Cups', runs: [run('Heats'), later('Final')] },
  { id: 'heats-semi-final', group: 'Heats and finals', name: 'Heats, semi-final and final', about: 'One heat run, and the fastest go to the semi-final, then the final', like: 'the ICF World Championships', runs: [run('Heats'), later('Semi-final'), later('Final')] },
  { id: 'two-heats-final', group: 'Heats and finals', name: 'Two heat runs and final', about: 'Two heat runs, and the best of them decides who goes to the final', runs: [run('Heats run 1'), run('Heats run 2'), later('Final')] },
  { id: 'two-heats-semi-final', group: 'Heats and finals', name: 'Two heat runs, semi-final and final', about: 'Two heat runs, and the best of them decides who goes to the semi-final, then the final', like: 'the Olympic Games', runs: [run('Heats run 1'), run('Heats run 2'), later('Semi-final'), later('Final')] },
];
export const raceType = (id: string | null | undefined): RaceType | null => RACE_TYPES.find((t) => t.id === id) ?? null;
/** Whether who's in this run depends on the runs before it (a semi-final or final). */
export const comesLater = (id: string | null | undefined, name: string): boolean => !!raceType(id)?.runs.some((r) => r.later && r.name.toLowerCase() === name.trim().toLowerCase());
