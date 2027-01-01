# How Apturo Timing fits together

Apturo Timing records every time a timer captures, keeps it safe, and gets it to the people and programs that turn times into results. This page explains each part, how they connect, and why they're split up this way.

For a short version with pictures, see [How it works](https://slalom.apturo.app/timing.html) on the website. If you just want to time a race, start with [Timing a race with the race sheet and Excel](excel.md). If you want to build something, read this page and then [Building a timing program for your sport](timing-programs.md).

## The big picture

```
  At the course                          Anywhere (course laptop, club server, or hosted)
  ─────────────                          ───────────────────────────────────────────────

  ALGE Timy ──► Uploader ─────────────►  ┌──────────────────────┐
  (beams,       (laptop, Mac/Windows     │       LEDGER         │◄── Ledger console
   buttons)      app, or Raspberry Pi)   │  every impulse, kept │    (race sheet → Excel)
                                         │  exactly, 3 months   │
  iPhone or Android phone ────────────►  │  sport-agnostic      │◄── AI assistants (MCP)
  (camera, or a tap)                     └──────────┬───────────┘
                                                    │
                                    live stream     │   HTTP
                                                    ▼
                                         ┌──────────────────────┐◄── Judges' phones
                                         │  Timing program for  │◄── Entries from paddlers
                                         │  a sport (the slalom │◄── AI assistants (MCP)
                                         │  app is the first)   │──► Results, live board
                                         └──────────┬───────────┘
                                                    │
                                                    ▼
                               Site agent (planned) ──► start clock, GAZ boards
```

There are three layers:

1. **Capturing times.** A timer such as an ALGE Timy records an *impulse* each time a beam is broken or a button pressed. An **uploader** beside it sends every impulse to the ledger, and keeps them safely on disk if the network drops. A phone can be the timer and the uploader in one.
2. **The ledger.** One place that stores every impulse exactly as the timer reported it, never changes it, and serves it to anything allowed to read it, live. It's a working store, not an archive: impulses are kept for three months.
3. **Making sense of times.** Programs that know about a sport read the ledger and work out results. There are two so far: the **ledger console**, a race sheet for any sport that pairs starts with finishes and copies elapsed times into Excel, for races of up to 1,000 competitors who start one at a time; and the **slalom app**, which runs a whole canoe slalom race, from entries to results.

## Impulses: the one thing everything shares

An impulse is the smallest fact in timing: *this channel on this timer fired at this time of day.* For example:

| Field | Example | Meaning |
| --- | --- | --- |
| uploader | Shed Timy | Which timer it came from |
| channel | `C0` | Which input fired (a start beam, a finish button…) |
| deviceTime | `10:42:13.0805` | Time of day exactly as the timer reported it, to its full precision |
| deviceNumber | `41` | The timer's own running number for the impulse |
| flags | `manual` | Anything the timer said about it |
| raw | ` 0041 C0  10:42:13.0805` | The line the timer sent, kept for audit |

Impulses don't say who crossed the line, which race they belong to, or whether they count. That's decided later, by people and programs, and it can always be changed. The impulse itself never is.

## The ledger is sport-agnostic

The ledger deliberately knows nothing about any sport. It has no idea what a bib, a gate penalty, a heat or a lap is. It stores impulses and the uploaders they came from, and that's all.

This is the most important design decision in the project:

- **The raw facts stay while they matter.** While an event is in use, its results can always be recalculated from the original impulses. A wrong decision ("that was a splash, not a finish") is corrected where the decision lives, and the impulse stays in the ledger. Three months after an event was last used it's archived (each run's start, finish and elapsed time are kept) and its impulses can go.
- **Any sport can use it.** Canoe slalom, mountain biking, running, rowing, motorsport or ski racing all produce the same thing at the timer: a channel firing at a time. One ledger can serve them all, and a single course can be timed by programs for different sports on different days.
- **The parts can change independently.** A new timing program can be written without touching the ledger or the uploaders. A new kind of timer only needs an uploader that produces impulses.
- **Races can run past midnight, or for days.** Each time of day is placed on a running clock, using the day it was received, so overnight and multi-day events work.

### What the ledger guarantees

- **Append-only.** The database itself refuses to change an impulse, and deletes one only for the nightly purge: once it's older than `IMPULSE_KEEP_DAYS` (90, never under 30) and no open event can use it. A race is never half removed.
- **Exact.** Times are stored at the full precision the timer reports and never rounded anywhere in the system. Any rounding happens in Excel or in a sport's rules, on purpose.
- **Nothing doubled.** Every impulse carries an id chosen by its uploader, so sending it twice (after a crash or a dropped connection) stores it once.
- **Live.** Programs can follow new impulses as they arrive, over a server-sent event stream, and catch up from any point after a disconnection.
- **Open.** It's a plain HTTP API, documented in the [ledger README](../apps/ledger/README.md), with a typed client in [`packages/ledger-client`](../packages/ledger-client).

### Where a ledger runs

The same program runs in three places:

| Where | Mode | Who uses it |
| --- | --- | --- |
| A laptop at the course | `local`: no sign-in, anyone on the course network types their name | A club race with no internet |
| A club's own server | `network`: sign in with passkeys | A club that wants its races online |
| Hosted by Apturo | `network`, shared by many clubs | Anyone; officials can follow from anywhere |

On a shared ledger there are no club accounts to set up. People own their uploaders and their events, and invite whoever they need. See [docs/network-plan.md](network-plan.md) and [docs/security-plan.md](security-plan.md).

## Uploaders

An uploader is the bridge from one timer to the ledger. There's one per timer, so a timing shed with two Timys has two uploaders. Each one:

- writes each impulse to disk *before* sending it, then sends impulses in order, in batches. If the network is down, they wait on disk and go when it's back, even after a restart.
- checks in every 30 seconds, so the console can show whether it's online, whether it can reach its timer, how far the timer's clock is from real time, and how many impulses are waiting.
- pairs with a ledger by showing a short code that someone types into the ledger console or the slalom app. No keys to copy around.

With a Timy it also notices **missed impulses**: the Timy numbers its impulses, so a gap means some fired while the uploader wasn't listening. It reports exactly which ones, so they can be recovered from the Timy's memory or printout.

It comes in three forms:

- **[Apturo Uploader](../apps/uploader-desktop)**, an app for macOS and Windows with a set-up wizard, settings, and an icon in the menu bar or notification area that turns green, amber or red.
- **[The command-line uploader](../apps/uploader)**, for a Raspberry Pi in a weatherproof box and for developers.
- **Apturo Uploader for [iPhone](../apps/uploader-ios) and [Android](../apps/uploader-android)**, for clubs without a Timy. The phone's camera records a time when a competitor's head crosses a line on the screen, or someone taps as each one crosses. Times are good to a few hundredths of a second. Pictures stay on the phone.

The uploader is the part that matters most on race day, so it gets the most testing. Its end-to-end tests pull the network, kill the uploader, drop the Timy connection and fire impulses while it's stopped, and check that nothing is lost or doubled.

## The ledger console: the race sheet and Excel

The ledger has its own web page, the **ledger console**. It works for any sport, and needs nothing but a browser and Excel.

Many clubs already work out results in a spreadsheet, and trust it. So the race sheet doesn't try to replace that. It replaces the hard part: getting accurate start and finish times matched to the right boats.

- Paste a start list from Excel (bibs, names, start times).
- As boats start and finish, times land on the next boat automatically. Fix the usual problems in one move each: void a splash, drag a time to the right boat, recover a time that went astray, key in a stopwatch time if a beam missed.
- Copy the elapsed times (in seconds, at full precision) and paste them into Excel.

Several people can have the same race sheet open at once, on different computers, and every change is shared live and can be undone. The race sheet works for any sport with starts, optional splits and finishes. The guide is [Timing a race with the race sheet and Excel](excel.md), and the full feature list is in the [console README](../apps/ledger-console/README.md).

Underneath, the race sheet is an example of a timing program. It keeps its own decisions (which impulse belongs to which boat) as a log of actions next to the ledger, and works out the sheet by replaying that log over the impulses. It never changes an impulse.

## Timing programs for each sport

Everything sport-specific lives in a **timing program** that reads the ledger. A timing program:

- follows the ledger's impulses for the timers it cares about
- keeps its own database of the sport's ideas: competitors, classes, penalties, which impulse is whose start or finish, corrections
- works out results by its sport's rules, and can always recalculate them from the impulses

The first is the **slalom app** ([`apps/slalom`](../apps/slalom), its pages in [`apps/slalom-web`](../apps/slalom-web), and its rules in [`packages/slalom-rules`](../packages/slalom-rules)). It has its own database and reads the ledger with a read-only key:

- **Entries and start lists.** A public event page, online entries from paddlers and parents, and a start list made from them or pasted from Excel. A race can be downloaded to a laptop and timed at the course.
- **The run sheet.** Times land on the next boat as on the race sheet, with the same fixes, beside each boat's gates, penalties, total and rank.
- **Penalties from judges' phones.** Judges open the race's QR code and tap 0, 2 or 50 for each gate. Taps wait on the phone while there's no signal. The last entry for a gate counts, or the majority when a race has crowd judging on.
- **Results.** Best of two runs, combined runs, or heats, semi-finals and finals, by class, with who goes through to the next round. The public page and a live board follow the race as it happens.

Still to come are the **site agent** ([`apps/site-agent`](../apps/site-agent)) at the course, driving the ALGE start clock (countdown, lights and horn) and GAZ display boards; printed checklists; enquiries and protests; and team events. The reasons behind the design are in [the slalom plan](slalom-plan.md).

Other sports can follow the same pattern without changing anything below them. [Building a timing program for your sport](timing-programs.md) explains how.

## AI assistants

Anyone with an account can make a personal key and connect Claude, or another assistant that supports the Model Context Protocol (MCP). The ledger and the slalom app each have their own server:

- **The ledger's** prepares start lists and reads times for the race sheet: "make a Semi-finals sheet from this spreadsheet". See [mcp.md](mcp.md).
- **The slalom app's** sets up races, reads results and fills a final once you've seen a preview: "who goes through if we take the top 10 in each class?" See [slalom-assistants.md](slalom-assistants.md).

Running the race stays with people: an assistant never enters, moves or removes a time or a penalty.

## Where things are in the code

| Folder | What it is | State |
| --- | --- | --- |
| [`apps/ledger`](../apps/ledger) | The ledger: NestJS, PostgreSQL and Drizzle, with sign-in, events, sites and the MCP server | Working |
| [`apps/ledger-console`](../apps/ledger-console) | The ledger's web page: race sheet, events, sites, uploaders, people | Working |
| [`apps/uploader`](../apps/uploader) | Command-line uploader, and the library the desktop app uses | Working |
| [`apps/uploader-desktop`](../apps/uploader-desktop) | Apturo Uploader for macOS and Windows (Electron) | Working, unsigned builds |
| [`apps/uploader-ios`](../apps/uploader-ios) | Apturo Uploader for iPhone: an uploader that times crossings with the camera (Swift) | Working, on the App Store |
| [`apps/uploader-android`](../apps/uploader-android) | Apturo Uploader for Android: the same app for Android phones (Kotlin) | Working, on Google Play |
| [`apps/slalom`](../apps/slalom) | The slalom app: entries, start lists, times, penalties, results and its own MCP server | Working |
| [`apps/slalom-web`](../apps/slalom-web) | The slalom app's web pages: run sheet, judges' phones, event pages, live board | Working |
| [`apps/penalty-entry`](../apps/penalty-entry) | Only a pointer: the judges' phones are part of the slalom app | |
| [`apps/site-agent`](../apps/site-agent) | Drives the start clock and GAZ boards at the course | Planned |
| [`packages/timy`](../packages/timy) | ALGE Timy protocol: reading lines, building commands | Working |
| [`packages/race-sheet`](../packages/race-sheet) | The race sheet's logic, shared by the ledger and the browser | Working |
| [`packages/ledger-client`](../packages/ledger-client) | Typed client for the ledger's API and live stream | Working |
| [`packages/auth`](../packages/auth) | Passkey sign-in, invitations, recovery, audit log | Working |
| [`packages/mail`](../packages/mail) | Email by Amazon SES, SMTP, or to the log for development | Working |
| [`packages/exact-time`](../packages/exact-time) | Time-of-day arithmetic at full precision, never rounded | Working |
| [`packages/alge-displays`](../packages/alge-displays) | GAZ board and start clock message formats | Planned |
| [`packages/uploader-pages`](../packages/uploader-pages) | The Uploaders and Sites pages, drawn by the ledger console and the slalom app | Working |
| [`packages/slalom-rules`](../packages/slalom-rules) | Canoe slalom rules: classes and ages, penalties, totals, results, who goes through | Working |
| [`packages/slalom-client`](../packages/slalom-client) | Typed client for the slalom app's API | Working |
| [`tools/simulators`](../tools/simulators) | A pretend Timy on a network port, for working without hardware | Working |
| [`tools/timy-probe`](../tools/timy-probe) | Connect to a real Timy and print what it sends | Planned |
| [`infra`](../infra) | Apturo's own hosting on AWS (CDK) | Working |

Everything is TypeScript, as ES modules, except the phone apps (Swift and Kotlin). Services use NestJS, PostgreSQL and Drizzle, and tests use Vitest against a real Postgres. See [CONTRIBUTING.md](../CONTRIBUTING.md) to get it running.

## What hasn't been done yet

Being honest about the state of things:

- **No real Timys yet.** The Timy side has been built and tested against a simulated one. Real Timys come next, then the start clock and GAZ boards. See [docs/hardware](hardware/README.md).
- **Apturo's hosting** ([`ledger.apturo.app`](https://ledger.apturo.app) and [`slalom.apturo.app`](https://slalom.apturo.app)) is new (live since December 2026). Each app sleeps when nobody's using it, so the first visit of the day takes up to a minute while it starts; uploaders keep every time meanwhile.
- **The Mac and Windows uploader has no download yet**, and the installers you build aren't signed, so macOS and Windows warn the first time you open the app. It hasn't been tried on Windows.
- **The Android uploader** hasn't timed a real race yet. One older phone was too slow, so the app [checks the phone first](../apps/uploader-android/README.md#minimum-phone). It's on [Google Play](https://play.google.com/store/apps/details?id=app.apturo.uploader).
