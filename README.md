# Apturo Timing

**Free, open-source timing for canoe slalom and any other timed sport.**

Apturo Timing records the times from your timers, keeps them safe and exact, and gets them to the people running the race, whether they're in the timing shed, on a laptop at the course, or in another city. Your timers can be ALGE Timys, or just the phones in your pockets.

For canoe slalom it runs the whole race: online entries, start lists, penalties from judges' phones, results, and a live board for spectators. For any other sport, it pairs starts with finishes and hands you elapsed times for Excel.

**New here?** [How it works](https://slalom.apturo.app/timing.html) and [Get started](https://slalom.apturo.app/setup.html) are the short version, with pictures.

Use it free at **[slalom.apturo.app](https://slalom.apturo.app)** (canoe slalom) and **[ledger.apturo.app](https://ledger.apturo.app)** (any sport), or run it yourself. It's inspired by Canoe123, a canoe slalom timing program that is now retired, and is released under the [MIT licence](LICENSE).

> **Status: new.** Everything marked *Working* below is built, tested and in use on Apturo's hosting, but it hasn't been proven with real ALGE Timys yet, only simulated ones. Keep your usual timing running as a backup, and [tell us how it goes](https://github.com/apturo/apturo-timing/issues/new/choose).

## What it does

**Canoe slalom: the slalom app**

- **Before the race:** a step-by-step New race, a public event page with a QR code, online entries with classes suggested by age, and a start list made from the entries or pasted from Excel.
- **Timing:** a run sheet where start, split and finish times land on the right boat by themselves. False times, missed beams and overtaking are each quick to fix, and there's Undo.
- **Judging:** judges scan a QR code and tap 0, 2 or 50 for each gate on their own phones, with nothing to install. The shed sees which gates still need a mark. Crowd judging, where the majority decides, is optional.
- **Results:** ranks by class for the best of two runs, combined runs, or heats, semi-finals and finals, and who goes through to the next round. Spectators follow a live board with splits against the fastest. Lock a run, then the race, when its results are settled.

**Any sport: the ledger console**

- A **race sheet** pairs starts with finishes for up to 1,000 competitors who start one at a time, and copies elapsed times into the spreadsheet you already trust.

**Both**

- **Several people at once**, on different computers, without getting in each other's way.
- **AI assistants:** ask Claude to make a start list from your spreadsheet, or to read out the results. An assistant never enters or changes a time or a penalty.
- **On the internet or at the course:** use Apturo's hosting, your club's server, or one laptop with no internet at all.

## How it works

```
  Timers                       The ledger                 Programs that use the times

  ALGE Timy ─► Apturo      ─►  ┌──────────────────┐  ─►  Slalom app: entries, run sheet,
               Uploader        │  every impulse,  │       judges' phones, results, live board
  iPhone or Android phone  ─►  │  exact, never    │  ─►  Ledger console: race sheet ─► Excel
  (camera or tap)              │  changed         │
                               └──────────────────┘  ─►  Your own sport's program
```

- **Uploaders** send every *impulse* (a beam broken, a button pressed, a head crossing a phone's line) to the ledger. If the network drops, they keep everything and catch up later, so nothing is lost and nothing is doubled.
- **The ledger** stores each impulse exactly as the timer reported it and never changes or rounds it. It keeps them for three months, or longer if an event still needs them. It knows nothing about any sport, so any sport can use it.
- **Timing programs** read the ledger and add what their sport needs. The slalom app is the first. Corrections and results live there, never in the ledger.

Read [How Apturo Timing fits together](docs/overview.md) for the full picture.

## Where to start

| You want to… | Start here |
| --- | --- |
| Run a canoe slalom race | [slalom.apturo.app](https://slalom.apturo.app), or [the slalom app](apps/slalom/README.md) on your own computer |
| Time another sport, with results in Excel | [Timing a race with the race sheet and Excel](docs/excel.md) |
| Time a race with phones | Apturo Uploader for [iPhone](apps/uploader-ios/README.md) ([App Store](https://apps.apple.com/app/apturo-uploader/id6850446162)) or [Android](apps/uploader-android/README.md) ([Google Play](https://play.google.com/store/apps/details?id=app.apturo.uploader)) |
| Connect an ALGE Timy | [Apturo Uploader](apps/uploader-desktop/README.md) for Mac and Windows, or the [command-line uploader](apps/uploader/README.md) for a Raspberry Pi |
| Use Claude or another AI assistant | [For slalom races](docs/slalom-assistants.md), or [for the race sheet](docs/mcp.md) |
| Run your own ledger | [The ledger](apps/ledger/README.md), and [putting it on the internet](docs/deploy.md) |
| Build timing for another sport | [Building a timing program for your sport](docs/timing-programs.md) |
| Help | [Contributing](CONTRIBUTING.md) |

All the documentation is listed in [docs](docs/README.md).

## What's working

| Part | State |
| --- | --- |
| [Slalom app](apps/slalom) and its [web pages](apps/slalom-web) | Working, hosted at [slalom.apturo.app](https://slalom.apturo.app) |
| [Ledger](apps/ledger) and [ledger console](apps/ledger-console) | Working, hosted at [ledger.apturo.app](https://ledger.apturo.app) |
| [Apturo Uploader for iPhone](apps/uploader-ios) | Working, on the [App Store](https://apps.apple.com/app/apturo-uploader/id6850446162) (iOS 18 or later) |
| [Apturo Uploader for Android](apps/uploader-android) | Working, on [Google Play](https://play.google.com/store/apps/details?id=app.apturo.uploader) (Android 8 or later). Camera timing needs a [fast enough phone](apps/uploader-android/README.md#minimum-phone) |
| [Apturo Uploader for Mac and Windows](apps/uploader-desktop) | Working on a Mac, not yet tried on Windows. No download yet: [build the installer](apps/uploader-desktop/README.md#installers), which isn't signed |
| [Command-line uploader](apps/uploader) for Raspberry Pi and servers | Working |
| [Timy simulator](tools/simulators), for working without hardware | Working |
| Testing with real ALGE Timys | Next |
| [Start clock and GAZ display boards](apps/site-agent) | Planned |
| Printed checklists, enquiries and protests, team events | Planned |

Apturo's hosted apps sleep when nobody is using them, and take up to a minute to wake. Uploaders keep every time meanwhile.

## Try it on your computer

You need [Node.js](https://nodejs.org) 24 or later, [pnpm](https://pnpm.io) and [Docker](https://www.docker.com). No timer is needed: a simulator stands in for one.

```sh
git clone https://github.com/apturo/apturo-timing.git
cd apturo-timing
pnpm install
pnpm db:up          # Postgres in Docker
pnpm build

# The ledger and its console, at http://localhost:3100
DATABASE_URL=postgres://ledger:ledger@localhost:5433/ledger node apps/ledger/dist/main.js
```

Then, each in its own terminal:

```sh
# A pretend Timy that starts a boat every 60 seconds
node tools/simulators/dist/timy-cli.js --port 4100

# An uploader that connects it to the ledger
LEDGER_URL=http://localhost:3100 TIMY=tcp://localhost:4100 UPLOADER_NAME="Shed Timy" node apps/uploader/dist/main.js
```

Open http://localhost:3100, type your name, make an event, and watch the times arrive.

For the slalom app, make its database once, then start it beside the ledger and open http://localhost:3200:

```sh
docker compose -f deploy/docker-compose.yml exec postgres createdb -U ledger slalom
DATABASE_URL=postgres://ledger:ledger@localhost:5433/slalom LEDGER_URL=http://localhost:3100 node apps/slalom/dist/main.js
```

## What's in this repository

| Folder | What's in it |
| --- | --- |
| [`apps/`](apps) | The programs: ledger, ledger console, slalom app, and the uploaders |
| [`packages/`](packages) | Code they share: the race sheet's logic, slalom rules, the Timy protocol, sign-in, exact times |
| [`tools/`](tools) | The Timy simulator |
| [`docs/`](docs/README.md) | Guides, design and plans |
| [`infra/`](infra/README.md) | Apturo's own hosting on AWS. You don't need it to run your own |

It's TypeScript throughout (NestJS, PostgreSQL and Drizzle), except the phone apps, which are Swift and Kotlin. The [overview](docs/overview.md#where-things-are-in-the-code) lists every folder.

## Feedback and help

- **Found a problem or have an idea?** [Open an issue](https://github.com/apturo/apturo-timing/issues/new/choose). You don't need to know anything about code: the forms ask simple questions.
- **Want to change something?** Fork the repository and open a pull request. See [CONTRIBUTING.md](CONTRIBUTING.md).
- **Found a security problem?** Please report it privately. See [SECURITY.md](SECURITY.md).

Issues are read every day. Where an issue is clear and worthwhile, a fix may be prepared with the help of AI and offered as a pull request, which a person always reviews before it's merged. See [How issues become changes](docs/triage.md).

## Licence

[MIT](LICENSE). Copyright © Apturo.
