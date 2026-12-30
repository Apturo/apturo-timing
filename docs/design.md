# Canoe slalom timing system — design

_The original design, from December 2026. Parts have moved on since: for how things are now, see [How Apturo Timing fits together](overview.md) and the plans in [docs](README.md). Race control and penalty entry are built, as the slalom app: see [its plan](slalom-plan.md) and [README](../apps/slalom/README.md). The site agent section and the hardware appendix are still current._

## Overview

This is an open-source canoe slalom timing system that is inspired by Canoe123, a Windows-only program that is now retired. It runs on Mac and Windows, works with ALGE Timy timers, GAZ boards and start clocks, and lets a race be run from the timing shed, from a laptop at the course, or by officials in another city. The first release is deliberately simple: Timys post to the ledger, and organisers pair start and finish times on the ledger's own page and paste the elapsed times into Excel, which people already trust.

### Principles

- **The timer is the source of truth.** Every impulse the Timy records is uploaded unchanged to the impulse ledger, a separate, sport-agnostic service that never changes it. The canoe slalom software keeps its own decisions (bib assignments, corrections, penalties) in its own database, so results can always be recalculated from the raw impulses.
- **Location doesn't matter.** Timers, displays, penalty judges and race officials can each be at the course or elsewhere, connected over the network.
- **Nothing is lost when the network drops.** Every device stores data and resends it once it reconnects. The Timy's own memory and printer roll remain the final backup.
- **Anyone can run their own.** The ledger and the race software are open source and can run on a club laptop, a club server or a shared hosted service.
- **It works the same at any venue.** A permanent wired course and a temporary course with portable boxes produce identical data.

## System architecture

The system has four parts: timing edge devices, the impulse ledger, race control, and a site agent at the course. Only the timing edge devices write to the ledger, and they write only impulses and where they came from. Race control queries the ledger over HTTP and subscribes to new impulses, and keeps everything sport-specific in its own database.

_(Diagram: timing edge devices → impulse ledger → race control → site agent. See the repo folder layout in the README.)_

Race control can run anywhere. Judge tablets send penalties straight to it, and its start list and live data go to the site agent, which drives the start clock and the GAZ boards at the course.

## Deployment modes

The system supports two ways of setting up timing at a course. Both send the same impulse events to the ledger, so the race software works identically with either.

|  | Wired timing shed | Portable boxes |
| --- | --- | --- |
| Where it's used | Home course with permanent wiring | Any course without wiring |
| Timy placement | In the timing shed | One box at the start, one at the finish |
| Beam wiring | Start, finish and two split beams wired back to the shed | Each box's beam plugs straight into its Timy |
| Timy channels | One Timy records every point on separate channels | Each Timy records only its own point |
| Second Timy | Backup recording the same beams | Needed as the start or finish unit, so there's no backup |
| Clock sync | Not needed, because one Timy measures both start and finish | **Synced with a cable at the start of the day** (see Clock sync) |
| Splits | Wired channels | Open question: a third unit, or none |
| Network | Shed laptop or uploader on site Wi-Fi or Ethernet | Uploader in each box, on Wi-Fi or 4G |

### Channel mapping

Each race event has a channel map that turns raw impulses into timing points. The start and finish each have a primary beam, a backup beam in the same housing, and a push button wired to the Timy. Splits have a single beam. For example, in the shed (the channel numbers are placeholders until the wiring is checked):

| Timing point | Primary beam | Backup beam | Push button |
| --- | --- | --- | --- |
| Start | Timy A C0 | Timy A C1 | Timy A C2 |
| Split 1 | Timy A C3 |  |  |
| Split 2 | Timy A C4 |  |  |
| Finish | Timy A C5 | Timy A C6 | Timy A C7 |

The order of a point's channels is its priority: the primary beam's time is used, then the backup beam's if the primary didn't fire, then the button's. A second Timy can record the same points as a further backup. The map is configuration, so the same software handles both the shed and the portable boxes. The ledger stores the raw device and channel, so the map can be corrected after the event and results recalculated.

## Timing edge device

Each Timy has a small uploader computer connected to it. The uploader's only job is to read what the Timy sends, keep a local copy, and post it to the ledger. It doesn't calculate results or know about bibs or races.

### Hardware options

| Option | Strengths | Weaknesses |
| --- | --- | --- |
| **Raspberry Pi** (Zero 2 W or Pi 4) with a USB-to-RS232 adapter | Full Linux, runs the same code as the server, stores data on an SD card, works with Wi-Fi, Ethernet or a 4G USB modem | Needs a clean shutdown and a battery pack |
| ESP32 (Arduino-style board) with an RS232 adapter | Very cheap, low power, starts instantly | Limited storage, harder to get 4G working, a separate codebase to maintain |
| Android phone with a USB OTG serial cable | Built-in screen, battery and mobile data | The operating system can stop background apps, USB serial support varies, phones get borrowed |

**Recommendation: Raspberry Pi.** It runs the same software as the ledger, so a box can also act as a ledger for the race if there's no internet. The timing-shed laptop can run the same uploader software.

### What the uploader does

1. Reads lines from the Timy over RS232, or USB if the Timy's USB link works on Linux.
2. **Writes every raw line to local storage before doing anything else.**
3. Decodes impulses and clock ticks (formats are in the appendix).
4. Posts impulses to the ledger and retries until each one is confirmed. Every impulse carries a unique key (device ID, date, Timy impulse number and time), so a resend never creates a duplicate.
5. Shows its own status on its setup page and at a status address race control can check: battery, signal strength and how many impulses are waiting to upload. Status isn't stored in the ledger.
6. Serves a small setup page that a phone can open over Wi-Fi, for choosing the ledger address, the event and the device name.

### Clock sync between boxes

In portable mode, start and finish times come from different Timys, so their clocks must match. The Timys are synced with a cable at the start of the day, before they're carried out to the boxes, as is done today. The first release relies on this and doesn't monitor drift.

A later release could check drift during the day. The uploader's receive time is already stored on every impulse, so no change to the ledger would be needed.

## Impulse ledger

The impulse ledger is a separate service, with its own database, that records timing impulses and where each one came from, and nothing else. It has no concept of sports, races, bibs or penalties, so any timing application, not just canoe slalom, can use it.

Applications read the ledger over HTTP and subscribe to its events, then keep their own interpretation of the impulses in their own databases. The ledger never changes or deletes an impulse.

### What it stores

**Sources**: the devices that produce impulses.

| Field | Example |
| --- | --- |
| Source ID | `club-timy-a` |
| Device type | ALGE Timy |
| Owner | The club or organisation the source is registered to |
| Description | Timing shed, main unit |

**Impulses**: one entry per impulse the device reports.

| Field | Purpose |
| --- | --- |
| Ledger sequence number | Order the ledger received it in; used to read "everything after" |
| Source ID and channel | Where it came from, e.g. `club-timy-a`, channel 2 |
| Device time | Date and time of day exactly as the device reported it, at full precision; never rounded |
| Device impulse number | The device's own counter (Timy memory number) |
| Device flags | As reported by the device: manual, cleared, invalid |
| Raw data | The exact line the device sent |
| Uploader receive time | When the uploader read it, from its GPS or internet-synced clock |
| Ledger receive time | When the ledger stored it |
| Unique key | Source, date, device impulse number and time; makes resending safe |

What a channel means (start, finish, split) is **not** stored here. The canoe slalom software decides that with its channel map. If a Timy reports that an impulse was cleared, the ledger records the report as a new impulse with the cleared flag and leaves the original untouched.

**Keyed-in backup times.** When a beam misses a boat, a stopwatch time keyed in by an operator is stored as an impulse from a manual source, flagged as keyed in, with the text as typed and who entered it. This keeps every time that reaches a result in one append-only record.

The receive times aren't used in the first release. They're kept so that clock drift can be checked later without changing the ledger.

### Interface

| Call | Purpose |
| --- | --- |
| `POST /sources/{source}/impulses` | Uploader adds a batch of impulses (requires that source's key) |
| `GET /impulses?after={sequence}&source=…&from=…&to=…` | Query impulses by sequence, source or time range |
| `GET /sources` | List registered sources and their channels |
| `GET /stream` (WebSocket or server-sent events) | Subscribe to events as they happen, e.g. `impulse.received` |
| Webhooks (optional) | The ledger calls a subscriber's URL on `impulse.received`, for servers that can't keep a stream open |

A subscriber that reconnects resumes from the last sequence number it saw, so no events are missed.

### Where it runs

| Option | Best for | Internet needed at the course |
| --- | --- | --- |
| Hosted service (your public instance) | Clubs that want no setup; remote race control | Yes |
| Club's own server | Clubs that want to control their own data | Yes |
| Local instance (laptop or Pi at the course) | Venues with poor or no coverage | No |

**Local and hosted together.** A local ledger can copy its impulses to a hosted one whenever the internet is up. Uploaders always post to the nearest ledger and never wait on a slow link, while remote officials still see everything once it has copied. Because impulses are only ever added and each has a unique key, copying is simple and safe to repeat.

## Ledger console: elapsed times for Excel

The ledger includes its own web page, the race sheet, for organisers who keep results in Excel. Times drop onto a list of bibs in start order, the operator fixes whatever happened on the course, and copies elapsed times into a spreadsheet. This is the first release: it proves that the Timys, uploaders and ledger can be trusted, and it doesn't depend on race control. Applications that use the ledger directly, such as race control, don't need the race sheet; they do their own matching.

### The race sheet

The sheet has one row per competitor in start order. Bib is always the first column and elapsed time the last; between them is one column for each Timy channel in use, such as Start, Split 1, Split 2 and Finish. Up to three boats are on the course at once, started about a minute apart, and a run can take more than two minutes, so the operator is always tracking several boats.

1. **Set up the sheet.** Choose the Timy or Timys to listen to, then name and arrange the time columns (see Time columns below). Create the event or open it from the event list (see Events below), then paste each set's start list from Excel (see Sets of runs below). Rows can be added at any time.
2. **Starts fill in by themselves.** A start marker sits on the next start cell. Each start impulse drops into that row and the marker moves down one row.
3. **Splits and finishes fill in by themselves.** Each split and finish column has its own marker, sitting on the first boat on the course that doesn't have that time yet. Each impulse drops there and the marker moves to the next boat on the course.
4. **Elapsed time appears** as soon as a row has both times. Boats on the course show a running clock, so it's obvious who is still out there.
5. **Copy to Excel.** Each row has a copy button for its elapsed time. "Copy all" copies the bib, every visible time column in its on-screen order, and the elapsed time as tab-separated rows that paste straight into Excel columns.

### Events

An **event** is one whole race, such as a regional slalom weekend or a club race night. It holds everything for that race: its sets of runs (Heats, Semi-finals, Finals, or a single two-run race), their start lists and times, the column layout, and which Timys it listens to. The nesting is:

**Organisation › Events › Sets › Rows (bib + scheduled start) › Placed times**

- **An organisation has many events.** A club or federation keeps every event it has run, so past results stay available.
- **Opening the console starts at the event list,** newest first, with search by name or date. Each event shows its name, dates, venue and state: upcoming, in progress, or finished.
- **New event:** name, dates and venue (optional). It can **copy the setup of a previous event**: the column names, roles and channel lists, and which Timys to listen to. Start lists and times are never copied.
- **Recall an event** by opening it from the list. A finished event opens read-only, with every row locked, so results can be checked and copied to Excel again without risk. It can be reopened if a correction is needed, and the change is recorded in history like any other.
- **One live set at a time per Timy.** Each event has its own live set, but a Timy can only feed one of them. Making a set live in one event while another event is live on the same Timy asks the operator to stop the other first, so two events never claim the same impulse. Different events on different Timys can run at the same time, for example two courses at one venue.
- **The ledger stays event-free.** Impulses belong to sources, not events. An event links to impulses only through its live set (which set an impulse arrived for) and its placements. This keeps the ledger sport-agnostic and lets an impulse that arrived while stopped be recovered into an event later.

### Sets of runs

A race day is a series of named sets, such as Heats, Semi-finals and Finals, each with its own start list. The start lists are worked out in Excel before the race, so the race sheet only needs each competitor's bib and scheduled start time. Classes (K1 men, junior girls and so on) belong in race control, not here.

- **Create a set** by naming it and pasting two columns from Excel: bib and start time, in start order. A header row is skipped, and the start time is optional. Names are free text, so other sports can use their own (Qualifying, Run 1, Repechage).
- **Sets differ.** The semi-finals may be a reordered subset of the heats; the finals may have new bibs and regenerated start times. Each set's list is independent.
- **One set is live.** New impulses land in the live set. The operator presses Make live when the next set starts. Other sets can be viewed at any time, for example to check a heat while the semis are running, without times going astray.
- **The scheduled start time** is shown next to each bib. It helps the operator spot a boat that is out of order or a late start.
- **A start list can be added to** by pasting more rows, for example the second-run bibs once they are known (see below).
- **Copy all** copies the set being viewed.

**A single race with two runs each** needs only one set. The start list, generated before the race, lists each bib twice with its two start times, for example bib 25 at 10:00 and again at 14:00. A bib that appears more than once in a set is labelled run 1, run 2 in start order, and Copy all adds a run column so the two runs land on separate Excel rows. Heats, semis and finals, a single two-run race, or any other format all come down to named sets of bib and start time.

**Reruns and run labels.** A competitor whose run was obstructed can be granted a rerun, so bib 11 might race three times in a two-run race: run 1, a rerun, then run 2. Each row has a free-text run label. Left blank, repeated bibs are numbered 1, 2 automatically; typed, the label replaces the number, so a sport can use its own word (Rerun, Re-ride, Run 1 again). Numbering skips labelled rows, so bib 11's rows read 1, Rerun, 2.

- **Add rerun**, from right-clicking a bib, inserts a row for that bib labelled Rerun as the next start. Right-clicking a bib also moves a row up or down, or removes it.
- **Out of order.** A competitor who is held up and goes later is dragged by the grip beside their bib to where they now start. The markers follow the new order, so the next start lands on the right boat. Times already on the sheet stay with the boats they're on (pinned, if the new order would otherwise move them); only times still to come follow the new order. Locked rows can't be dragged. One Undo puts the order back.
- A start list pasted from Excel can include a label as a third column, after the start time.
- Which run counts is decided in Excel or race control, not here. The race sheet only records each run's times under its label, and Copy all includes the label.

**Pasting never touches rows with times.** Second-run bibs are often pasted in after the first runs have started. Add to start list appends pasted rows to the end by default; the alternative replaces only rows that have no times, status or lock. Rows with times always stay as they are, and a pasted bib with the same start time as an existing row is skipped as already listed.

**Locked rows.** Copying a row's time to Excel (Copy, or Copy all for every finished row) locks the row, shown by a padlock next to the elapsed time. Locking pins the row's times, so nothing can reflow into or out of it. A locked row ignores clicks, drags, voids and Recover time, so a stray click can't move the next-time marker into it or wipe a time that has already gone to Excel. The padlock, or right-clicking the bib, unlocks it; the times stay where they are. Rows can also be locked by hand from the same menu.

**Auto-hide copied rows.** With auto-hide on, rows whose times have been copied to Excel drop off the sheet, so the operator only sees the boats still in play. The most recently copied rows stay visible (the last 3 by default, adjustable) so a row doesn't vanish the moment it is copied and recent results stay in view for checking. A bar at the top of the sheet says how many rows are hidden, with Show all rows to see everything again. Unlocking a row brings it back. Hiding only affects the screen: hidden rows still take part in placement and Recover time, and Copy all still copies every row.

**Order warnings.** In each row, times should run start, then the splits in column order, then finish. The sheet never blocks or moves a time because of order, since an out-of-order time may be genuine and only its neighbour wrong, but it flags it:

- **Out of order:** a time earlier than a column before it (for example Split 2 before Split 1) gets a red outline and a small ! on both cells. Hovering says which pair is wrong.
- **Probably missed:** an empty cell where a later column already has a time (for example a finish with no start, or Split 2 with no Split 1) gets a dashed red outline and reads “missed?”. Elapsed reads “no start”.
- **Finish before start:** Elapsed shows a warning instead of a time, and Copy all writes CHECK for that row.
- The fix is the usual one: Recover time or key in the backup time. The warning clears when the order is right.

**Past midnight and over several days.** The sheet isn't only for canoe slalom: an overnight mountain bike race, for example, runs through midnight and can last days. Timys report only the time of day, so the sheet works out each impulse's day from when it was received: it takes the day that keeps the time closest to its receive time. This needs no time zone, isn't upset by the Timy and computer clocks being a little apart, and copes with impulses that sat in the uploader's queue for hours (it goes wrong only if one arrives more than 12 hours late). Ordering, placement, warnings, running clocks and elapsed times all use this, so a finish at 06:30 after a start at 18:00 the day before gives 45000 seconds. Times after the set's first day show a small +1d, +2d tag. A backup time keyed in late, even a day later, still lands on the right day, because the console records which moment it belongs to.

### Stopping, and the Activity view

**Live bar and Stop.** A bar above the set tabs always shows which set is live, with a red **Stop** button. Stop is for when something goes wrong, such as a faulty beam firing over and over and flooding the sheet, and for testing. When stopped, no set is live: impulses are still stored in the ledger, but none are placed on any sheet. The bar turns amber and reads Stopped. Make live on a set resumes racing.

**Activity view.** Outside racing, for example when setting up and walking the course to test each sensor, the console switches from Race sheet to Activity using a switch at the top of the page (it is not one of the set tabs). It shows every impulse on every channel as it arrives, whether or not a set is live.

- **A tile per channel** (C0, C1, …) shows the column and role it maps to (Start primary, Finish button, Split 1, or not in any column), the last time, how many impulses have arrived, and the gap since the previous one. A tile flashes when its channel fires, so a quiet beam stands out.
- **A live log**, newest first: sequence number, channel, device time, time since the last impulse on that channel, time since the last impulse on any channel (shows whether primary, backup and button fire together), the column, and which set the impulse went to, or “not on a sheet” if stopped.
- **Beep on impulse** (optional), with a different pitch per channel, so someone at the console can hear a beam being broken without watching the screen.
- **Clear view** only clears the screen; the ledger keeps every impulse.

### Time columns

The Timy labels each impulse with its channel, C0 to C4 (C0 to C8 on some models). The sheet turns each channel into a time column that the operator names and arranges. A channel appears as a column headed with its raw name, such as C3, the first time an impulse arrives on it, so no time is ever hidden by an unexpected channel.

- **Rename** a column by clicking its heading, for example C0 to Start, C2 to Split 1, C3 to Split 2 and C1 to Finish. The actual mapping depends on how the shed is wired.
- **Reorder** columns by dragging their headings. The usual order is Bib, Start, Split 1, Split 2, Finish, Elapsed. Bib always stays first and Elapsed always stays last.
- **Give each column a role:** start, split, finish or ignored. The role, not the name, decides which columns are subtracted for the elapsed time and where the markers go. Naming a column Start or Finish sets its role automatically, and it can be changed.
- **Hide** a channel that isn't used, such as a test beam. The sheet ignores its impulses, but they stay in the ledger.
- **Save the layout** as a preset, so the shed setup is chosen once and reused at every race.

A column is a source plus a channel. In the shed all columns come from one Timy; in portable mode the start column comes from the start Timy and the finish column from the finish Timy. Renaming or moving a column changes only the race sheet, never the ledger.

### Primary, backup and button channels

A start or finish column listens to several channels in priority order, for example Start = C0 › C1 › C2: primary beam, backup beam, push button. The operator sets the list by clicking the channel list under the column name. A split column usually has one channel.

**One crossing, several impulses.** When a boat crosses, the primary and backup beams fire within a few milliseconds and the button follows a fraction of a second later. Impulses on the same column's channels within 1 second are one crossing (a fixed rule, not a setting). A second impulse on the same channel inside the window starts a new crossing, so two boats finishing close together stay separate.

**Which time is used.** The highest-priority channel that fired. If the primary beam missed, the backup beam's time is used; if both missed, the button's. A time appears as soon as the first impulse arrives and is replaced if a higher-priority one follows within the window.

**Showing the source.** A short word beside the time says where it came from. Words read the same for everyone, where colours don't:

| Source | Beside the time |
| --- | --- |
| Primary beam | Nothing |
| Backup beam | backup |
| Push button or a tap | manual |
| Keyed in from a stopwatch | keyed in |

Hovering over a time names the channel it came from. To see every channel's time for a crossing, or to use a different one (for example if a splash broke the primary beam just before the boat), the operator right-clicks the cell and chooses Recover time. Elapsed times aren't flagged; the words beside the start and finish already show it.

**Voiding.** Voiding a crossing voids all its impulses together, so a splash that broke both beams is one click.

A possible option per column is to use the button as a filter: a beam impulse is only accepted if the button was pressed within 1 second, and the button's own time is used if no beam fired. That rejects splashes automatically but needs a button press for every boat.

_(See the clickable mock-up in `mockups/race-sheet.html`.)_

Bib 14 didn't start, so the operator clicked 15's start cell. A splash and a false finish were voided; either can be brought back with Recover time. Bibs 15 and 16 are on the course.

### Handling what happens on the course

Every fix is one click or one drag, with no confirmation dialogs, and every fix can be undone. The operator is often doing this while listening to two radio calls at once.

| What happens | What the operator does | What the sheet does |
| --- | --- | --- |
| False start (a bird or splash breaks the beam) | Right-clicks the time, False time | The time is voided and can be brought back with Recover time. Nothing else moves, and the cell stays open, so the boat's real time can still land there. |
| A time is wrong and the right one is known | Clicks × on the time | The time is voided and the cell is **cleared**: it stays empty and takes no automatic time, so nothing else moves. The key-in box opens on it; a keyed, dragged or recovered time can still go there. Right-click → Let automatic times land here again undoes the clearing. |
| False finish, seen in the shed or called on the radio | False time | The same as a false start, in the finish column. |
| One boat passes another | Drags one finish time onto the other boat's row | The two finish times swap. Both become pinned so they don't move again. |
| A competitor doesn't start, for example 14 of 13, 14, 15 | Clicks bib 15's start cell | The start marker jumps to 15, so the next start lands on 15. Bib 14 is marked DNS. |
| A marker is in the wrong place | Clicks the cell where the next time should go | The marker moves there. Clicking the cell below moves it down one. |
| A time landed on the wrong row | Drags it to the right row | If the target cell already has a time, the two swap. |
| A time was voided by mistake | Right-clicks the cell and chooses Recover time, or presses Undo | The time goes where it is dropped. |
| A competitor doesn't finish | Marks the row DNF | The finish marker skips that row. |
| A beam misses a boat; the backup timekeeper radios in a stopwatch time | Clicks the empty cell, types the time and presses Enter | The time is pinned in that cell and marked hand. See Missed beams below. |

**Automatic and pinned times.** A time the marker placed is automatic. A time a person dragged or placed is pinned. When a time is voided or a row is skipped, automatic times after it shift to fill the gap, in order, and pinned times stay where they were put. So voiding a false finish corrects the rows below it without any retyping.

**Recover time.** Right-clicking a cell, or selecting it and pressing Recover time, opens a list of every time recorded on that column's channels: in use, voided, or never placed on a row. Each crossing's channels read left to right in priority order, primary › backup › button, getting smaller down the hierarchy and edged in the cell colours (amber, violet). The dialog opens on the time currently in the cell, shown at the top (“In this cell now”) and marked in the list, with the channel in use filled in. Times that fall between the neighbouring boats are highlighted. For a start or finish, each crossing shows its primary, backup and button times separately, so the operator can pick any of them. The chosen time goes into the cell; a time already there is voided, or swaps if the chosen time came from another row. Canoe123 works the same way, so operators already know it. Nothing is ever deleted, so any time can be recovered.

### Missed beams: backup times

Sometimes a beam doesn't pick up a boat. A backup timekeeper with a stopwatch radios the time to the shed, and the operator keys it in.

1. **Click the empty cell** for that bib and column. The marker moves there and a box opens to type a time.
2. **Type the time and press Enter.** Either a time of day (`10:03:15.45`) or a run time (`2:15.33` or `135.33`). A run time is turned into a time of day from the row's start, or from its finish when keying a start.
3. **The time is pinned and marked hand.** An elapsed time that uses it is marked hand too, so the organiser can see which results are hand-timed.

A keyed time that falls before the boat's start, or a start after its finish, is refused with a message.

**When the next boat's time has already landed in the cell.** If the finish beam misses bib 15, bib 16's real finish lands in 15's cell. The operator keys 15's backup time into that cell anyway. The keyed time takes the cell, and the automatic time moves down to bib 16, where it belongs. If the radio call comes first, the operator can instead click 16's cell so 16's time lands in the right place.

**Where keyed times are stored.** The console posts each one to the ledger as an impulse from a manual source, such as `finish-backup`, flagged as keyed in, with the text exactly as typed and who typed it. Every time in a result then traces back to one append-only record, and race control sees the same backup times. A mistyped time is voided and keyed again; nothing is edited.

**Precision.** A keyed time is stored and shown exactly as typed. Elapsed time is calculated from the exact digits, and the hand mark shows it came from a stopwatch.

The Timy's own manual keys produce impulses flagged M, which arrive like any other impulse and are marked M on the sheet.

### Working under pressure

- **New times are obvious.** A new time flashes in its cell for a few seconds and its row scrolls into view.
- **Mouse, touch or keyboard.** Large targets for a touch screen, plus keys for the common actions: void the selected time, move the selection, undo.
- **Undo for everything**, and a history of every change with who made it and when.
- **The raw times never change.** Voids, moves and bibs live in the race sheet, not in the ledger, so every result can be traced back to the original impulse.
- **More than one screen.** Two people can work on the same sheet, for example one on the start radio and one on the finish radio. Changes appear on both screens at once.

### Time precision

The console shows every time exactly as the Timy shows it on its screen and printout, to the same number of decimal places. Nothing is rounded or truncated anywhere in the system. Elapsed time is finish minus start, calculated exactly at that same precision, so it always matches the printout.

Elapsed times are always copied in seconds (for example `95.432`), which Excel treats as a number. There is no format setting. Any rounding done in Excel is up to the organiser and is outside this system.

### Where the race sheet is stored

Race sheets are kept in the ledger's database, in their own tables, separate from the append-only impulse table. They can be edited, and every change is kept in a history.

| Table | Holds |
| --- | --- |
| Sets | Event, name (for example Heats), order, which set is live |
| Columns | Sheet, source and channels in priority order (for example club-timy-a C0, C1, C2), name, role (start, split, finish or ignored), position, hidden or shown |
| Rows | Set, position in start order, bib, scheduled start time, status (blank, DNS or DNF), note |
| Placements | Impulse sequence number, where it sits (a row's cell in one of the time columns, not on a row, or voided), and whether it is automatic or pinned |
| History | Every change, who made it and when |

Above the Sets table sit two more. **Organisations**: name, members and their roles, and the Timys registered to it. **Events**: organisation, name, dates, venue, state (upcoming, in progress, finished), the Timys it listens to, and its column layout, so Columns belong to an event rather than to a single set. Every set, row and placement then belongs to exactly one event.

The race sheet stays sport-agnostic: rows with a label, a start and an end. Race control doesn't use it; it does its own matching in its own database. Clubs that move from Excel to race control keep the same ledger and hardware.

## Race control application

Race control is a browser-based application that turns the ledger's raw impulses and penalties into runs and results. It can run on a laptop in the timing shed, on a club server, or on the hosted service, and several officials can use it at once from different places.

### What it does

- Manages the event: categories, start lists, bibs, scheduled start times and the competition format.
- **Matches impulses to boats.** Each start, split and finish impulse is linked to a bib, either automatically from the start order or by an operator.
- Combines run times with penalties to give run totals, rankings, and promotion to semi-finals and finals.
- Publishes results, start lists and live data for display screens and the public.
- Exports results in ICF formats and others where needed.

_How race control stores runs and handles several officials changing one run at once has been redesigned: see [the slalom race compiler plan](slalom-plan.md). The paragraph below is the original idea._

Race control reads impulses by querying the ledger over HTTP and subscribing to its impulse.received events. Every decision an operator makes, such as assigning an impulse to a bib, marking a false trigger or approving a penalty, is saved in race control's own database with a reference to the impulse's ledger sequence number. The full history of who did what is kept, and results can always be recalculated from the raw impulses plus these decisions.

### Officials and roles

| Role | Typical tasks | Can be remote |
| --- | --- | --- |
| Chief timekeeper | Confirms the clocks are synced, approves times, resolves disputes | Yes |
| Start operator | Confirms who started, handles false starts | Yes, but someone needs to be at the start in person |
| Finish operator | Matches finish and split impulses to bibs | Yes |
| Penalty controller | Reviews judge entries and resolves conflicting entries | Yes |
| Results and announcer | Publishes results, runs display screens | Yes |

Each person signs in with their own role. Two people can work on the same race, and each sees the other's changes immediately.

### Remote operation

Officials in a different city need only a browser and an internet connection. The course needs:

- the Timys and uploaders (or the timing shed) posting to a ledger the remote officials can reach
- people on site to set up and look after the equipment, and to watch the start and finish
- a reliable way for everyone to talk, such as a voice call or radio link (this system doesn't provide it)

Timing accuracy doesn't depend on the network, because every time is stamped by a Timy. Delay only affects how quickly results appear. Anything that must happen exactly on time at the course, like the start clock countdown, is run by the site agent (next section), not from the remote browser.

### Browser or desktop app

Start as a browser application so it works on any computer and tablet without installing anything. A desktop wrapper (such as Electron or Tauri) can be added later for the timing-shed laptop, bundling the local ledger and site agent into one installable app.

## Site agent

The site agent is a small program at the course that drives the hardware which must react on time locally: the start clock and the GAZ boards. It runs on the timing-shed laptop or on a Pi, and uses the same software as the uploader.

### Start clock

The ALGE start clock is a slave display that needs a full update every second: time of day, countdown, red/yellow/green light, horn and (ASC3 only) bib. If that came from a remote browser, a network delay would show as a late beep or a frozen countdown.

Instead, the site agent receives the start list and scheduled start times, then runs the countdown itself from its local clock. Remote officials can still delay, stop or skip a starter; the agent applies the change at the next second. If the connection drops, the countdown carries on from the last schedule it received.

### GAZ boards

Each board is set up with an address and what it should show: time of day, bib at start with countdown, run time, total time, penalties, rank, or time to beat. The agent listens to race control's live updates and sends a new line only when the shown value changes. Boards on one cable share a single connection and are told apart by address.

### Penalty entry

Penalty entry is a mobile web app: judges open a link in the browser on any tablet or phone, with nothing to install from an app store. It is built for touch and outdoor use (large buttons, high contrast, readable in sunlight) and can be added to the home screen to open like an app. Each device posts penalties to race control over HTTP. Penalties are race data, so they're stored in race control's database, not the ledger. It works offline: a device keeps its entries if it loses Wi-Fi or mobile data and sends them when it reconnects. This means a remote penalty controller sees gate judges' entries as soon as they're made.

### Connections

All hardware connects through either a serial-to-Ethernet adapter on the network or a USB-serial adapter on the agent's computer. No built-in COM port is needed.

## Reliability, offline behaviour and security

A race must be able to carry on, with no data lost, when any single part fails. Each failure has a fallback:

| Failure | What happens | Fallback |
| --- | --- | --- |
| Internet drops at the course | Uploaders keep posting to the local ledger, or queue impulses themselves; tablets queue penalties | Queued data is sent when the connection returns; local officials keep working |
| Uploader fails | The Timy keeps recording into its own memory and printer | Replace the uploader, or read the Timy's memory afterwards |
| Timy fails | Its beam stops recording | In the shed, the backup Timy; in portable mode, hand timing, then enter the times by hand |
| Race control browser closes | Nothing is lost: impulses are in the ledger and decisions are in race control's database | Reopen it on any device |
| Remote officials lose contact | The site agent keeps the start clock and boards running | An official on site takes over in a browser |
| Timys not synced in portable mode | Every elapsed time is off by the same amount | Sync by cable before every race day, and check with a test run through both beams |

### Security

- **Devices:** each uploader gets its own ledger key for its source, and each tablet gets its own race control key for one event. Keys can only add data, never change or delete it, and can be revoked if a device is lost.
- **Two modes** (see [security-plan.md](security-plan.md)): **local mode** at the course, where anyone on the LAN can use the console after typing their name; and **network mode** for servers on the internet, with passkey sign-in and race leads who invite the officials for each race. One deployment is one club; there are no organisations inside the system.
- **Officials:** sign in per event with a role (see Race control). Only the chief timekeeper can approve or apply corrections to times.
- **Public:** read-only access to results and live data, if the organiser allows it.
- **Transport:** all connections to a hosted ledger use HTTPS. Local-only ledgers on a private network can run without it.

## Technology choices

Everything is written in TypeScript, so the ledger, uploader, site agent, race control and tablets share one language and one set of data definitions.

| Part | Technology | Why |
| --- | --- | --- |
| Ledger, uploader, site agent | Node.js (24 or later) | One runtime on Mac, Windows, Linux and Raspberry Pi; mature serial port support (`serialport`); built-in TCP and UDP |
| Storage | PostgreSQL everywhere, with Drizzle | One code path for hosted, club-server and course setups. At the course it runs in Docker on the laptop or on a Raspberry Pi. The ledger and race control each have their own schema |
| Services | NestJS | Clear structure for the API, live stream and sign-in |
| Live updates | WebSockets or server-sent events | Pushes impulses and results to every screen within about a second |
| Race control, tablets, display screens | Web app (React or Svelte) | Runs in any browser on laptops, tablets and TVs |
| Desktop packaging (later) | Tauri or Electron | One installable app for the timing-shed laptop |
| Uploader hardware | Raspberry Pi with USB-to-RS232 adapter | See Timing edge device |

### Shared rules package

The competition rules are kept in one package that every part uses, separate from any screen or device code. This includes run time and penalty totals, ranking, team events, and promotion through heats, semi-finals and finals. Rules that vary between competitions are configuration rather than code, and every rule has automated tests with known race results.

### Simulators

There are simulators for the Timy (clock ticks and impulses), the start clock and the GAZ boards, so the whole system can be developed, tested and demonstrated without the real hardware.

### Open source

The whole system is published under the MIT licence.

### Sign-in and editions

- **Open-source version:** one organisation, with simple sign-in for people.
- **Single-site version:** a ledger that only serves one course (a laptop or club server on the site network) can run with no sign-in at all.
- **Hosted by Apturo (possibly paid):** richer user management, such as several organisations, roles and invitations.
- In every version, each uploader posts with its own key, which can only add impulses and can be revoked.

## Roadmap

Each phase ends with something usable at a real session, so the system can be tested at the club well before it's complete.

1. **Timy to ledger, with results in Excel.** Timy simulator, uploader on a laptop, local ledger, and the ledger console's race sheet for matching start and finish times to bibs and copying elapsed times into Excel.
   - Done when the real Timys in the shed send every impulse to the ledger with nothing lost or duplicated, including after the cable or network is pulled, and a club race has been timed with the ledger console and Excel.
2. **Basic race control.** Start list, matching impulses to bibs, run times, and a results page.
   - Done when a club training session can be timed with results matching the Timy printout.
3. **Penalties.** Mobile web app for judges, posting to race control, and penalty review.
   - Done when a club race is run end to end on the new system, with Canoe123 or paper as backup.
4. **Course hardware.** Site agent driving the ALGE start clock and both GAZ boards.
   - Done when the start clock counts down and beeps correctly from the start list, and both boards show the right information.
5. **Portable boxes.** Pi uploader in a weatherproof box with a battery and 4G.
   - Done when a race at a course without wiring is timed with start and finish in separate boxes.
6. **Hosted and remote.** Hosted ledger, copying from local ledgers, sign-in and roles, and remote race control.
   - Done when a race is run by an official in another city.
7. **Full competitions.** Heats, semi-finals and finals, team events, ICF import and export, and public live results.
   - Done when a full regatta is run on the new system.

## Open questions

- [ ] Which Timy models and firmware do we have, and does their USB link work from Linux and macOS, or should we use RS232?
- [ ] How is the shed wired: which beam goes to which Timy channel, and are both Timys connected to every beam?
- [ ] In portable mode, how are splits recorded: a third box, a wire to the nearest box, or no splits?
- [ ] Is the start clock an ASC2 or an ASC3? How many digits do the GAZ boards have, what addresses are they set to, and are they on one cable?
- [ ] What do the current penalty tablets run, and can they post to the new race control or do they need replacing?
- [ ] Who runs the public hosted ledger, and who pays for it?
- [ ] Do backup stopwatches record time of day (synced to the Timy) or run time from the start? The console accepts both; which is normal decides what the entry box suggests first.

## Appendix: hardware protocols

These formats are working notes. They haven't yet been checked against ALGE's documentation or tested on our hardware. Every message is a line of text ending in a carriage return (`\r`).

### ALGE Timy

Sent to the Timy:

| Command | Purpose |
| --- | --- |
| `CHK1` | Turn on checksums |
| `EMU1` | Emulation mode |
| `DTC<channel>00.20` | Set a channel's delay time (0.20 s; 0.30 s for photocells in one variant) |
| `CLR` | Clear memory |
| `SYNDyy-MM-dd` then `SYNMHH:MM:SS.0000` | Set the date and time |
| `DTP<text>` | Print a line on the Timy's printer |

Received from the Timy:

| Message | Format |
| --- | --- |
| Clock tick (every second) | `HH:MM:SS.F…`; character 9 = `0` means a whole second of official time of day |
| Impulse (more than 24 characters) | Character 0 = status (`c` cleared, `?` invalid, `m` ignored); 1–4 = impulse number; 6–7 = `C` + channel; 8 = `M` for manual; 10–21 = time of day |
| Bib entered on the keypad | `nNNNN` |

### ALGE start clock (ASC2 and ASC3)

| Message | Format |
| --- | --- |
| Status, sent every second | `=D` + time of day `HH:MM:SS` + countdown (4 characters, e.g. `0:10`) + light (`1` red, `2` yellow, `3` green) + horn (`0` off, `1` long, `2` short) + bib (3 digits, ASC3 only) |
| Brightness | `=B<0–9>` followed by `=SLAVE` |

Suggested defaults: yellow from 5 s before the start, green from 3 s; long beep at 0:10 and at 0:00, short beeps from 0:05 to 0:01.

### ALGE GAZ boards

6-digit frame, 24 characters: address letter (`A` = board 1 … `J` = board 10) + bib (3) + 8 spaces + digits 1–2 + separator + digits 3–4 + separator + digits 5–6 + space + rank (2). Separators are `:` for time of day, a space and `.` for run times, and spaces otherwise. Boards with 8 or 3 digits, and an older format with no address, use variations of this frame.
