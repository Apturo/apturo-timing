# Timing a race with the race sheet and Excel

This guide is for race organisers and timekeepers. You don't need to be technical. It covers timing a race with ALGE Timys, the ledger console's **race sheet**, and the spreadsheet you already use for results.

> **Early days.** Everything here has been built and tested with a simulated Timy, not yet at a real race. Keep the Timy's printer running as your backup, as you would anyway, and please [tell us](https://github.com/apturo/apturo-timing/issues/new/choose) what works and what doesn't.

## How it works

1. Each Timy is connected to a computer running **Apturo Uploader**, which sends every time it records to the **ledger**.
2. You open the **ledger console** in a web browser and paste in your start list.
3. As boats start and finish, the race sheet puts the times on the right rows and works out each elapsed time.
4. You copy the elapsed times and paste them into Excel, where you add penalties and work out results as usual.

**Up to 1,000 competitors.** The race sheet is for races where competitors start one at a time from a start list, such as canoe slalom, club time trials or hill climbs, with up to 1,000 starts in an event. It slows down beyond that, and it doesn't suit mass starts (a marathon or a big MTB race), where who finished can only come from a chip or a bib reading rather than from the start order.

You can have the race sheet open on more than one computer. Everyone sees the same sheet, and changes appear everywhere straight away. If two people change the same time or boat at almost the same moment, the second change isn't made: that person is told who changed what (for example "Sam changed bib 12's Finish a moment ago"), their sheet catches up, and they can check it and try again. The same goes for copying: if a boat's times changed while you were copying them, you're told to copy again.

**Running a canoe slalom race?** The [slalom app](../apps/slalom/README.md) does the penalties and results for you, without Excel. Set each race up in one place only.

## Before race day

### Choose where the ledger runs

- **At the course, with no internet:** run the ledger on a laptop at the course. Anyone on the course Wi-Fi can open the console by typing the laptop's address into a browser, and there are no accounts. Someone technical sets this up once (see [Running a ledger](../apps/ledger/README.md#running-it)).
- **On the internet:** use a ledger your club runs, or Apturo's hosted ledger when it's available. You sign in with a passkey (your fingerprint, face or phone), and officials can follow the race from anywhere.

### Set up the uploaders

On each computer connected to a Timy, install **Apturo Uploader** and follow its wizard:

1. **Connect your Timy.** Choose USB cable or network adapter. The wizard checks it can hear the Timy and asks you to fire a channel.
2. **Name it**, for example "Shed Timy".
3. **Choose your ledger.**
4. **Connect it.** If the wizard shows a code, open the console, go to **Uploaders** and type it in.

The uploader then sits in the menu bar (Mac) or by the clock (Windows). Green means all's well. Amber means it's waiting for something, such as the internet; times are kept safely on the computer meanwhile. Red means something needs attention, such as the Timy cable. Click it to see what's wrong.

### Set up the site once

In the console, open **Sites** and add your course. Give it a **configuration** that says which Timy channel is which: for example Start = C0, with C1 as the backup beam and C2 as the push button; Finish = C5, then C6, then C7. **Shed preset** fills in a common layout. You only do this once. Every race at that site starts from it.

## On race day

### 1. Create the event

**New event**, choose the site and configuration, and give it a name and date.

### 2. Do the ready check

The event opens with a **ready check**:

- each uploader is online and can reach its Timy
- the Timys' clocks agree
- every beam and button has fired recently (walk the course and break each beam; each one lights up as it fires)
- no impulses were missed (old gaps that don't matter, from yesterday say, can be cleared with **Clear**)

Green means go. Amber items tell you what to do.

### 3. Paste the start list

Make a **set** for each round (Heats, Semi-finals, Finals, or whatever your sport calls them). In Excel, select the start list and copy it, then choose **Add to start list** and paste:

```
Bib   Name            Start
1     Alex Smith      10:00:00
2     Sam Jones       10:01:00
```

- Every competitor needs a line; everything on it is optional. **No bibs?** Paste just the names and they're numbered in start order from a first bib (1, or the next after the bibs already in the set). Type any **missing bibs** (bibs often go missing), such as `7, 12` or `20-25`, and they're skipped.
- **Bibs…** above the sheet numbers the bibs again from any boat on, the same way: a first bib, one apart, skipping missing ones. Locked rows keep theirs.
- **Copy from another set.** A new set can take its competitors from another set instead of a paste, for example the semi-finalists from the heats: in the same start order, or by elapsed time (fastest first, or fastest last as in many finals). Keep their bibs, or start fresh and number them in the new order. Names come too; start times don't. Competitors with no elapsed time count as slowest.
- **No start times?** Paste just bibs and names, then press **Start times…** above the sheet: type the first start (10:00) and the gap between boats (1:00, or 0:45), and every boat gets a time. It previews them before applying.
- With a header row, the columns are worked out from it. Other columns such as Club or Class are ignored.
- A bib can appear more than once (two runs each). Reruns can be added later with a right-click.
- Pasting again adds to the list and never touches rows that already have times.


**Start countdown.** When the live set's boats have start times, the bib of the boat that's due gets a small green dot from 30 seconds before its start, so a radio call ("15 is about to go") is easy to check. With **Countdown beeps** on (the toolbar), you hear a beep each second for the last 5 seconds and a long one at the start, like a start clock. Turn it off if you'd rather not; the dot still shows.

### 4. Make it live

Press **Make live**. New times now go to this set. Only one set is live at a time. When the next round starts, make that set live. The red **Stop** button stops times going to any set, which is useful if a beam starts firing on its own. The times are still kept. When a set stops (or you finish the event), boats with a time but no finish are marked **DNF** and boats with no times **DNS**; a warning lists them first, and you can untick the marks if you're only pausing. Once a set has stopped, its "missed?" hints go away.

### 5. Watch the times arrive

Two markers show where the next start and the next finish will land. As boats go, the times fill in and the elapsed time appears. A word beside a time says where it came from: nothing for the main beam, *backup* for the backup beam, *manual* for the push button and *keyed in* for a time typed in by hand.

### 6. Fix what goes wrong

Every fix is one move, with no "are you sure?" boxes, and everything can be undone with Ctrl+Z (Cmd+Z on a Mac):

| What happened | What to do |
| --- | --- |
| A time is wrong and you have the right one | Click **×** on it. The cell is cleared and stays empty (nothing else moves), and the box to key in the right time opens |
| A splash or a bird broke the beam | Right-click the time, **False time**. It's voided and the cell stays open, so the boat's real time can still land there. Nothing else moves |
| A boat didn't start | Click the next boat's start cell; the skipped one shows DNS |
| Times are on the wrong boat, or a boat overtook | Drag the time to the right row, or click it and then click the other boat's time (two times swap). It asks before changing anything. |
| A time went missing | Right-click the cell, **Recover time**, and pick it from every time recorded around then. It shows a **probable time** and marks the closest one |
| Times are firing that shouldn't land on the next boat (beam testing, a hold-up) | Click the marked next cell to **pause** that column; click it again to resume. Times that arrive while paused are kept for Recover time |
| A beam missed and the backup timekeeper radios a time | Right-click the cell, **Key in backup time**, and type it (time of day, or run time) |
| A competitor is held up and will start later | Drag the grip (⋮⋮) beside their bib to where they now start. Times already on the sheet stay put |
| The race is held up (a swim, a delay) | Right-click the next boat's bib, **Delay from here…**, and type the minutes: it and everyone after it move back |
| A boat needs a rerun | Right-click its bib, **Add rerun** |

Times are never deleted while the event is in use. Anything voided or moved can be brought back. Three months after anyone last changed an event it's **archived**: its start lists and each run's start, finish and elapsed time are kept (Copy all still works), but splits and the raw times go and it can't be changed. The race sheet warns two weeks before.

**Every time stays where it landed.** A time only gets into a cell when it arrives from a beam or button, or when you put it there (drag, swap, Recover time, key in). Nothing you do elsewhere slides other boats' times along: marking a boat DNS or DNF, clearing a start, adding a row, Undo, hiding a column. If a time is on the wrong boat, move it yourself. A row with times can't be removed until they're moved or cleared, and keying a time into a cell that has one replaces it (the old one can be recovered).

### 7. Copy into Excel

- **Copy** on a row copies that boat's times. **Copy all** copies the whole set, with a header row, ready to paste into Excel.
- Elapsed times are in seconds at the Timy's full precision, for example `95.4321`, so Excel can do the rounding your rules need.
- Copied rows are locked (a padlock) so they can't change by accident. Click the padlock to unlock one. Copied rows can be hidden, so the sheet only shows boats still in play.
- A finish before its start shows a warning, and Copy all writes CHECK.

Then add penalties and work out results in Excel, as you always have.

## Using an AI assistant

If you use Claude, you can connect it to the ledger with a personal key from your **Account** page. Then you can say "make a Semi-finals set from this spreadsheet" or "give me the Heats times". See [AI assistants](mcp.md).

## Something not right?

[Open an issue](https://github.com/apturo/apturo-timing/issues/new/choose). You don't need to know anything about code. Say what you were doing, what you expected and what happened, and add a screenshot if you can.
