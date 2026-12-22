# Slalom race compiler: brief for the screen design

_A brief for Claude Design (or any designer), December 2026. It goes with [the slalom plan](slalom-plan.md), which explains how the app works underneath. First concepts of five screens: [Apturo Slalom: screen concepts](https://claude.ai/artifact/UGB1DYigLDxGBXiynUL1c7)._

## What we're designing

The screens of **Apturo Slalom**, the canoe slalom program: it times each competitor's run from ALGE Timys, collects gate penalties from judges' phones, and works out and publishes results. It's open source and free, and it's meant to **get clubs racing**: a volunteer who has never timed a race should be able to run a club race with it on a Sunday morning, while the same app can run a national or ICF race with every formal step turned on.

**The UI is the product.** The timing underneath is solved; whether clubs use this comes down to how calm, obvious and quick the screens are under pressure, with boats on the course and nine people changing the same results at once.

## Who uses it, and where

| Person | Device and place | What they need |
| --- | --- | --- |
| **Timing operator** (1–4 people) | Laptop in the timing shed, often cramped, sometimes in sun | The run sheet: every boat, its start, finish, gates, total and rank, live. Fixing a missed beam or a wrong boat in one action. |
| **Gate judge** (1–5 sections, maybe more with crowd judging) | Their own phone on the river bank, outdoors, in sun or rain, wet fingers, often gloves | Their section's gates for the boat coming now. One tap per gate: 0, 2 or 50. Works offline. |
| **Crowd judge** | A spectator's phone, after scanning a QR code | The same as a gate judge, with no account and no training. Must make sense in five seconds. |
| **Penalty controller** | Laptop or tablet | Gates where judges disagree, and a one-tap ruling. |
| **Organiser** | Laptop at home the night before, or in the shed | Set up the race (or ask Claude to), make the next run's start list, publish results. |
| **Paddlers and parents entering a race** | Phones, at home | The public events list and event page: find the race, see when entries close and who has entered, and enter in a minute with the class already suggested. The start list and results later, on the same page. |
| **Competitors, coaches, parents** | Phones, anywhere | Live results, checklists and published results (later). |

## Principles

1. **Simple by default.** A club race shows only what a club race needs: bib, name, class (when there's more than one; a competitor can race several classes, as separate rows), start, finish, elapsed, gates, pen, total, rank in class. Sections (when not set up), checklists, official results, enquiries, NOCs and world ranking only appear when an event turns them on (by level: Club, Regional, ICF). Never show a disabled feature as greyed-out clutter; it simply isn't there.
2. **Glanceable under pressure.** The timing shed must answer "who's on the course, who's next, and is anything wrong?" in one look. Big, steady numbers for running times and countdowns. Nothing jumps or reflows when a time arrives.
3. **Nobody waits for anybody.** Nine people can change the same competitor's row at once. Each value saves on its own. When someone else got there first, say so calmly, in words ("Sam changed bib 16's finish to 10:18:41.10 a moment ago, so your change wasn't saved. It's showing now."), and show the current value. No modal dialogs, no "are you sure?" for ordinary corrections; everything can be undone.
4. **Times are exact.** Show times exactly as the Timy recorded them, in a monospaced face, never rounded. Elapsed and totals in seconds (95.86).
5. **Penalties stand out, clear gates don't.** 0 is a quiet dot; 2 is amber; 50 is solid red; not yet judged is an empty outline; judges disagreeing gets a ring. Colours must also differ in lightness and always come with the number (colour-blind judges and sunlight).
6. **Outdoors first for phones.** Judges' screens need huge targets (at least 56 px high, ideally full-width thirds), very high contrast, and a light theme option for direct sun. Everything reachable with one thumb. No typing.
7. **Live, and honest about it.** Show which Timys are connected, when a phone is offline and how many marks are waiting to send, and when results have changed since they were last published.
8. **The same as the ledger console.** Everything about times (markers and clicking a cell to move the next impulse, pausing a column, ×, False time, drag to move or swap, Recover time, key in, dragging boats to reorder, Bibs…, Start times…, the countdown, cell colours for backup, button and keyed-in times) looks and works exactly as on the ledger console's race sheet. Design the slalom run sheet as that race sheet plus gates, penalties and classes, not as something new.
9. **AI is a helper, never a gate.** Claude can set up the race, make the next run's start list or explain a rule, and every such step is shown with who approved it. Every one of those steps also has a plain button, so nothing depends on an assistant.

## Look

Use the **Apturo design system** as the ledger console uses it (`apps/ledger-console/src/theme.css`): dark by default with a light theme, Inter for text, Bricolage Grotesque for headings and big bibs, JetBrains Mono for times; ground `#0b0f14`, surfaces `#12171e` / `#19202a`, lines `#1e2530` / `#2c3542`, ink `#eef2f6`, muted `#9ba7b6`. Accents: amber `#f5a524` (touch, 2), red `#f87171` (missed, 50), green `#4ade80` (online, next start), violet `#a193ff` (attention, judges disagree, changed since published), blue `#4cc3f7` (someone else just changed this). **One clash to solve:** the ledger console's race sheet colours a time by where it came from (backup beam amber, push button violet, keyed in pink), and the slalom run sheet needs that too, but amber and violet are used above for penalties and disagreements. Find source colours (or another mark) that can't be mistaken for a penalty, and keep them the same in both apps.

## Screens

1. **Run sheet (timing shed)**: the main screen. Run tabs (Run 1, Run 2 · live, + Run) and result tabs (Combined). An "on course" strip: each boat on the course with its running time and the gates judged so far, and the next start with a countdown. The table: one row per boat in start order, with markers for the next start and the next finish, gates as small chips, Pen, Total and Rank. Gates grouped into section swimlanes when the set has sections, with the gate numbers above the columns. Outstanding gates (the boat has passed the section and nobody has marked it) coloured on the row, so the operator sees at a glance which section hasn't marked which boat, with the boat's total shown as provisional; no judges' names or extra buttons. Clicking any gate cell offers 0, 2 or 50, for the shed to enter a penalty a judge radios in. States: on course, next start, DNS/DNF/DSQ, a cell someone else just changed (who, "just now"), a gate where judges disagree, a missed beam, times not on any boat. Actions: key in a time, move a time to another boat, recover a time, undo. Must stay readable with 25 gates and 100 boats; consider a compact mode.
2. **Gate judge (phone)**: section name and gates, the boat coming (big bib, name, time on course), each gate with 0 / 2 / 50, progress ("2 gates still to mark"), next and previous boat, online or offline with marks waiting. Correcting an earlier boat. First-run screen for a crowd judge: pick your section, type a name, go.
3. **Penalty controller**: gates to look at (split or tied votes) with the marks, who made them, what counts now (majority; tie counts the lower), and one-tap ruling; judges per section, with sections nobody is covering; the crowd judging QR code.
4. **New race**: name, date, site (its Timys' status), gates, runs (one, two added together, best of two), start list pasted from Excel; one big "Ready to race". "Or ask Claude". Competition features folded away and marked off.
5. **Results and decisions**: a live report (for example Run 1 + Run 2 added together), Copy for Excel, Publish (makes a PDF and a version), "changed since version 1" notice, and the decisions list: each report, promotion and publication with who made it and why, Claude's explanations quoted.
6. **Next run from results** (promotion): pick a report, how many go through, start order (reverse of results), bibs (keep or renumber), first start and interval, preview of the new start list. Claude can fill it in.
7. **Competition features**, when turned on: classes; sections and invited judges; checklists (the page, and the printed A4 sheet in batches every N finishers); run status (Unconfirmed, Unofficial with the enquiry window counting down, Enquiry, Official); the chief judge's view of enquiries.
8. **Events and entries**, public, designed for phones first:
   - **Events list**: upcoming events with dates, place and "Entries close Sun 7 March"; past events with results. No sign-in needed.
   - **Event page**: the details, the closing date (impossible to miss), Enter, and who has entered, by class. States: entries open, closing soon, closed ("Contact the organiser to enter late"), start list published, racing, results.
   - **Registering**, once: name, date of birth, men's or women's classes, club (optional). A parent adding two children.
   - **Entering**: the class already suggested, easy to change, more than one allowed; says that names are shown publicly. A returning paddler does it in two taps.
   - **My entries**: change or withdraw until entries close.
   - **Officials' links** on the event page (timing shed, judges and the crowd judging QR code, penalty controller).
   - **Organiser** (laptop): the event's details, classes ticked from a ready-made list (age limits included), and closing date (suggested two weeks before); draft and publish; entries per class, adding a late entry after closing; making the start list from entries (class order, draw or ranking, bibs, start times, gaps between classes, a warning when a paddler's two starts are too close).
9. **Public live results (later)**: competitors and parents on phones.

## What we'd like back

- Each screen above at its real size (laptop 1440 wide; phone 390 × 844), in dark and, for the judge's phone, light.
- The states listed for the run sheet and the judge's phone, not just the happy path.
- A small set of components we can build once: penalty chip, time cell (with its states), boat card for the on-course strip, status pill, conflict note, decision entry.
- Notes on anything in this brief that would make the screens worse; it's a starting point, not a spec.

## What not to do

- No dashboards of charts, no gradients or decorative imagery; this is a working tool.
- No confirmation dialogs for ordinary corrections, and no modal that blocks the run sheet while boats are on the course.
- Don't show features an event hasn't turned on.
- Don't round times or hide hundredths.
