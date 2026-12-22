# Slalom race compiler: storage and working together

_Plan, December 2026. Status: **draft for discussion**, nothing built. This replaces the "every decision is saved and results are recalculated from them" idea in the race control section of [design.md](design.md)._

The slalom race compiler (race control) is the canoe slalom program: start lists, run times, gate penalties, totals, ranks and promotion. Its hardest requirement isn't the rules. It's **many people changing the same competitor's run at the same moment without getting in each other's way.**

## Who works on one run at once

When a boat goes down the course, all of these can be changing its run within the same minute:

- the **start** and **finish** operators in the timing shed (start and finish times, false starts, missed beams);
- up to **five gate judges**, one per section of the course, each entering penalties for their own gates;
- the **penalty controller**, checking and correcting any gate;
- other officials **tidying up**: a DNF, a wrong bib, a note.

That's up to nine people on one row. None of them should ever wait for another, and one person's change should only be refused when someone else changed **the very same value** after they last saw it.

## Why not the race sheet's design

The ledger console's race sheet is event-sourced: one append-only log of actions per event, and the sheet is worked out by replaying the whole log over the impulses on every change and every screen. That's right for a small, sport-agnostic sheet, but not here:

- **Everything on an event goes one at a time.** Each change locks the event, replays it and checks it. A judge's penalty would queue behind a finish-time fix on another boat.
- **It slows down with the size of the race.** A change costs a full replay, which grows with the number of boats and times.
- **Its optimistic lock can't be narrow enough.** It works out what changed by comparing two replays, and it can't tell "gate 7" apart from "the finish" cheaply.

So the compiler uses **ordinary tables that are changed in place**, with a version on every value, and **only the ledger's impulse table stays append-only**. History is kept beside the values, not instead of them.

## The model: a row per run, a cell per value

What people see, and what the API returns, is **one row per competitor run**: bib, name, class, start, splits, finish, the gate penalties, status, and the worked-out run time, penalty total, total and rank.

Underneath, every value anyone can change is a **cell** with its own version, stored so that changing one cell never writes to another:

| Table | One row per | Holds | Version on |
| --- | --- | --- | --- |
| `runs` | competitor run | event, phase (e.g. Heats run 1), class, competitor, bib, start order, scheduled start | each editable field: bib, status (DNS/DNF/DSQ), order, note |
| `run_times` | run × timing point (start, split 1, split 2, finish) | the time (exact, as the Timy gave it), the ledger impulse it came from (seq), how it got there (auto, moved, keyed in), which channel (primary, backup, button) | the cell |
| `penalties` | run × gate | 0, 2, 50 or not entered yet; who entered it and from which device | the cell |
| `cell_history` | change | every cell change: which cell, old value, new value, new version, who, which device, when, why (e.g. "undo") | (append-only) |

Why times and penalties are rows of their own, not columns on `runs`:

- **Changing a penalty never writes to the run row.** Two people never lock or overwrite the same database row unless they're changing the same value.
- **Courses differ.** The number of gates (up to about 25) and splits changes from course to course; a row per gate needs no schema change.
- **Nothing gets written back stale.** With one wide row, a screen that saves "the whole run" could put back an old finish time while saving a penalty. Here a save only ever names one cell.

**Worked-out values are never stored as something you can edit.** Run time, penalty total, total, rank and promotion are calculated when they're read (by `packages/slalom-rules`), so fixing a finish time doesn't touch the total, the rank or any penalty, and can't conflict with them. For races of up to 1,000 competitors, ranking on every read is cheap. If it ever isn't, a cache that's rebuilt after changes is enough; it's never what people edit.

## Changing a cell: the optimistic lock

Every change says which cell, the new value and **the version the person last saw**:

```sql
-- A penalty: the first entry creates the cell, later ones need the version they saw.
INSERT INTO slalom.penalties (run_id, gate, value, version, by_user, device)
VALUES ($run, $gate, $value, 1, $user, $device)
ON CONFLICT (run_id, gate) DO UPDATE
  SET value = excluded.value, version = penalties.version + 1, by_user = excluded.by_user, device = excluded.device
  WHERE penalties.version = $seen
RETURNING version;
```

- **It matched:** the change is saved together with its `cell_history` row in one short transaction, and everyone gets it straight away.
- **No row came back:** someone changed that cell since. The change is refused with the cell's current value, who changed it and when, e.g. *"Sam set gate 7 to 50 a moment ago."* The screen shows the current value and the person decides.
- **Same value as now:** treated as success, not a conflict (two judges both enter 2 at gate 7, a tablet resends after a dropped connection).

Each change locks one database row for about a millisecond. A finish time and a penalty on the same run are different rows, so they never wait for each other or conflict. Nine people on one run means nine independent single-row writes.

## Times from the ledger

The compiler follows the ledger's impulses for its event's timers, as the race sheet does, but places them **once, when they arrive**, and stores the result:

- **One placer per event** takes impulses in ledger order and decides each one's run and timing point by the start-order rules (next boat to start; first boat on the course without a finish). Only the placer makes automatic placements, so they never race each other.
- **It only fills an empty cell.** The write is conditional on the cell not existing (or not having been touched by a person). If an operator has already keyed in or moved a time there, the impulse goes to the list of times not on a boat instead of overwriting them.
- **Times stay where they land** without anything extra: a stored time doesn't move when something else on the sheet changes.
- **Primary, backup and button** for the same crossing (within 1 s) are grouped by the placer: the cell takes the highest-priority channel that fired, and upgrades from button to beam if the beam's impulse arrives a moment later, but only if nobody has changed the cell since the placer last wrote it.
- **Moving or swapping** a time between runs is a change to two cells, each with the version the person saw, in one transaction: both succeed or neither does.
- **The "next boat" markers** are small rows with versions too, one per timing point and phase.
- Each time cell keeps a copy of the time as well as the impulse seq, so results don't depend on the ledger keeping impulses beyond its three months.

## Undo and history

- `cell_history` records every change and is never changed itself. It answers "who changed gate 7 on bib 12, and when", and feeds an audit view per run.
- **Undo is per person and per cell:** it puts back the old value of your last change, with the optimistic lock (the version your change created). If someone has changed that cell since, the undo is refused like any other stale change, rather than wiping out their work.
- Undo of a move or swap reverses both cells together.

## Live updates

- Every saved change sends a small patch: cell, value, version, who. Screens apply it to their copy; nothing is replayed.
- Each history row has an increasing number per event, so a screen that reconnects asks for "changes after N" and catches up.
- The site agent (start clock, GAZ boards) and public live results follow the same stream.

## Gate judges' tablets

- Each tablet is set up for **one section** (for example gates 1 to 5) and shows only those gates, so judges don't normally share cells. The penalty controller can change any gate.
- Tablets work **offline**: each entry is queued with an id chosen on the tablet (so a resend is stored once) and the version the judge saw.
- When a queued entry arrives:
  - the cell is unchanged since the judge saw it: it's saved;
  - it now holds the same value: nothing to do;
  - someone else changed it meanwhile (usually the penalty controller): **the controller's value stands**, and the judge's entry goes to the controller's list of conflicts to look at, with both values. Nothing is lost.

## What this costs, compared with the race sheet

- **No full history replay.** "What did the sheet look like at 10:42?" isn't free any more. `cell_history` can answer it for a run, which is what officials actually ask.
- **Placement rules apply when a time arrives**, not on every read. If the rules change, old races keep the times they were given, which is what you want for results that have been published.
- **More tables and more careful writes.** Every write path must name exactly one cell (or one pair for a move) and its version. This lives in one service, with tests for each conflict.

## Phases

1. **Runs and times.** Events, classes, phases, start lists (pasted or from MCP), the placer, the timing shed screen, cell locking, history, undo, live updates.
2. **Penalties.** The tablet web app (offline queue, sections), the penalty controller's screen and conflict list.
3. **Results.** Totals, ranks, promotion to semi-finals and finals, team events, results publishing and ICF formats.
4. **The site agent.** Start clock and GAZ boards at the course.

## Open questions

1. **Where it runs.** The design so far keeps race control as its own app with its own database, separate from the ledger. It also needs sign-in, people, sites and the uploaders' impulses, which the ledger already has. Recommendation: its own app (`apps/slalom`) and its own Postgres schema, signing in with the same accounts and reading impulses over the ledger's API, deployed alongside the ledger on Apturo's hosting.
2. **One judge per gate, or two?** If two judges can mark the same gate independently and the controller picks, penalties need a row per judge plus the official value. The plan above assumes one judge per gate.
3. **Do penalties need approving** by the controller before they count in results, or do they count when entered (with the controller correcting)?
4. **Sections:** are they fixed per course (set up once at the site), or set per event?
5. **Do officials want the refused change kept for them** (e.g. "Use mine instead" next to the message), or is showing the current value enough?
