# Apturo Timing

**Open-source timing for canoe slalom and any other timed sport.**

Apturo Timing takes every time your timers record, keeps it safe and exact, and gets it to the people working out results, whether they're in the timing shed, on a laptop at the course, or in another city. It works with ALGE Timy timers today, and is designed so any sport and any kind of timer can join in.

It's inspired by Canoe123, a canoe slalom timing program that is now retired, and is free and open source under the [MIT licence](LICENSE).

> **Status: early.** The ledger, the uploaders, and the race sheet for working with Excel are built and well tested, but only with a simulated Timy so far. Canoe slalom race control, penalty entry and the course displays are next. See [what's working](#whats-working).

## How it works

```
 ALGE Timy ─► Apturo Uploader ─►  LEDGER  ◄─ Ledger console: race sheet → Excel
 ALGE Timy ─► Apturo Uploader ─►  (every   ◄─ AI assistants: start lists, results
                                  impulse,
                                  exact,     ─► Timing programs for each sport
                                  3 months)     (canoe slalom first) ─► start clock, boards
```

- **Uploaders** sit beside each timer and send every *impulse* (a beam broken, a button pressed) to the ledger. If the network drops, they keep everything on disk and catch up later. Nothing is lost and nothing is doubled.
- **The ledger** stores every impulse exactly as the timer reported it, to its full precision, and never changes one. It keeps them for three months, or for as long as an event still uses them. It knows nothing about any sport, so canoe slalom, mountain biking, running or rowing can all use it.
- **The ledger console** is the ledger's own web page. Its **race sheet** matches start and finish times to bibs, deals with splashes, missed beams and overtaking in one move each, and copies elapsed times into Excel. You don't have to give up the spreadsheet you trust.
- **Timing programs** know about a sport. They read the ledger and keep their own decisions, so results can always be recalculated from the original times. Canoe slalom race control is first.

Read [How Apturo Timing fits together](docs/overview.md) for the full picture.

## Who it's for

| You are… | Start here |
| --- | --- |
| A race organiser or timekeeper | [Timing a race with the race sheet and Excel](docs/excel.md) |
| Setting up a timer at the course | [Apturo Uploader](apps/uploader-desktop/README.md) (Mac and Windows), or the [command-line uploader](apps/uploader/README.md) (Raspberry Pi) |
| Running a ledger for your club | [The ledger](apps/ledger/README.md), and [running it on the internet](docs/deploy.md) |
| Building timing for another sport | [Building a timing program for your sport](docs/timing-programs.md) |
| Using Claude or another AI assistant | [AI assistants (MCP)](docs/mcp.md) |
| Wanting to help | [Contributing](CONTRIBUTING.md) |

## What's working

| Part | State |
| --- | --- |
| [Ledger](apps/ledger): append-only store, live stream, passkey sign-in, events, sites, AI assistant (MCP) server | Working |
| [Ledger console](apps/ledger-console): race sheet, events, sites, uploaders, ready check, people | Working |
| [Apturo Uploader](apps/uploader-desktop) for macOS and Windows: set-up wizard, menu bar or tray icon | Working, unsigned test builds |
| [Command-line uploader](apps/uploader) for Raspberry Pi and servers | Working |
| [Apturo Uploader for iPhone](apps/uploader-ios): times a club race with phone cameras, or as a tap button, no Timy | Built, not yet tried at a race |
| [Apturo Uploader for Android](apps/uploader-android): the same for Android phones | Built, tried in the emulator only |
| [Timy simulator](tools/simulators) for working without hardware | Working |
| Tested with real ALGE Timys | Next |
| [Canoe slalom race control](apps/slalom), [penalty entry](apps/penalty-entry), [start clock and GAZ boards](apps/site-agent) | Planned |
| [Hosted ledger at `ledger.apturo.app`](https://ledger.apturo.app): free, open sign-up; it sleeps when nobody's using it and wakes in about a minute | Working |

The longer-term plan is in the [design document](docs/design.md#roadmap).

## Try it

You need [Node.js](https://nodejs.org) 24 or later, [pnpm](https://pnpm.io) and [Docker](https://www.docker.com).

```sh
git clone https://github.com/apturo/apturo-timing.git
cd apturo-timing
pnpm install
pnpm db:up          # Postgres in Docker
pnpm build

# A ledger at http://localhost:3100, with the console
DATABASE_URL=postgres://ledger:ledger@localhost:5433/ledger node apps/ledger/dist/main.js

# In another terminal: a pretend Timy that starts a boat every 60 seconds
node tools/simulators/dist/timy-cli.js --port 4100

# And an uploader to connect them (or run the desktop app: pnpm --filter @apturo-timing/uploader-desktop start)
LEDGER_URL=http://localhost:3100 TIMY=tcp://localhost:4100 UPLOADER_NAME="Shed Timy" node apps/uploader/dist/main.js
```

Open http://localhost:3100, type your name, make an event, and watch the times arrive.

## Feedback and help

- **Found a problem or have an idea?** [Open an issue](https://github.com/apturo/apturo-timing/issues/new/choose). You don't need to know anything about code: the forms ask simple questions.
- **Want to change something?** Fork the repository and open a pull request. See [CONTRIBUTING.md](CONTRIBUTING.md).
- **Found a security problem?** Please report it privately. See [SECURITY.md](SECURITY.md).

Issues are read every day. Where an issue is clear and worthwhile, a fix may be prepared with the help of AI and offered as a pull request, which a person always reviews before it's merged. See [How issues become changes](docs/triage.md).

## Licence

[MIT](LICENSE). Copyright © Apturo.
