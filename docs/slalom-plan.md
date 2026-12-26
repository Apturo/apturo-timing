# Slalom race compiler: storage and working together

_Plan, December 2026. Status: **agreed**. Phase 1 is built and on Apturo's hosting; phase 2's build order is [below](#phase-2-build-order). See [Decisions](#decisions). This replaces the "every decision is saved and results are recalculated from them" idea in the race control section of [design.md](design.md)._

_The screens are described in [the screen design brief](slalom-ui-brief.md)._

The slalom race compiler (race control) is the canoe slalom program: start lists, run times, gate penalties, totals, ranks and promotion. Its hardest requirement isn't the rules. It's **many people changing the same competitor's run at the same moment without getting in each other's way.**

## Who works on one run at once

When a boat goes down the course, all of these can be changing its run within the same minute:

- the **start** and **finish** operators in the timing shed (start and finish times, false starts, missed beams);
- **gate judges**, one or more for each section of the course, each marking penalties for the gates they can see (with crowd judging, possibly many people per section);
- the **penalty controller**, checking and correcting any gate;
- other officials **tidying up**: a DNF, a wrong bib, a note.

That's nine or more people on one row. None of them should ever wait for another, and one person's change should only be refused when someone else changed **the very same value** after they last saw it.

## Why not the race sheet's design

The ledger console's race sheet is event-sourced: one append-only log of actions per event, and the sheet is worked out by replaying the whole log over the impulses on every change and every screen. That's right for a small, sport-agnostic sheet, but not here:

- **Everything on an event goes one at a time.** Each change locks the event, replays it and checks it. A judge's penalty would queue behind a finish-time fix on another boat.
- **It slows down with the size of the race.** A change costs a full replay, which grows with the number of boats and times.
- **Its optimistic lock can't be narrow enough.** It works out what changed by comparing two replays, and it can't tell "gate 7" apart from "the finish" cheaply.

So the compiler uses **ordinary tables that are changed in place**, with a version on every value, and **only the ledger's impulse table stays append-only**. History is kept beside the values, not instead of them.

## Where it runs

The compiler is **its own app (`apps/slalom`) with its own database**. It never reads the ledger's database: it's an ordinary client of the ledger's HTTP API, like any [timing program](timing-programs.md). So the two can run in different places:

| Ledger | Slalom app | When |
| --- | --- | --- |
| Apturo's (online) | on a laptop at the course | The usual club setup: Timys upload to Apturo, the timing shed runs slalom locally with its own Postgres. |
| Apturo's (online) | Apturo's (online) | Officials and judges anywhere, nothing to install. |
| on the laptop (local mode) | on the same laptop | No internet at the course at all. |

What that means for the slalom app:

- **It connects to a ledger by URL and a read-only key.** It reads the event's impulses (`GET /v1/impulses` from a seq, then the live stream) for the uploaders the event uses. The key can only read impulses and uploaders, never change anything.
- **On Apturo's hosting there's nothing to set up.** The common case is Apturo's ledger with Apturo's hosted slalom app. Apturo sets the key between the two in both deployments' secrets, so it just works: users sign in, pick a site and its uploaders as they do in the ledger console, and times arrive. Users never see a key or a ledger URL.
- **Self-hosted or local:** the organiser makes a read-only key once in the ledger console ("Connect a slalom app") and pastes it, with the ledger's address, into the slalom app's settings.
- **It remembers the last impulse seq it has placed**, so after a dropped connection, a restart or a laptop going to sleep it catches up from there, in order, with nothing missed or doubled.
- **It works without the ledger for a while.** Penalties, start lists, corrections and results all keep working; only new times wait. The timing shed sees that the ledger connection is down and since when, and can key in times from the Timy's printer as usual.
- **Sign-in.** Hosted by Apturo, it uses the same Apturo accounts as the ledger ("Sign in with Apturo", the ledger acting as the sign-in provider), so there's one account, the same passkeys, and the uploaders and sites people already use. Run locally, it has the same two modes as the ledger: local mode (anyone on the course network, who types their name) or network mode with its own accounts.

Judges' phones and tablets **connect straight to the slalom app**: over the course Wi-Fi when it runs on a laptop at the course, or over the internet when it's hosted. Nothing is relayed through the ledger. A slalom app at the course with Apturo's online ledger is the least common setup, but the design must allow for it.

## The model: a row per run, a cell per value

What people see, and what the API returns, is **one row per competitor run** with these columns: bib, name, class, start, splits, finish, **Elapsed**, the gates, **Pen** (total penalties), **Total** (elapsed + penalties), status and rank.

Underneath, every value anyone can change is a **cell** with its own version, stored so that changing one cell never writes to another:

| Table | One row per | Holds | Version on |
| --- | --- | --- | --- |
| `sets` | set of runs (Heats run 1, Semi-final, Final…) | name, order, which is live | the row |
| `gates` | set × gate | gate number, type (downstream, upstream) | the row |
| `sections` | set × section | first and last gate (a run of gates a judge can see from one spot) | the row |
| `runs` | competitor run | set, class, competitor, bib, start order, scheduled start | each editable field: bib, status (DNS/DNF/DSQ), order, note |
| `run_times` | run × timing point (start, split 1, split 2, finish) | the time (exact, as the Timy gave it), the ledger impulse it came from (seq), how it got there (auto, moved, keyed in), which channel (primary, backup, button) | the cell |
| `penalty_marks` | run × gate × judge | that judge's mark: 0, 2 or 50; which device | the cell |
| a ruling (in `penalty_marks`, as an entry of its own) | run × gate | an official's value, when they've set one | the cell |
| `cell_history` | change | every cell change: which cell, old value, new value, new version, who, which device, when, why (e.g. "undo") | (append-only) |

**Gates and sections belong to a set**, because the course can change between sets: the number of gates, and so the sections. A section is a run of gates one judge can see from where they stand (for example gates 1 to 4). A set has between one section and one per gate, though one per gate would be unusual. Changing a set's gates or sections is only allowed before any marks are entered for that set, or for gates that have none.

Why times and marks are rows of their own, not columns on `runs`:

- **A mark never writes to the run row.** Two people never lock or overwrite the same database row unless they're changing the same value.
- **Courses differ.** The number of gates (up to about 25) and splits changes from set to set, so having a row per gate means the schema never has to change.
- **Nothing gets written back stale.** With one wide row, a screen that saves "the whole run" could put back an old finish time while saving a penalty. Here a save only ever names one cell.

**Worked-out values are never stored as something you can edit.** Elapsed, each gate's official penalty, Pen, Total, rank and promotion are calculated when they're read (by `packages/slalom-rules`). Fixing a finish time touches none of them and can't conflict with them. Penalties **count as soon as they're entered**; there's no approval step. For races of up to 1,000 competitors, working these out on every read is cheap. If it ever isn't, a cache that's rebuilt after changes is enough; it's never what people edit.

## Judges, and crowd judging

**Usually the last entry for a gate is its penalty**, whoever made it: a judge, or the timing shed putting one right. That's how every race starts, and it's the way officials are used to. A race can turn on **crowd judging** (Setup › Penalties), and then the majority decides, as below. Everyone's entries are kept either way, so a race can change between the two without losing any.

**Usually judges are invited to the event**, like other officials, and sign in to judge. An event can also **turn on crowd judging**: then anyone who scans the event's judging QR code can judge, with no invitation and no account (they type a name). It's off unless the organiser turns it on.

With crowd judging on, any number of judges, invited or from the crowd, can mark the same gate, each independently, and **the server works out the gate's penalty from the majority**. This is new to Apturo: a race can have its appointed judges, or many more people judging from the bank, and the result is steadier than any one person's call. Every mark counts the same, and there's no removing a judge: one odd judge is outvoted, and the controller can rule on any gate.

- **Each judge's mark is their own cell** (`penalty_marks`, run × gate × judge). Only that judge writes it, so judges can never conflict with each other, however many there are. A judge can change their own mark; the lock only matters if they do it from two devices at once.
- **A gate's penalty is worked out on read:**
  1. If the penalty controller has ruled on it (crowd judging), that's the penalty.
  2. Otherwise, the last entry; with crowd judging, the value most judges gave.
  3. If there are no marks yet, the gate is blank and counts as 0 in Pen until marked, shown as not yet judged.
  4. On a tie, **the lower value counts** (the benefit of the doubt goes to the athlete), and the gate is flagged for the controller.
- **The controller sees the vote**, for example "50: 3, 2: 1", with gates that split or tie highlighted, and can rule with one tap. A ruling is a cell with its own version, so two controllers can't overwrite each other without being told.
- **Judges don't see each other's marks** on their tablets, so each call is independent.
- The majority and tie rules live in `packages/slalom-rules` with tests, like every other rule.

**Built 26 December 2026:** the race's **Judging** tab, for its officials. It lists the gates where crowd judges disagree (ties first) with who marked what, and a one-tap ruling; the boats that have gone past a gate nobody has marked, to radio or enter there; and who is judging each section now, with the gates nobody is on. A judge's phone says which gates it's on as it asks for the race, and counts as away once it hasn't for 45 seconds. A ruling isn't a vote, and more marks don't change it. If crowd judging is turned off later, it stands as an entry made at that time, like any other.

## Changing a cell: the optimistic lock

Every change says which cell, the new value and **the version the person last saw**:

```sql
-- A judge's mark: the first creates the cell, later ones need the version they saw.
INSERT INTO slalom.penalty_marks (run_id, gate, judge_id, value, version, device)
VALUES ($run, $gate, $judge, $value, 1, $device)
ON CONFLICT (run_id, gate, judge_id) DO UPDATE
  SET value = excluded.value, version = penalty_marks.version + 1, device = excluded.device
  WHERE penalty_marks.version = $seen
RETURNING version;
```

- **It matched:** the change is saved together with its `cell_history` row in one short transaction, and everyone gets it straight away.
- **No row came back:** someone changed that cell since. The change is refused, and the screen shows the cell's **current value**, who set it and when, e.g. *"Sam set the finish to 10:02:41.12 a moment ago."* The person looks and decides; nothing more is offered.
- **Same value as now:** treated as success, not a conflict (a tablet resends after a dropped connection, two people make the same fix).

Each change locks one database row for about a millisecond. A finish time, a judge's mark at gate 7 and a ruling at gate 3 on the same run are three different rows, so they never wait for each other or conflict.

## Times from the ledger

The compiler follows the ledger's impulses for its event's uploaders, and places them **once, when they arrive**, storing the result:

- **One placer per event** takes impulses in ledger order and decides each one's run and timing point by the start-order rules (next boat to start; first boat on the course without a finish). Only the placer makes automatic placements, so they never race each other.
- **It only fills an empty cell.** If an operator has already keyed in or moved a time there, the impulse goes to the list of times not on a boat instead of overwriting it.
- **Times stay where they land** without anything extra: a stored time doesn't move when something else changes.
- **Primary, backup and button** for the same crossing (within 1 s) are grouped by the placer. The cell takes the highest-priority channel that fired, and upgrades from button to beam if the beam's impulse arrives a moment later, but only if nobody has changed the cell since the placer last wrote it.
- **Times that arrive late** (the ledger link was down, an uploader queued them) are placed by their Timy time, not their arrival, so a backlog lands on the right boats. If an operator has keyed a time in meanwhile, the late impulse goes to the list instead, and the operator can swap it in.
- **Moving or swapping** a time between runs changes two cells, each with the version the person saw, in one transaction: both succeed or neither does.
- **The "next boat" markers** are small rows with versions too, one per timing point and set.
- Each time cell keeps a copy of the time as well as the impulse seq, so results don't depend on the ledger keeping impulses beyond its three months, or on the ledger being reachable at all once a race is done.

### The same rules as the ledger console's race sheet

Everything about times works **exactly as it does on the ledger console's race sheet**, so an operator who has used one can use the other, and a club moving from Excel to the slalom app learns nothing new:

- **Columns and crossings:** start, split and finish columns, each with channels in priority order (primary › backup › button); impulses within 1 s are one crossing; cell colours show the source (backup, button, keyed in).
- **Markers:** a marker shows where the next start and the next finish will land; **click a cell to move the marker there** (boats skipped show DNS); click the marked cell to **pause** that column (times are kept but land on no boat) and again to resume.
- **Fixing times:** **×** clears a cell and leaves it open for the right time; right-click → **False time** voids a splash; **drag** a time to another boat to move it, or onto another boat's time to swap; **Recover time** lists every crossing on that column's channels around the boat, with each channel's time and a **probable time**; **key in** a backup time (time of day or run time), which replaces a time already in the cell.
- **Every time stays where it landed:** only an arriving impulse or a person puts a time in a cell. With stored cells this is how storage works anyway, rather than something added on top.
- **The start list:** paste from Excel (with or without bibs, with names), **drag a boat** to another place in the start order (times stay with their boats), move or remove rows from the bib's menu, **Bibs…** to renumber, **Start times…** (first start and interval) and **Delay from here**, reruns and run labels, a new set copied from another set.
- **Order warnings, DNS/DNF, the start countdown** (green dot, optional beeps), **Stop**, **Make live**, **Undo** of your own last change, the ready check, the Activity view and **Swap** for a failed Timy.

**One implementation of the rules.** The pure rules (grouping impulses into crossings, which boat a marker points at and where a time lands, the probable time, order warnings, the running clock past midnight, converting a keyed-in run time, pasting and renumbering bibs) move out of the ledger console's code into a shared package that both apps use, with the tests that already cover them. The ledger console applies them by replaying its log; the slalom app's placer applies the same functions once, as each impulse arrives, and stores the result. The screens share components too (time cells and their colours, Recover time, key in), so a fix in one is a fix in both.

What's different is only what slalom adds (gates, penalties, classes, entries, reports) and what it doesn't need: **no Copy, lock on copy or auto-hide copied rows**, which exist for pasting into Excel. Pasting from Excel stays only as a helper for making a start list.

## Undo and history

- `cell_history` records every change and is never changed itself. It answers "who changed gate 7 on bib 12, and when", and feeds an audit view per run.
- **Undo is per person and per cell:** it puts back the old value of your last change, with the optimistic lock (the version your change created). If someone has changed that cell since, the undo is refused like any other stale change, rather than wiping out their work.
- Undo of a move or swap reverses both cells together.

## Live updates

- Every saved change sends a small patch: cell, value, version, who. Screens apply it to their copy; nothing is replayed.
- Each history row has an increasing number per event, so a screen that reconnects asks for "changes after N" and catches up.
- The site agent (start clock, GAZ boards) and public live results follow the same stream.

## Judges' tablets and phones

**Built 26 December 2026** as a page of the slalom app (`#/judge/<code>`), with nothing to install:

- A lead makes the race's **judging code** in Setup › Penalties (a link and QR code). Opening it gives that phone a pass that only works for that race's penalties. A judge isn't one of the race's people, so the run sheet, times, start lists and setup stay closed to them.
- With crowd judging on, a name is enough. Otherwise judges sign in with Apturo first. (On a laptop at the course a name is always enough, and anyone on its network can open the whole app, as always in local mode.)
- With sections, a judge chooses a section; without, the gates they can see. Gates show their numbers only, not upstream or downstream.
- Each tap is kept on the phone until the app has it, with when it was tapped, so a penalty that arrives late never replaces a newer one. The page has to stay open while there's no signal: it can't be loaded again until there is some.
- With crowd judging a judge sees only their own marks. Otherwise they see what each gate says now, and when someone else entered it.
- Making a new code, or stopping judging, ends every phone's pass. The penalties stay.

- A judge picks (or is given) **a section of the current set**, and their screen shows only those gates. When the next set has different gates or sections, they pick again.
- Entering a mark is one tap per gate: clear (0), touch (2) or missed (50).
- Tablets work **offline**: each mark is queued with an id chosen on the device (so a resend is stored once) and the version the judge saw. Because a judge only ever writes their own marks, a queued mark can only clash with their own mark made from another device.
- The penalty controller can mark or rule on any gate.

### Who hasn't marked which boat

The most common call from the timing shed is "Section 2, we don't have your marks for 12 and 13". So the run sheet shows, at a glance, which sections have marked which boats:

- **Gates are grouped into their sections** (swimlanes), when the set has sections, with each gate's number above its column.
- A gate is **outstanding** for a boat once the boat has gone past its section (it has finished, or a later section has marked it) and nobody has marked that gate. Outstanding gate cells are coloured on the row, and the boat's total and rank are shown as provisional ("waiting on S2"). No judges' names and no extra buttons: the colour is enough, and the shed radios the section.
- Outstanding is worked out from the marks, never stored, so it clears itself the moment a mark arrives.
- **The rest clear:** when penalties come in on paper, the shed enters the touches, then presses **Rest clear** at the end of the boat's gates: every gate with nothing entered becomes 0, as one change (one Undo). Gates with an entry are left alone. There's no confirmation.
- **The shed can enter a penalty itself:** clicking a gate cell offers 0, 2 or 50 (for a judge who radios it in). It's saved as that person's entry, labelled as entered in the timing shed, and counts like any other: the last one, or with crowd judging one mark among the rest.

## Formats and promotion: reports, and Claude for the rules

The ICF changes how competitors progress almost every year, and national federations and clubs run their own variations. Software that builds the formats into its code has to be changed every season. So the compiler **keeps the part that never changes fixed, and treats everything else as reports and decisions**.

### What the rules look like now

From the ICF Canoe Slalom Competition Rules 2025 and the 2026 rules appendices:

- **World Championships (2026):** heats, semi-final and final; 30 go from the heats to the semi-final and 12 from the semi-final to the final. Fewer than 31 starters: no heats, everyone starts in the semi-final. Fewer than 13: a final only.
- **World Cups and ranking races (2026):** one heat run, then 12 go to the final.
- **Olympic Games:** two heat runs, and the **better** of the two decides who goes to the semi-final (ties are broken by the other run). How many go through depends on the entries (15 for 17 to 18 entries, up to 24 for 27 or more), then 12 to the final.
- **International level 4** (and most national and club racing): the organiser chooses, for example two runs where the better one counts, one heat run and a final, or heats, semi-final and final, with the numbers published in the invitation.
- **Overall results:** finalists are ranked by the final, then the others by the semi-final, then the rest by the heats.
- **Start order:** the first phase is in reverse world-ranking order (unranked athletes first, drawn); **each later phase starts in reverse order of the previous phase's results**. At World Championships, bibs are numbered by rank.
- **Ties and invalid runs:** a tie at a qualifying place is broken by world ranking. DNF, DSQ and DNS are ranked in that order, after the valid results. DQB removes the athlete from the whole competition.
- **The progression numbers are published once a year in an appendix**, which is why they can't live in code.

### The fixed part: a set is one run each

A **set** is always the same thing, whatever the format: **one run per competitor on one course, timed and judged**, giving Elapsed, Pen, Total and a status. Heat run 1, heat run 2, a semi-final and a final are four sets. Two runs where the better counts are two sets. Every set has its own course (gates and sections), start list, bibs and start times. This is the part of canoe slalom that doesn't change.

### Reports combine sets

A **report** is a ranking worked out from one or more sets, never typed in and never stored as values, so it's always up to date as times and penalties change. It's made from a few building blocks in `packages/slalom-rules`, each with tests:

- **One set:** rank by Total.
- **Best of any number of sets:** each competitor's best run counts, and ties are broken by their next best (the heats rule). Also **best k of n** (for example the best 2 of 3 runs added together).
- **Sum of any number of sets:** the totals are added together, as in combined-runs races (Mangahao's last race was one; five runs added together is just five sets and one report).
- **Staged:** competitors who reached a later set are ranked by it first, then the others by earlier sets (the overall result).
- **Invalid runs:** DNF, then DSQ, then DNS, after valid results; DQB removed.
- **Per class:** K1 men, C1 women and so on, ranked separately.

A report's definition is **data, not code**: which sets, which building block, how a missing or invalid run counts (for example a DNF counts as the slowest time plus a fixed penalty, or the competitor drops out of the combined result), tie-breaks and classes. It's saved with the event, so "Heats", "Combined" or "Overall" can be opened at any time, copied into Excel or published, and it stays up to date as times and penalties are corrected.

**Claude decides, the app calculates.** Claude reads the rules (or asks the organiser: "Add all five runs, or best four?") and writes the report definition through MCP. The app does the arithmetic, so results are exact and the same every time they're worked out. New ways of combining runs mean a new building block, not a new release of every format. If a race wants something the building blocks can't express, Claude can work it out itself, but then it's only kept as published results (below), with Claude's explanation, and it won't update when a run is corrected.

**Built so far** (`packages/slalom-rules/src/results.ts`): each run, best of any number of runs, runs added together (a missed run counts as 500 seconds) and staged results, chosen by the race type, on a race's Results tab and live on its public page. **Choose who goes through** (`promotion.ts`) fills an empty semi-final or final from the round before: the organiser says how many, anyone level on the last place goes too, and the decision is kept in the history. **The live board** (`board.ts`) is a page of its own for spectators, sent as it happens. **The MCP tools** ([slalom-assistants.md](slalom-assistants.md)) let Claude make races, change start lists, read results and fill a semi-final or final, always previewing it first. Report definitions as data (best four of five runs, say) aren't built yet.

### Promotion: making the next set, with Claude

Moving competitors on is **making a new set from a report**: who goes through (the top N of a report, with ties at the cut-off), their start order (usually the reverse of the report), their bibs (kept, or numbered afresh), their start times (first start and interval) and the course for that set.

- **Claude does the thinking, through MCP.** The organiser asks, for example, *"Set up the semi-finals."* Claude reads the rules that apply (the current ICF rules and appendices, or the national or club rules for this race), looks at the event's reports and entries, works out the format (how many go through per class, start order, bibs), **asks the organiser anything the rules leave open** ("the invitation says 20 to the final; ties at 20th go through?"), and shows exactly what it will create before doing it.
- **The app does the work.** MCP tools to read reports and create a set from a report with those choices. As with the ledger's MCP server, Claude never enters or changes times or penalties.
- **Every promotion is recorded** (see "Race decisions" below) with what was decided and why: the rule it followed (e.g. "ICF 2026 Appendix 1: 30 to the semi-final"), who approved it, and the resulting list. Officials and coaches can see how each set was made.
- **Claude is optional.** The same building blocks are in a "New set from a report" dialog in the app, so a race can be run without an assistant and nothing stops if one isn't available.

**Race types** (`packages/slalom-rules/src/racetypes.ts`) are only a start: choosing one in New race makes its runs (best of two, combined or one run for a club race; heats and finals for others) and says how they count. The numbers who go through stay out of the code.

Not covered yet: **team events** (three boats on one run) and **kayak cross** (a time trial, then head-to-head heats of four in brackets). They fit the same idea (a set and reports), but each needs its own building blocks.

### Race decisions and published results

Everything that decided how results came out is kept with the event, in a **decisions** list people can read: each report definition, each promotion, each published result, and (with competition features) each enquiry and chief judge's ruling. Every entry says what was decided, why (the rule or the organiser's answer it followed, in words), who made or approved it, and when. Claude's explanations go here word for word.

**Publishing results takes a snapshot.** When a report is published (at the end of a set, the end of the day, or as unofficial and then official results), the app stores **a copy that never changes**: the rows as they were (rank, bib, name, class, each set's total and the combined result), the report definition and its decision, the status (unofficial or official), and who published it and when.

- **Stored as data, shown as a PDF.** The snapshot is stored as structured data in the database, so it can still be copied into Excel, read by Claude or shown on the public results page. A PDF made from it is what gets posted, emailed or printed, and it's the same every time it's made. When results are made official, the PDF is also saved as a file, as the official copy.
- **Publishing again makes a new version.** Corrections after publishing give version 2, with what changed; earlier versions stay, marked as replaced.
- **Live versus published:** a report is always live and up to date; published results are what the race officially said at that moment.

## Events and entries: the public side

**The event is the centre of the app for everyone, not just officials.** Anyone can see what's coming up, read about an event, enter it, see who else has entered, and later find its start list and results, all on one page. On Apturo's hosted app, **paddlers (or their parents) enter themselves online**, which saves organisers most of their work before a race.

### The events list and the event page

- **Events list:** upcoming events, soonest first, with the name, dates, place and whether entries are open ("Entries close Sun 7 March"). Past events are below, with their results. Anyone can look, without signing in.
- **Event page:** one link (and QR code) for the event's whole life. It always shows the details, and the rest appears as it happens:

| When | What the page adds |
| --- | --- |
| Entries open | The closing date, the classes, **Enter**, and who has entered |
| Entries closed | "Entries closed on 7 March. Contact the organiser to enter late.", and who has entered |
| Start list published | The start list, with bibs and start times |
| Racing and afterwards | Live results, then published results |

- **The event's lead writes the details:** name, dates, venue (with a map link), description, programme, fees and how to pay them, and how to contact the organiser. Only the name, date and venue are required.
- **Links for officials** on the same page: the timing shed, judges (and the crowd judging QR code when it's on) and the penalty controller.
- **An event is a draft until the lead publishes it.** Drafts, and events the lead never publishes (a training session), aren't on the list.
- **Start lists are made in advance**, and every competitor has a **class** (K1 women, C1 men, J16 K1 men…).

### Registering once

- **One person, one Apturo account, used for everything:** entering races, judging a gate (invited or crowd judging), coaching, or running a race. Nothing is entered twice.
- A paddler **registers once** with an Apturo account (a passkey, as everywhere else), and it's kept for every later event.
- Registering to race asks for **name, date of birth, and what they usually race** (ticks: K1 women, K1 men, C1 women, C1 men, C2 mixed; most tick one); club is optional. An account used only for officiating is never asked for these.
- A parent adds each child to their own account as a **paddler**, with the same details. So an account can have several paddlers, and entries belong to a paddler, not to an account. A child's paddler can be moved to the child's own account when they're old enough.
- **Only paddlers and parents enter** (no club captains), and **entries are accepted straight away**, with no approval step.
- **Entry fees are collected by the club its own way**, as now; the app takes no payments.

### Entering, with the class suggested

- **Enter** on the event page suggests the paddler's class, and one more tap enters them.
- **The class is a suggestion, and the paddler can change it** to any class they're eligible for, or pick several (K1 men and C1 men):
  - The **age group** comes from the date of birth and the event's date. Each class on offer has optional age limits and says how age is counted: by the age reached in the year of the event (the default, and the ICF's rule: under 16 is up to the year of the 16th birthday, junior the 18th, under 21 the 21st, under 23 the 23rd, masters from the year of the 35th) or on the day. So the suggestion moves a paddler on by itself: under 14 to junior, junior to under 23, under 23 to senior, into masters.
  - **Men's or women's** comes from their details.
  - The **boat (K1 or C1) can't be guessed** the first time, so they pick it. After that, the classes they entered last time are suggested, moved up an age group when they've outgrown one.
  - **The class list comes ready-made:** the ICF's slalom classes (K1, C1, C2 mixed; women and men; under 16, junior, under 23, masters) and common national ones (under 14, under 12, open), with their age limits. The lead ticks the classes the event offers, renames them or adds their own; an event's previous edition is the starting point.
- If several age groups fit (a 15-year-old who may also race the open class), the narrowest is suggested.
- They then appear under their class in the **entered list** on the event page. The start list is made from it later (below).
- **Paddlers see their own entries**, can change or withdraw them until entries close, and get an email when they're entered and when the start list is published.

### The closing date

- **Every event that takes entries has a closing date**, shown on the events list and the event page. It's suggested as two weeks before the event starts, at the end of the day in the event's time zone, and the lead can change it, including to reopen entries.
- **After it, the public can't enter, change or withdraw.** The server enforces this, not just the page.
- **Organisers always can:** they can add, change or withdraw anyone after the closing date and on the day. Those entries are marked **late** on the organiser's list. If the start list is already made, a late entry is offered a place in it (the end of its class by default) and nobody else's bib or start time moves.
- An organiser can enter someone with **no account**: a name and class are enough.

### Who has entered, and privacy

- The entered list is **public**: name, club and class, grouped by class with numbers. The Enter screen says so before anyone enters.
- **Date of birth is never public.** Only the paddler (or parent) sees it; the event's organisers see the year of birth (all that age groups need) and the class; everyone else sees only the class.
- Many paddlers are **children**, so an event can **hide names** (a junior race, say): the entered list then shows only how many have entered each class, and the event page's start list and results show bib, club and class only. The paddler (or parent) still sees their own entries, and the event's organisers see everyone. Names are shown unless the lead hides them. A paddler or parent can also choose to be shown by first name and initial at every event. Search engines are asked not to index entered lists.
- Deleting an account deletes its paddlers' dates of birth. Names in published results stay, as the ledger does with officials' names. The privacy page must cover all of this before entries open to the public.

### Storage

| Table | One row per | Holds |
| --- | --- | --- |
| `events` | event | details, dates, time zone, when it was published, when entries open and close, whether the entered list shows names |
| `classes` | event × class | phase 1's table, gaining boat, men's, women's or open, age limits and how age is counted, and a limit on numbers |
| `paddlers` | person who races | phase 1's table, gaining the account that manages them (none if an organiser typed them in), date of birth, men's or women's, and how their name is shown. A registered paddler belongs to no one event |
| `entries` | event × paddler × class | entered or withdrawn, when, by whom, late or not |

All have versions, like everything else in the slalom app. Whether entries are open is **worked out** from the dates, never a switch someone has to remember.

### Making the start list from the entries

Usually once entries close, the organiser (or Claude) **makes the first set's start list from the entries**:

- **Class order** (for example K1 women, then C1 men, then K1 men), remembered from the race's previous edition.
- **Order within each class:** drawn at random, by ranking (with the world ranking or a national one, when turned on), or reverse ranking.
- **Bibs:** numbered in start order, or kept from the paddler's season bib.
- **Start times:** first start, interval, and a gap between classes.
- A paddler in two classes gets two rows (two runs); a warning if their two starts are too close together to change boats.

The start list is then **published** on the event page, and anyone can still change it on the day with the same tools as the race sheet (drag to reorder, Bibs…, Start times…). Pasting from Excel stays as a helper for races that don't use online entries.

### Timing on a laptop: download the event

Entries happen on Apturo's hosted app, but club races are often timed by the slalom app on a laptop at the course. So the laptop **downloads the event** before the race:

- The lead opens **Download to a laptop** on the hosted event page and gets a download link (shown once, like the officials' link, and can be replaced).
- On the laptop's slalom app, **Download an event** takes the link and makes the race: its details, classes, the entered paddlers (name, club, class, and how their name is shown; **never dates of birth**, emails or accounts) and the start list once it's made.
- **Get latest entries** downloads again (late entries on the evening before, say). It adds new entries and shows withdrawn ones, offers a late entry a place at the end of its class, and never moves a run that has times or someone's bib or start time.
- From then on the laptop is the race: changes on the day are made there. The hosted event page says "Timed on a laptop" until results come back.
- **Results go back** to the event page from the laptop when they're published (phase 4), with the same link.

## Simple by default, competition features when you want them

Apturo is meant to **encourage club racing**: someone should be able to start a club race in a few minutes without meeting anything they don't need. Formal competitions need more: checklists, official results, enquiries and protests, a chief judge. Those features are all there, but **off until an event turns them on**.

### A club race (the default)

- Make an event, paste or type the start list (bibs, or just names), pick the site and its Timys, set the number of gates, and race.
- One set to start with; add more when you need them.
- Penalties come from judges' phones (invited, or anyone with the QR code if crowd judging is on) or are typed in the timing shed.
- Results update live as times and penalties arrive. There are no statuses to manage, nothing to approve and nothing to print.
- **Classes are shown** whenever a race has more than one (most club races do: K1 women, K1 men, C1 men…). A competitor can race in several classes, as separate runs in the same set: Ben Carter in K1 men and C1 men is two rows, usually with two bibs. Ranks are within each class.
- Sections, world rankings, NOCs and the chief judge's tools aren't shown unless turned on.

### Competition features (turned on per event)

An event has a **level**: **Club** (the default), **Regional** or **ICF**, which turns on a sensible group of features. Each feature can also be turned on or off on its own. Claude can suggest the level from the race's invitation or rules ("this is an ICF ranking race, so I've turned on checklists and official results").

- **Checklists.** When a run is complete (finished, every gate marked), its checklist (start, splits, finish, each gate's penalty, total) is **posted** on a checklist page for team leaders and coaches and **printed**: checklists are still pinned up on paper at races. They print in batches every N finishers (N set per event). If anything on a posted run changes, it's marked **corrected**, and goes into the next batch again.
  - **Who prints.** A web app can't print on its own at the course, and the slalom app may be hosted. So the **site agent** (already at the course for the start clock and GAZ boards) prints the batches straight to a printer there, without anyone pressing anything. Without a site agent, the timing shed's browser has a "Print next checklists" button (N waiting) as a fallback.
- **Official results.** Each run moves through:
  - **Unconfirmed**: not complete yet, or a gate's judges are split or tied, or a penalty is under review.
  - **Unofficial**: its checklist is posted. If the event allows enquiries, the enquiry window starts (5 minutes at ICF level, the ICF's time after a run's checklist is posted). Any change to the run starts it again.
  - **Enquiry**: a team leader has enquired. The run waits for the chief judge's decision.

  **Enquiries and protests are off unless the event allows them.** Club and Regional races usually don't (the last Mangahao race allowed none); the ICF level turns them on. Without them, a run becomes official as soon as its checklist is posted, or the official results step is left off altogether.
  - **Official**: the window ended with no enquiry, or the chief judge has decided. Changing an official run needs the chief judge, and the change is recorded with a reason.

  The same applies to a set's results as a whole (**unofficial results posted**, then the protest window, then **official**), which is what's published.
- **Roles:** chief judge, penalty controller, video judges and an enquiry desk, as officials on the event.
- **NOCs, world ranking and ICF exports.** World ranking is an optional column on a start list (used for the first start order and for ties at a qualifying place), off unless turned on.
- **Which rules apply.** An event can record the rules it runs under (ICF, a national federation's or the club's own, with a link), so Claude and officials work from the same ones. Club races don't need to.

How this fits the storage design: a run's status is **worked out** from its data and timestamps (complete, when its checklist was posted, any open enquiry, when the window ends), not a value people edit. An enquiry or a chief judge's decision is a record of its own. When official results are on, writes to an official run check the person's role as well as the cell's version.

### Setup's Overview

The race type (how its runs count), locking the race and deleting it are in **Setup › Overview**. Organisers' **Public page** tab is only what paddlers see: details, entries and classes. The race type isn't shown to paddlers in advance; results say how the runs count.

### Locking (built 26 December 2026)

A race's leads **lock a run** once its results are settled, and **lock the race** when they all are.

- **A locked run can't change**: penalties, times, DNF and other statuses, bibs, start list and course. Judges' phones say penalties are closed. It can't be made live, and Undo can't reach into it. Only a paddler's name or club can still be corrected, until the race is locked.
- **A live run can't be locked**: stop it first.
- **Locking says what isn't finished** (boats with no finish, gates with no penalty, judges who disagree) and offers to mark boats DNF and DNS. It warns and never blocks.
- **Penalties that reach the app after the lock aren't counted.** The judge's phone lists them and asks the judge to tell the officials.
- **Locking the race** locks every run, its timing points and its classes, closes entries, and shows the results as final. Its event page can still be edited. Unlocking the race leaves its runs locked, so only the one being corrected is opened.
- **The database enforces it** (triggers, `0021_locks.sql`), so officials, phones, undo, arriving times and assistants are all covered, and a change is either in before the lock or refused after it.

**What the rules say.** Nothing in them locks a run a set time after it's raced. What they set is how long people have to object, counted from when results are posted:

| | Enquiry | Protest |
|---|---|---|
| ICF 2025 (11.1.7, 11.2.3, 11.2.5) | 5 minutes from the athlete's checklist being posted | Say so within 5 minutes of the unofficial results; in writing within 20 |
| Paddle UK 2027 (11.2.3) | None | 15 minutes from the last athlete's result being shown |

So a person locks, and the app doesn't do it on a timer. **Checklists come later, off unless the event turns them on.** With them, posting a boat's checklist starts its enquiry window, and when the window ends with no enquiry that **boat** locks (the same database check, for one boat as well as a whole run). Posting a run's unofficial results starts the protest window; when it ends the app says the run is ready to lock, and the chief judge locks it. The minutes are settings, because the rules differ and change. A club race never sees any of this: just Lock.

### Towards AI running the race

The long-term goal is for **AI to run the whole race**: setting up the event and its level, promoting competitors, watching for problems (a beam firing twice, a split vote at a gate, a boat with no finish) and keeping officials informed. Until then the software has to be simple enough to run by hand with the defaults. Each step is built so that a person or Claude can do it through the same tools, and Claude's part can grow without changing how a club race looks.

## What this costs, compared with the race sheet

- **No full history replay.** "What did the sheet look like at 10:42?" isn't free any more. `cell_history` can answer it for a run, which is what officials actually ask.
- **Placement rules apply when a time arrives**, not on every read. If the rules change, old races keep the times they were given, which is what you want for published results.
- **More tables and more careful writes.** Every write path must name exactly one cell (or one pair for a move) and its version. This lives in one service, with tests for each conflict.

## Phases

1. **Runs and times.** Its own app and database, connecting to a ledger by URL and key, classes, sets with gates and sections, start lists (made by hand, pasted or through MCP), the placer, the timing shed screen, cell locking, history, undo and live updates.
2. **Events and entries.** The public events list and event page, registering paddlers, suggested classes, the closing date and late entries, the entered list, emails, and making the first start list from the entries. Phase 1 already stores the event itself, so this adds to it.
3. **Penalties.** The judges' web app (offline queue, sections), crowd judging with majority, and the penalty controller's screen.
4. **Results and promotion.** Competition features (levels, checklists, official results, enquiries), reports and their building blocks, the decisions list, published results (snapshots, versions and PDFs), the "New set from a report" dialog, the MCP tools for Claude to set up the next set, publishing results, and ICF export formats. Team events and kayak cross later.
5. **The site agent.** Start clock and GAZ boards at the course, and printing checklists.

## Decisions

Agreed in December 2026:

1. **Its own app and its own database.** It may run locally while the ledger is Apturo's online one, or anywhere else: it only uses the ledger's API.
2. **The last entry for a gate counts**, and **crowd judging is an option per race, off by default**: with it on, any number of judges mark a gate and the server takes the majority. This is unique to Apturo. (Changed 26 December 2026: the majority used to decide in every race.)
3. **Penalties count as soon as they're entered.** The sheet shows Elapsed, Pen (total penalties) and Total (both added together).
4. **Gates and sections are set per set**, because the course can change between sets. A section is the gates one judge can see; there can be up to one section per gate, though that's unusual.
5. **A refused change shows the current value** (who set it, and when). No "use mine instead".
6. **Ties go to the lower value** (crowd judging), and the gate is flagged for the controller.
7. **Judges are usually invited to the event.** Crowd judging is an option per event; when it's on, the event's QR code is enough. Nobody gets removed for disagreeing; every mark counts the same.
8. **Judges' devices reach the slalom app directly**: course Wi-Fi when it's at the course. A local slalom app with Apturo's online ledger is unlikely but supported.
9. **A read-only key** for reading the ledger. The common case is Apturo's ledger with Apturo's hosted slalom app, and there **users configure nothing**: Apturo sets the key in both deployments. Self-hosters make one in the ledger console and paste it in once.
10. **Formats aren't built into the code.** A set is one timed and judged run each. Reports combine sets (best of, sum, staged). Promotion makes a new set from a report, done by Claude through MCP from the current rules, asking the organiser where they leave a choice. A dialog in the app does the same without Claude.
11. **Simple by default.** A club race shows none of the competition features. Checklists, official results (with an enquiry window), enquiries, the chief judge's tools, classes and ICF exports are turned on per event, by level (Club, Regional, ICF) or one by one.
12. **Results and decisions are kept.** Report definitions are data that Claude writes and the app calculates; any number of sets can be summed or combined as best of (Mangahao's last race was combined runs). Every decision (report, promotion, publication) is recorded with its reasons. Published results are snapshots that never change, stored as data and rendered as PDFs (the official PDF is also kept as a file); corrections make new versions.
13. **World ranking** is an optional start-list column, off by default. **The rules an event follows** can be recorded, but club races don't need to.
14. **Checklists are printed** (in batches every N finishers), by the site agent at the course, with a print button in the browser as a fallback. **Enquiries and protests are off** for club and Regional races unless the event allows them; the ICF level turns them on with a 5-minute window.
15. **No Copy in the slalom app**; pasting from Excel is only a helper for making start lists. **Start lists are made in advance from entries, with classes, and on Apturo's hosted app paddlers enter themselves online** (a public event page; paddlers sign in, choose their classes, and their details are remembered; parents can enter their children).
16. **The event page is a key part of the app.** Anyone can browse the events and open one; the event's lead enters its details; people enter from it and can see who has entered.
17. **Paddlers register once**, with their name and date of birth, and the app suggests their class. It's a suggestion they can change.
18. **Entries have a closing date**, two weeks before the event by default, always shown to the public. Organisers can still add, change or withdraw people after it.
19. **One Apturo account per person for everything** (entering, judging, coaching). Age is counted the ICF's way, by the year of birth, and the class list comes ready-made. Only paddlers and parents enter; entries are accepted straight away; clubs collect fees their own way.
20. **A laptop can download an event** from the hosted app (details, classes, entries and start list, never dates of birth), download the latest entries again before the race, and send results back later.
21. **The entered list shows names by default.** The lead can hide them for an event (a junior race), leaving only the numbers per class. **Hidden names also cover the event page's published start list and results** (bib, club and class only); the timing shed, the judges and anything printed at the course still show names.

## Phase 1 build order

Each step is its own pull request, tested and merged before the next one depends on it.

1. **Share the placement rules.** The race sheet's rule for where a time lands (the next start goes on the first boat after the last start with no start yet; a split or finish on the earliest boat that started before it and has no time there; a marker moved by a person wins; paused columns place nothing) becomes an exported function the replay calls, so the slalom placer calls the same code with the same tests. Crossings (1 s window, channel priority), the running clock, probable time, order warnings, keyed run times, bibs and start times are already exported from `packages/race-sheet` and are used as they are.
2. **Ledger: read-only keys.** A key that can only read impulses and uploaders (`GET /v1/impulses` after a seq, and the stream), made in the console under "Connect a slalom app" and limited to chosen uploaders, or set by Apturo for its hosted slalom app.
3. **The slalom app's skeleton.** `apps/slalom`: NestJS, Drizzle, its own Postgres database (schema `slalom`), migrations, health and info, configuration (`LEDGER_URL`, `LEDGER_KEY`), and local mode sign-in (type your name), as the ledger has.
4. **Events, classes, sets and start lists.** Events with their timing points (columns with channels in priority order, from a ledger site configuration or by hand), classes, competitors, sets with gates and sections, and runs (bib, competitor, class, scheduled start, label, status), with versions per field. Paste, Bibs…, Start times…, Delay from here, reorder, rerun, copy a set.
5. **The placer.** One per event: follows the ledger's stream from its last seq, groups crossings and fills empty cells with conditional writes; markers, pause, False time, ×, move and swap, Recover time and key in as single-cell writes with versions; `cell_history`; undo per person per cell.
6. **The timing shed run sheet.** The screen from the design canvas: on-course strip, classes, gates in section lanes with outstanding gates coloured, the shed's 0/2/50 entry (stored as that person's mark), Pen, Total, rank in class, live patches over one stream, and a refused change showing the current value.
7. **Sign in with Apturo.** The ledger as OpenID Connect provider, so the hosted slalom app uses Apturo accounts and passkeys (built once, also for MCP phase 3). Built with who is on each race: whoever makes it is its lead, and leads share an officials' link that anyone signed in can open to join as an official.
8. **Hosting.** The slalom app on Apturo's AWS beside the ledger (its own database on the same RDS server, the same wake and sleep), and a staging deploy on merge.
9. **Timing from the ledger.** Make a race from a site's saved setup (its timing points, uploaders and channel order, and the site's time zone); **fire to set** a channel by making it fire (a beam, a button, a phone's line or tap: the screens never assume a particular device); uploader lists with yours first, then those used at the site, then a search. The ledger's read API gains `GET /v1/read/sites` and `?person=` on `GET /v1/read/uploaders` (`yours`, `siteIds`).

## Ledger work this needs (in phase 1)

- **Read-only keys**: a key that can only read impulses and uploaders. Apturo's hosted slalom app gets one through deployment secrets (it may read any uploader, as any signed-in person can find and follow one); self-hosters make one in the console's "Connect a slalom app", limited to the uploaders they choose.
- **"Sign in with Apturo"**: the ledger as sign-in provider (OpenID Connect), so the hosted slalom app uses the same accounts and passkeys. The MCP plan's phase 3 (sign-in for ChatGPT and claude.ai) needs the same thing, so it's built once for both.

## Phase 2 build order

Events and entries, on top of phase 1. Each step is its own pull request. Entries only work on the hosted app (network mode); a laptop gets them by downloading the event (step 7).

1. **Classes and ages.** In `packages/slalom-rules`: the ready-made class list (the ICF's slalom classes and common national ones, with their age limits), age counted by the year of the event or on the day, and `suggestClasses` (age group from date of birth and the event's date, men's or women's, last time's boats moved up an age group, the narrowest group when several fit). No screens; tested on its own.
2. **Event details and the public pages.** The event gains its details (end date, venue and map link, description, programme, fees and how to pay, contact), a short address (`/e/<name>`), when it was published, the closing date (two weeks before by default, end of the day in its time zone) and whether names are hidden; classes gain their boat, men's or women's, age limits and a limit on numbers, ticked from the ready-made list. The lead's **Event details** screen and **Publish**. The **public events list** and **event page**, with no sign-in, and its QR code; officials' links show only to the event's people.
3. **Your paddlers.** Registering to race (name, date of birth, men's or women's, club, how the name is shown), adding children, editing, and moving a child to their own account with a one-time code. Deleting your paddlers removes their dates of birth; the ledger tells the slalom app about deleted accounts (a small read API: accounts deleted since a time), and its hourly clean-up does the same for them.
4. **Entering.** **Enter** with the class suggested, several classes, change or withdraw until the closing date (the server refuses after it); the entered list on the event page (names, first name and initial, or only numbers when names are hidden; not indexed); your entries; and the organiser's list: add (with no account if need be), change and withdraw at any time, **late** marked, limits per class.
5. **Emails.** The slalom app sends mail with the shared `packages/mail` (log, SES or SMTP, as the ledger does; Apturo's stacks get SES permission): entered, changed or withdrawn, and start list published. The address comes from the person's Apturo account.
6. **Start list from the entries.** The dialog: class order (remembered from the event this one was copied from), order in each class (drawn, entry order, or by hand; rankings wait for the ranking column), bibs from a first number in start order, start times (first start, interval, gap between classes), and a warning when a paddler's two starts are too close. **Publish start list** puts it on the event page and emails the paddlers. A late entry after that is offered the end of its class and moves nobody else.
7. **Download to a laptop.** The download link on the hosted event page, **Download an event** and **Get latest entries** on a local slalom app, as described above. Sending results back is part of phase 4's published results.
8. **Privacy and opening entries.** The slalom app's privacy page (children, dates of birth, what's public, hidden names, deletion), the Enter screen's note, rate limits on the public pages and on entering, then entries turned on for Apturo's hosted app.
