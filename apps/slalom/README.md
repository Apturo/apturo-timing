# Slalom app

Canoe slalom race control: events, classes, start lists, times, penalties from judges' phones, totals, ranks and results. Everything sport-specific that the ledger deliberately doesn't know.

It's its own app with its own database, and a plain client of the ledger's API: it reads impulses with a read-only key and stores everything else itself. The ledger can be Apturo's online one while this app runs on a laptop at the course, or both can run in the same place. See [the plan](../../docs/slalom-plan.md) and [the screen brief](../../docs/slalom-ui-brief.md).

**Being built.** Phase 1, step 3 of the [build order](../../docs/slalom-plan.md#phase-1-build-order): the app's skeleton (configuration, database, migrations, health, and the link to its ledger). Events, start lists, the placer and the run sheet come next.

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

## Tests

`pnpm --filter @apturo-timing/slalom test` starts a test ledger and a slalom app, each with a throwaway database on the development Postgres (`pnpm db:up`, or `TEST_DATABASE_URL`).
