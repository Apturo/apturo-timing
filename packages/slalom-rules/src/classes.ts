/**
 * Classes and ages: the ready-made class list, how a paddler's age is counted for an event, which
 * classes they can enter, and which one to suggest. The suggestion is only a suggestion: paddlers
 * can pick any class they're eligible for, or several.
 *
 * Age is counted the ICF's way by default: the age a paddler reaches in the year of the event,
 * so an under 16 can race until the end of the year of their 16th birthday. A class can instead
 * count age on the day of the event (some national and club classes do).
 */

/** The boats the ready-made list has. An event's own classes can have others, or none. */
export const BOATS = ['K1', 'C1', 'C2'] as const;
export type Boat = (typeof BOATS)[number];

/** Who a class is for. `mixed`: a crew of a woman and a man (C2 mixed); `open`: anyone. */
export const CATEGORIES = ['women', 'men', 'mixed', 'open'] as const;
export type Category = (typeof CATEGORIES)[number];

/** Whether a paddler races in women's or men's classes. */
export const SEXES = ['women', 'men'] as const;
export type Sex = (typeof SEXES)[number];

/**
 * What a paddler usually races, ticked once on their details: most race one (K1M), some more
 * (K1M and C1M). Each event then suggests the class in each of these boats that fits their age.
 */
export const RACES = [
  { code: 'K1W', boat: 'K1', sex: 'women', label: 'K1 women' },
  { code: 'K1M', boat: 'K1', sex: 'men', label: 'K1 men' },
  { code: 'C1W', boat: 'C1', sex: 'women', label: 'C1 women' },
  { code: 'C1M', boat: 'C1', sex: 'men', label: 'C1 men' },
  { code: 'C2X', boat: 'C2', sex: null, label: 'C2 mixed' },
] as const satisfies readonly { code: string; boat: string; sex: Sex | null; label: string }[];
export type RaceCode = (typeof RACES)[number]['code'];
export const RACE_CODES = RACES.map((r) => r.code) as [RaceCode, ...RaceCode[]];

/**
 * Women's or men's classes, from what they race: null if only mixed (C2 mixed), and an error if
 * both women's and men's are ticked.
 */
export function sexOfRaces(codes: readonly string[]): Sex | null {
  const sexes = new Set(RACES.filter((r) => codes.includes(r.code) && r.sex).map((r) => r.sex));
  if (sexes.size > 1) throw new RangeError('Tick women\'s or men\'s classes, not both.');
  return ([...sexes][0] as Sex | undefined) ?? null;
}

/** The boats of what they race, in the list's order: ['K1', 'C1']. */
export const boatsOfRaces = (codes: readonly string[]): string[] => [...new Set(RACES.filter((r) => codes.includes(r.code)).map((r) => r.boat))];

/** How age is counted: reached in the year of the event (the ICF's rule), or on the day. */
export const AGE_BY = ['year', 'day'] as const;
export type AgeBy = (typeof AGE_BY)[number];

/** What decides who can enter a class. Null limits: no limit. A class with no boat or category takes anyone. */
export interface ClassRule {
  boat: string | null;
  category: Category | null;
  /** The youngest age (counted as `ageBy` says) that can enter, inclusive: 35 for masters. */
  minAge: number | null;
  /** The oldest age that can enter, inclusive: 16 for under 16 (by year: up to the year of the 16th birthday). */
  maxAge: number | null;
  ageBy: AgeBy;
}

export interface ClassTemplate extends ClassRule {
  /** Short, as shown on the run sheet and start lists: "K1W U16". */
  name: string;
  /** In words, for the event page: "K1 women, under 16". */
  title: string;
  /** The ICF's own classes, or common national and club ones. */
  group: 'icf' | 'national';
}

const CAT_LETTER: Record<'women' | 'men', string> = { women: 'W', men: 'M' };
const AGE_GROUPS: { suffix: string; words: string; minAge: number | null; maxAge: number | null; group: 'icf' | 'national' }[] = [
  { suffix: '', words: '', minAge: null, maxAge: null, group: 'icf' },
  { suffix: ' U23', words: 'under 23', minAge: null, maxAge: 23, group: 'icf' },
  { suffix: ' Junior', words: 'junior', minAge: null, maxAge: 18, group: 'icf' },
  { suffix: ' U16', words: 'under 16', minAge: null, maxAge: 16, group: 'icf' },
  { suffix: ' Masters', words: 'masters', minAge: 35, maxAge: null, group: 'icf' },
  { suffix: ' U14', words: 'under 14', minAge: null, maxAge: 14, group: 'national' },
  { suffix: ' U12', words: 'under 12', minAge: null, maxAge: 12, group: 'national' },
];

/**
 * The ready-made classes: the ICF's slalom classes (K1 and C1 for women and men, senior, under
 * 23, junior, under 16 and masters, and C2 mixed) and common national ones (under 14, under 12,
 * and open K1 and C1 for anyone). An event ticks the ones it offers, renames them or adds its own.
 */
export const CLASS_LIST: readonly ClassTemplate[] = [
  ...(['K1', 'C1'] as const).flatMap((boat) => (['women', 'men'] as const).flatMap((cat) => AGE_GROUPS.map((g) => ({
    name: `${boat}${CAT_LETTER[cat]}${g.suffix}`,
    title: `${boat} ${cat}${g.words ? `, ${g.words}` : ''}`,
    boat, category: cat, minAge: g.minAge, maxAge: g.maxAge, ageBy: 'year' as const, group: g.group,
  })))),
  { name: 'C2X', title: 'C2 mixed', boat: 'C2', category: 'mixed', minAge: null, maxAge: null, ageBy: 'year', group: 'icf' },
  { name: 'K1 Open', title: 'K1, open to anyone', boat: 'K1', category: 'open', minAge: null, maxAge: null, ageBy: 'year', group: 'national' },
  { name: 'C1 Open', title: 'C1, open to anyone', boat: 'C1', category: 'open', minAge: null, maxAge: null, ageBy: 'year', group: 'national' },
];

/** The ready-made class with this name (ignoring case), if there is one. */
export const templateFor = (name: string): ClassTemplate | undefined => CLASS_LIST.find((t) => t.name.toLowerCase() === name.trim().toLowerCase());

/** How many paddlers a boat takes: 2 for a C2 (a crew), 1 otherwise. */
export const crewOf = (boat: string | null): number => (boat && /^[CK]2$/i.test(boat) ? 2 : 1);

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
function parts(d: string): [number, number, number] {
  const m = ISO_DATE.exec(d);
  if (!m) throw new RangeError(`Not a date (YYYY-MM-DD): ${d}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * A paddler's age for an event. By year: the age they reach in the event's year (the year minus
 * the year of birth). On the day: their age in whole years on the event's date.
 */
export function ageFor(birthDate: string, eventDate: string, by: AgeBy = 'year'): number {
  const [by1, bm, bd] = parts(birthDate), [ey, em, ed] = parts(eventDate);
  const inYear = ey - by1;
  if (by === 'year') return inYear;
  return em > bm || (em === bm && ed >= bd) ? inYear : inYear - 1;
}

/** The age limits allow this paddler (a class with limits needs a date of birth). */
export function fitsAge(rule: ClassRule, birthDate: string | null, eventDate: string): boolean {
  if (rule.minAge === null && rule.maxAge === null) return true;
  if (!birthDate) return false;
  const age = ageFor(birthDate, eventDate, rule.ageBy);
  return (rule.minAge === null || age >= rule.minAge) && (rule.maxAge === null || age <= rule.maxAge);
}

/** Women's classes take women, men's classes men; mixed, open and classes with no category take anyone. */
export function fitsCategory(rule: ClassRule, sex: Sex | null): boolean {
  if (rule.category === 'women' || rule.category === 'men') return sex === rule.category;
  return true;
}

export interface Paddler { birthDate: string | null; sex: Sex | null }

/** The paddler can enter the class at an event on this date. */
export const eligible = (rule: ClassRule, p: Paddler, eventDate: string): boolean => fitsCategory(rule, p.sex) && fitsAge(rule, p.birthDate, eventDate);

/** How narrow a class is: a smaller age span first, then a women's or men's class before mixed and open ones. */
function narrowness(r: ClassRule): [number, number] {
  const span = (r.maxAge ?? 120) - (r.minAge ?? 0);
  const cat = r.category === 'women' || r.category === 'men' ? 0 : r.category === 'mixed' ? 1 : 2;
  return [span, cat];
}

/** The event's classes this paddler can enter, narrowest first. */
export function eligibleClasses<T extends ClassRule>(classes: readonly T[], p: Paddler, eventDate: string): T[] {
  return classes.filter((c) => eligible(c, p, eventDate)).sort((a, b) => {
    const [x1, x2] = narrowness(a), [y1, y2] = narrowness(b);
    return x1 - y1 || x2 - y2;
  });
}

/**
 * The classes to suggest for a paddler entering an event: for each boat they raced last time (in
 * the order they entered them), the same class if it's here and they can still enter it,
 * otherwise the narrowest class in that boat they can enter, which moves them up an age group
 * once they've outgrown one (under 16 to junior, junior to under 23…). `usual`: what they've
 * ticked that they usually race (RACES codes): only those boats, and each of them even the first
 * time. Without it, the boats they raced last time.
 */
export function suggestClasses<T extends ClassRule & { name: string }>(
  classes: readonly T[], p: Paddler, eventDate: string, raced: readonly { name: string; boat: string | null }[], usual: readonly string[] = [],
): T[] {
  const can = eligibleClasses(classes, p, eventDate);
  const usualBoats = boatsOfRaces(usual).map((b) => b.toLowerCase());
  const last = usualBoats.length
    ? [...raced.filter((l) => l.boat && usualBoats.includes(l.boat.toLowerCase())), ...boatsOfRaces(usual).map((boat) => ({ name: '', boat }))]
    : raced;
  const out: T[] = [];
  const boats = new Set<string>();
  for (const l of last) {
    const same = can.find((c) => l.name && c.name.toLowerCase() === l.name.toLowerCase());
    const boat = same?.boat ?? l.boat;
    if (boat === null || boats.has(boat.toLowerCase())) { if (same && !out.includes(same)) out.push(same); continue; }
    boats.add(boat.toLowerCase());
    const pick = same ?? can.find((c) => c.boat?.toLowerCase() === boat.toLowerCase());
    if (pick && !out.includes(pick)) out.push(pick);
  }
  return out;
}

/**
 * Who a class is for, in words, for the event page: "Women, born 2011 or later" (by year, with
 * the event's date) or "Women, 16 or younger on the day".
 */
export function describeRule(r: ClassRule, eventDate: string | null): string {
  const who = r.category === 'women' ? 'Women' : r.category === 'men' ? 'Men' : r.category === 'mixed' ? 'A woman and a man' : 'Anyone';
  if (r.minAge === null && r.maxAge === null) return who;
  const year = eventDate ? parts(eventDate)[0] : null;
  const bits: string[] = [];
  if (r.ageBy === 'year' && year !== null) {
    if (r.maxAge !== null) bits.push(`born ${year - r.maxAge} or later`);
    if (r.minAge !== null) bits.push(`born ${year - r.minAge} or earlier`);
  } else if (r.ageBy === 'year') {
    if (r.maxAge !== null) bits.push(`${r.maxAge} or younger during the year`);
    if (r.minAge !== null) bits.push(`${r.minAge} or older during the year`);
  } else {
    if (r.maxAge !== null) bits.push(`${r.maxAge} or younger on the day`);
    if (r.minAge !== null) bits.push(`${r.minAge} or older on the day`);
  }
  return `${who}, ${bits.join(' and ')}`;
}
