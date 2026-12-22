# Slalom app

Canoe slalom race control: events, classes, start lists, times, penalties from judges' phones, totals, ranks and results. Everything sport-specific that the ledger deliberately doesn't know.

It's its own app with its own database, and a plain client of the ledger's API: it reads impulses with a read-only key and stores everything else itself. The ledger can be Apturo's online one while this app runs on a laptop at the course, or both can run in the same place. See [the plan](../../docs/slalom-plan.md) and [the screen brief](../../docs/slalom-ui-brief.md).

**Being built.** Phase 1 of the [build order](../../docs/slalom-plan.md#phase-1-build-order): step 3 (the app's skeleton and its link to the ledger) and step 4 (events, timing points, classes, sets with gates and sections, and start lists) are done, as an API with no screens yet. The placer (times from the ledger) and the run sheet come next.

### How changes work

Every value people can change is a **cell with its own version**: a run's bib, class, start time, run label, status, note and place in the start order each have one, and a competitor's name and club are their paddler's (so they change on all their runs). A change names the cell, the new value and the version you saw:

- **It matches:** saved, with a row in `cell_history` (who, old, new, when), which is never changed.
- **Someone changed it since:** 409 with the cell's current value, who set it and when ("Bob set Aroha Ngata's bib to 15 a moment ago"). Nothing more is offered: look, then change it again if you still want to.
- **The same value as now:** a success (a resend, or two people making the same fix).

Two people changing different cells, even on the same run, never wait for or conflict with each other. Changes to many runs at once (Bibs…, Start times…, Delay from here, removing a run) send the newest history number your screen had (`seen`), and are refused if anyone else changed one of those cells after it.

## Running it

```sh
pnpm db:up                    # Postgres for development (port 5433)
createdb -h localhost -p 5433 -U ledger slalom   # once (password: ledger)
pnpm --filter @apturo-timing/slalom build
DATABASE_URL=postgres://ledger:ledger@localhost:5433/slalom \
LEDGER_URL=http://localhost:3100 \
node apps/slalom/dist/main.js
```

| Variable | Default | |
| --- | --- | --- |
| `DATABASE_URL` | | Required. The slalom app's own database (schema `slalom`) |
| `LEDGER_URL` | | Required. The ledger it reads impulses from, e.g. `https://ledger.apturo.app` or `http://localhost:3100` |
| `LEDGER_KEY` | | A read-only key made under **Connected apps** in the ledger's console, or the ledger's `LEDGER_READ_TOKEN`. A ledger in local mode needs none |
| `SLALOM_MODE` | `local` | `local`: anyone on the network can use it, after typing their name. `network`: people sign in with Apturo (coming) |
| `PORT` | `3200` | |
| `HOST` | `0.0.0.0` in local mode, `127.0.0.1` in network mode | |
| `SLALOM_MIGRATE` | `true` | Apply database migrations when starting |
| `SLALOM_RELEASE` | | Which build is running, shown in `/v1/info` |
| `DATABASE_POOL_MAX` | `10` | |

## API

| | |
| --- | --- |
| `GET /health` | `{ ok: true }` when the database answers |
| `GET /v1/info` | `{ app, mode, release, serverTime, ledger: { url, reachable, canRead, mode, release, problem } }`. `problem` says in plain words what's wrong with the ledger link (can't reach it, needs a key, key revoked) |
| `GET /v1/events` | Events, newest first |
| `POST /v1/events` | `{ name, date?, timeZone?, copyFrom? }`. `copyFrom` copies another event's timing points, classes and sets (with courses), never runs |
| `GET /v1/events/:id` | Everything for the run sheet: `{ event, points, classes, sets (with gates and sections), runs (each set in start order), historySeq }` |
| `PATCH /v1/events/:id` | `{ field: name \| date \| timeZone, value, version }` |
| `POST /v1/events/:id/live` | `{ setId \| null, version }`: make a set live, or stop |
| `POST /v1/events/:id/points`, `PATCH /v1/points/:id`, `DELETE /v1/points/:id?version=` | Timing points: `{ name, role: start \| split \| finish, channels: [{ uploaderId, channel }] }`, channels in priority order |
| `POST /v1/events/:id/classes`, `PATCH /v1/classes/:id`, `DELETE /v1/classes/:id?version=` | Classes (K1W, C1M…). A class with runs in it can't be removed |
| `POST /v1/events/:id/sets` | `{ name, course?: { gates: n \| [{ number, kind }], sections: [{ first, last }] }, copyFrom?: { setId, order: start \| reverse, bibs: keep \| fresh, firstBib } }`. Sections split the course in order and cover every gate |
| `PATCH /v1/sets/:id`, `PUT /v1/sets/:id/course`, `DELETE /v1/sets/:id?version=` | A set's name and place; its course (`{ gates, sections, version }`); remove it (not while it's live) |
| `POST /v1/sets/:id/runs` | Add runs at the end: `{ text }` pasted from Excel (a header row gives Bib, Name, Club, Class, Start, Run) or `{ rows: [{ bib?, name, club?, cls?, sched?, label? }] }`, with `firstBib?` and `missing?` for rows without bibs. New classes are added; the same name and club in an event is one paddler; lines already in the set are skipped |
| `PATCH /v1/runs/:id` | `{ field: bib \| name \| club \| class \| sched \| label \| status \| note, value, version }` |
| `POST /v1/runs/:id/move` | `{ to, version }`: a new place in the start order (0 = first) |
| `DELETE /v1/runs/:id?seen=` | Remove a run |
| `POST /v1/sets/:id/bibs` | Bibs…: `{ fromRunId, first, missing?, seen }` |
| `POST /v1/sets/:id/start-times` | Start times…: `{ fromRunId, first: "10:00", interval: "1:00", seen }` |
| `POST /v1/sets/:id/delay` | Delay from here: `{ fromRunId, by: "2:00" (or "-1:00"), seen }` |

Changes need your name (the `x-actor` header, URL-encoded) in local mode. In network mode the API waits for Sign in with Apturo (a later step).

## Tests

`pnpm --filter @apturo-timing/slalom test` starts a test ledger and a slalom app, each with a throwaway database on the development Postgres (`pnpm db:up`, or `TEST_DATABASE_URL`).
