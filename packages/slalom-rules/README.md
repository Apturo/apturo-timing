# slalom-rules

Canoe slalom competition rules in one place, separate from any screen or device: classes and ages, penalties and totals, ranking, results, and who goes through from heats to semi-finals and finals. Pure functions with tests, no I/O. Rules that vary between competitions are choices, not code. Team events aren't built yet.

## Classes and ages (`classes.ts`)

- **The ready-made class list** (`CLASS_LIST`): the ICF's slalom classes (K1 and C1 for women and men: senior, under 23, junior, under 16 and masters; C2 mixed) and common national ones (under 14, under 12, K1 and C1 open), with short names for the run sheet (`K1W U16`) and words for the event page (`K1 women, under 16`). An event ticks the ones it offers, renames them or adds its own.
- **Age** (`ageFor`) is counted the ICF's way unless a class says otherwise: the age a paddler reaches in the year of the event, so an under 16 races until the end of the year of their 16th birthday. A class can count age on the day instead.
- **Who can enter** (`eligible`, `eligibleClasses`): women's classes take women, men's classes men; mixed, open and plain classes take anyone. A class with age limits needs a date of birth.
- **The suggestion** (`suggestClasses`): for each boat raced last time, the same class if it's still open to them, otherwise the narrowest one they can enter in that boat, which moves them up an age group by itself once they've outgrown one. The first time, the paddler picks the boat.

## Start lists from entries

`planStartList(entries, options)` makes a set's first start list: classes in the given order, each drawn (seeded, so a preview and the real thing match) or in the order entered, bibs numbered on (skipping some), start times at an interval with an extra gap between classes, and warnings for anyone starting twice too close together. `lateStart(runs, classId, interval)` places a late entry after the last start of its class with the next bib, moving nobody. `schedSeconds` / `schedText` read and write start times.

## Penalties, totals and the course (`index.ts`, `course.ts`, `judging.ts`)

- **A gate's penalty** is the last entry (`lastPenalty`), or with crowd judging what most judges marked, the lower on a tie, unless an official has ruled (`gatePenalty`).
- **Outstanding gates** (`outstanding`): those a boat has gone past that nobody has marked.
- **Totals** are elapsed plus penalties, exact and never rounded (`total`), and `ranks` places them within each class.
- **Sections** (`course.ts`): splitting a course's gates into judging sections, in course order with none empty. `coverage` (`judging.ts`) says who is judging each one now.

## Results and who goes through (`racetypes.ts`, `results.ts`, `promotion.ts`, `board.ts`)

- **Race types** (`RACE_TYPES`): best of two runs, combined runs, one run, or heats and finals with one or two heat runs. A type says which runs a race starts with and how they count.
- **Results** (`eventResults`) are worked out each time they're read, never stored: each run, and the overall result from the race type. In a combined race, a run with no valid time counts as 500 seconds (`MISSED_RUN`).
- **Who goes through** (`promotionFrom`, `promotionList`): the best of the round before. How many is always the organiser's choice, because the ICF changes its numbers most years, so none are kept here.
- **The live board** (`liveBoard`): places as they stand, and each split against the fastest so far.
