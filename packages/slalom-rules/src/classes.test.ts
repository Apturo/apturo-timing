import { describe, expect, it } from 'vitest';
import { ageFor, boatsOfRaces, CLASS_LIST, crewOf, describeRule, eligible, eligibleClasses, sexOfRaces, suggestClasses, templateFor } from './classes.js';

const t = (name: string) => templateFor(name)!;

describe('the ready-made class list', () => {
  it('has the ICF classes and common national ones, with short names that fit a class name', () => {
    const names = CLASS_LIST.map((c) => c.name);
    for (const n of ['K1W', 'K1M', 'C1W', 'C1M', 'C2X', 'K1W U23', 'C1M Junior', 'K1M U16', 'C1W Masters', 'K1W U14', 'K1M U12', 'K1 Open']) expect(names).toContain(n);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    expect(Math.max(...names.map((n) => n.length))).toBeLessThanOrEqual(24);
    expect(t('k1w junior')).toMatchObject({ title: 'K1 women, junior', maxAge: 18, ageBy: 'year', group: 'icf' });
    expect(t('K1M U14').group).toBe('national');
  });
  it('knows a C2 takes a crew of two', () => {
    expect(crewOf('C2')).toBe(2);
    expect(crewOf('K1')).toBe(1);
    expect(crewOf(null)).toBe(1);
  });
});

describe('age', () => {
  it('counts the ICF way by default: the age reached in the year of the event', () => {
    // Born 31 December 2011: 16 for the whole of 2027, even on 1 January.
    expect(ageFor('2011-12-31', '2027-01-01')).toBe(16);
    expect(ageFor('2011-12-31', '2027-01-01', 'day')).toBe(15);
    expect(ageFor('2011-03-07', '2027-03-07', 'day')).toBe(16);
    expect(ageFor('2011-03-08', '2027-03-07', 'day')).toBe(15);
  });
  it('lets an under 16 race until the end of the year of their 16th birthday', () => {
    const p = { birthDate: '2011-02-01', sex: 'women' as const };
    expect(eligible(t('K1W U16'), p, '2027-12-31')).toBe(true);
    expect(eligible(t('K1W U16'), p, '2028-01-01')).toBe(false);
    expect(eligible(t('K1W Masters'), { birthDate: '1992-12-31', sex: 'women' }, '2027-01-05')).toBe(true);
    expect(eligible(t('K1W Masters'), { birthDate: '1993-01-01', sex: 'women' }, '2027-12-31')).toBe(false);
  });
  it('needs a date of birth for a class with age limits, but not for one without', () => {
    expect(eligible(t('K1M Junior'), { birthDate: null, sex: 'men' }, '2027-03-07')).toBe(false);
    expect(eligible(t('K1M'), { birthDate: null, sex: 'men' }, '2027-03-07')).toBe(true);
  });
  it('keeps women\'s and men\'s classes apart; mixed, open and plain classes take anyone', () => {
    const w = { birthDate: '1990-01-01', sex: 'women' as const };
    expect(eligible(t('K1M'), w, '2027-03-07')).toBe(false);
    expect(eligible(t('C2X'), w, '2027-03-07')).toBe(true);
    expect(eligible(t('K1 Open'), w, '2027-03-07')).toBe(true);
    expect(eligible({ boat: null, category: null, minAge: null, maxAge: null, ageBy: 'year' }, { birthDate: null, sex: null }, '2027-03-07')).toBe(true);
  });
});

describe('suggesting a class', () => {
  const event = CLASS_LIST.filter((c) => ['K1W', 'K1W Junior', 'K1W U16', 'K1W U14', 'K1M', 'K1M Junior', 'C1W', 'C1W Junior', 'K1 Open', 'K1W Masters'].includes(c.name));
  const girl = { birthDate: '2012-06-01', sex: 'women' as const }; // 15 in 2027

  it('suggests the narrowest age group in the boat picked the first time', () => {
    expect(suggestClasses(event, girl, '2027-03-07', [{ name: '', boat: 'K1' }]).map((c) => c.name)).toEqual(['K1W U16']);
    expect(eligibleClasses(event, girl, '2027-03-07').map((c) => c.name)).toEqual(['K1W U16', 'K1W Junior', 'C1W Junior', 'K1W', 'C1W', 'K1 Open']);
  });
  it('suggests last time\'s classes again, moved up an age group once outgrown', () => {
    // Raced K1W U14 and C1W Junior last year; now 15: U14 is outgrown, so U16; C1W Junior still fits.
    const last = [{ name: 'K1W U14', boat: 'K1' }, { name: 'C1W Junior', boat: 'C1' }];
    expect(suggestClasses(event, girl, '2027-03-07', last).map((c) => c.name)).toEqual(['K1W U16', 'C1W Junior']);
    // A senior who chose the open class keeps it.
    expect(suggestClasses(event, { birthDate: '1990-01-01', sex: 'women' }, '2027-03-07', [{ name: 'K1 Open', boat: 'K1' }]).map((c) => c.name)).toEqual(['K1 Open']);
    // Into masters at 35 (born 1992, racing in 2027), unless they raced senior K1W last time.
    expect(suggestClasses(event, { birthDate: '1992-05-01', sex: 'women' }, '2027-03-07', [{ name: '', boat: 'K1' }]).map((c) => c.name)).toEqual(['K1W Masters']);
    expect(suggestClasses(event, { birthDate: '1992-05-01', sex: 'women' }, '2027-03-07', [{ name: 'K1W', boat: 'K1' }]).map((c) => c.name)).toEqual(['K1W']);
  });
  it('follows the boats they usually race, even the first time', () => {
    expect(suggestClasses(event, girl, '2027-03-07', [], ['K1W']).map((c) => c.name)).toEqual(['K1W U16']);
    expect(suggestClasses(event, girl, '2027-03-07', [], ['K1W', 'C1W']).map((c) => c.name)).toEqual(['K1W U16', 'C1W Junior']);
    // Raced C1 last time but no longer ticks it: only K1, and last time's K1 class where it still fits.
    const last = [{ name: 'K1 Open', boat: 'K1' }, { name: 'C1W Junior', boat: 'C1' }];
    expect(suggestClasses(event, girl, '2027-03-07', last, ['K1W']).map((c) => c.name)).toEqual(['K1 Open']);
  });
  it('works out women\'s or men\'s classes from what they race', () => {
    expect(sexOfRaces(['K1M', 'C1M'])).toBe('men');
    expect(sexOfRaces(['K1W', 'C2X'])).toBe('women');
    expect(sexOfRaces(['C2X'])).toBeNull();
    expect(() => sexOfRaces(['K1W', 'C1M'])).toThrow(/not both/);
    expect(boatsOfRaces(['C2X', 'K1M', 'C1M'])).toEqual(['K1', 'C1', 'C2']);
  });
  it('suggests nothing for a boat the event doesn\'t offer them', () => {
    expect(suggestClasses(event, { birthDate: '1990-01-01', sex: 'men' }, '2027-03-07', [{ name: 'C1M', boat: 'C1' }])).toEqual([]);
  });
});

describe('who a class is for, in words', () => {
  it('gives years of birth for classes counted by year, and ages for ones counted on the day', () => {
    expect(describeRule(t('K1W U16'), '2027-03-07')).toBe('Women, born 2011 or later');
    expect(describeRule(t('C1M Masters'), '2027-03-07')).toBe('Men, born 1992 or earlier');
    expect(describeRule({ ...t('K1M U14'), ageBy: 'day' }, '2027-03-07')).toBe('Men, 14 or younger on the day');
    expect(describeRule(t('C2X'), null)).toBe('A woman and a man');
    expect(describeRule(t('K1 Open'), '2027-03-07')).toBe('Anyone');
  });
});
