# Plan: keeping the ledger to three months

Status: agreed (2026-12-23), with the proposed answers to every question below. **Phase 1 built 2026-12-23** (archiving, the read-only archived sheet, operators' Archive now, MCP). **Phase 2 built 2026-12-23**: the purge, `purge_runs`, the trigger change, `purge-cli`, Housekeeping's daily run, metrics, the 14-day note, the privacy page and docs. As built, "a week of skipping" is measured in time (the first skip since the last completed run is 7 days old) rather than in counted nights, because Housekeeping retries hourly, and the in-process run happens whenever one is due and no race is on, not only at night.

## The idea

The impulse ledger is meant to be short-lived. Every beam break, test impulse and keyed-in time stays in `ledger.impulses` for good at the moment, so the table only grows. That costs space on a small shared database. It also keeps more than the privacy page needs to, because impulses can carry a bib from a camera and keyed-in times record who typed them.

The plan has two steps:

1. **Archive each event.** Save what its race sheet shows into a stored table: for every row, its start time, finish time and elapsed time. Splits aren't kept, so the table has fixed columns.
2. **Delete old impulses**, but only those that no open event still needs. A race is therefore never left half there: either it has been archived, or all of its impulses are kept.

This runs as a nightly job and skips nights when a race is running.

## Why this needs a new table

There's no stored race sheet today. A sheet is worked out every time it's opened, by replaying the event's action log (`console.event_actions`) over its impulses. Once the impulses are deleted, that replay has nothing left to place, so the result has to be saved first. The archive is the **first stored copy of a race sheet's results**. Like everything else here, it is computed by the same `replay()` code the console uses, so it matches the screen exactly.

## Step 1: archiving an event

### When

An event is archived once its **last activity is more than 90 days old**. Last activity is the latest of:

- its last action,
- its creation date, and
- its race date (an event set up months in advance isn't archived before it runs).

Finished and unfinished events are treated the same. An unfinished event is archived just as its sheet looked, with no DNF or DNS marks added.

Because the rule counts from last activity, a long-running event, such as a season of weekly club races in one event, is kept whole for as long as it's in use.

### What's kept: `console.archived_rows`

There's one row for each race-sheet row, in each set, in sheet order:

| column | what it holds |
|---|---|
| `event_id`, `set_id`, `row_id` | ids, as in the action log |
| `set_name`, `set_position`, `position` | denormalised, so no replay is needed to list them |
| `bib`, `name`, `run` | `run` is the label as shown, including the automatic "run 1", "run 2" |
| `sched` | the scheduled start time |
| `status` | DNS, DNF or blank |
| `start_time`, `finish_time` | exactly as the console shows them (the device's own decimals, no rounding) |
| `start_day`, `finish_day` | which day of the set each time falls on, for events that run past midnight |
| `start_kind`, `finish_kind` | primary, backup, button or hand, so cells keep their colours |
| `elapsed` | text, exactly as Copy gives it (e.g. `95.432`) |
| `elapsed_micros` | bigint, the exact value, for sorting |
| `note` | the elapsed warning, if any: "no start", or CHECK when the finish is before the start |

`events` gains an `archived_at` column. The snapshot and `archived_at` are written in the same transaction, so an event is either fully archived or not archived at all.

The snapshot code is a pure function in `packages/race-sheet` (`archive(state, impulses) → ArchivedRow[]`). It's tested against `replay()` and against the console's Copy all output.

### What's kept and what goes

- **Kept:** the event, its people, and its **action log**. The log is small, it's the change history ("who did what"), and it still gives the columns and setup when someone copies the event into a new one.
- **Lost:** splits, voided times, the alternative channels that Recover time offers, Activity view, and the impulses themselves.

### Archived events in the console

- The event list shows them with an **Archived** tag.
- Opening an archived event shows a **read-only sheet** built from the snapshot: Bib, Name, Run, Start, Finish and Elapsed, with the sets as tabs and the cells in their usual colours. A note at the top says: "Archived on <date>. Only start, finish and elapsed times are kept; splits and the raw times were removed after 3 months."
- **Copy** and **Copy all** work as before.
- An archived event **can't be reopened**: there's nothing left to correct against. Its setup can still be copied into a new event.
- For the last 14 days before archiving, the event page shows a quiet note: "This event will be archived on <date>."
- MCP: `get_event` and `get_results` read the snapshot for archived events, with the same output shape, minus splits.

## Step 2: deleting impulses

An impulse is deleted when **both** of these are true:

1. It was received more than `IMPULSE_KEEP_DAYS` ago (default 90).
2. **No open (not archived) event can use it.** This is the same rule the console uses to load an event's impulses (`belongs()`): seq above the event's `floorSeq`, from one of its uploaders (or any uploader in local mode with an empty list), its swapped-out uploaders' impulses up to the swap, and keyed-in times made on that event.

The second rule is what keeps races whole. While an event is open, every impulse it could use is kept, whatever its age. Impulses that never went to any event (beam tests, test impulses, times while a set was stopped, uploaders used in no event) simply go once they're 90 days old.

### How it deletes

- `ledger.impulses` stays append-only. A migration changes its trigger in the same way the audit log's was changed: a DELETE is allowed only when the transaction has set `ledger.impulse_purge = 'on'` **and** the row is more than 30 days old. UPDATE and TRUNCATE are still refused. `IMPULSE_KEEP_DAYS` can't be set below 30.
- Deletes run oldest first, in batches of about 5,000 rows by `seq` (the primary key), one short transaction each, with a pause between batches. The micro RDS instance never has to handle one large delete.
- Nothing references `ledger.impulses` by foreign key. Pins and voids in old action logs keep their seqs as plain text, and only an archived event's log still holds them, which nothing replays any more.
- Postgres reuses the freed space (autovacuum). The table doesn't shrink on disk, but it stops growing.

## Running it

### "Not while a race is running"

The job skips the night if any event has a **live set used in the last 2 hours**, the same rule the deploy workflow's "Wait until no race is running" uses. Skipping is for load only. The open-event rule already makes deletion safe during a race, so if the job has been skipped **7 nights in a row**, it runs anyway with smaller batches. This means a busy shared ledger can't put purging off for ever.

### Where it runs

There's one `Purge` service with a `run({ dryRun })` method. It takes a Postgres advisory lock, so two runs never overlap. It can be started in three ways:

- **Hosted (Apturo):** an ECS scheduled task in `ledger-stack.ts`, using the same image with `node dist/purge-cli.js`, at **15:00 UTC**. That's an hour after the nightly pg_dump, so the backup has the data first. It talks to the database directly, so it **works while the ledger is asleep and doesn't wake it**. A failed run raises the existing alarm topic.
- **Self-hosted or local:** the hourly `Housekeeping` runs it once the last successful run is more than 24 hours old. A laptop at the course that's only switched on for race days still catches up.
- **By hand:** `pnpm --filter ledger purge --dry-run` lists what would be archived and deleted. An operator can run it against production before the first real run.

Each run is recorded in a small `ledger.purge_runs` table (started and finished times, events archived, impulses deleted, and "skipped: race running" if it skipped). The once-a-day check and the 7-night rule read this table. `/metrics` gains `ledger_purge_events_archived_total` and `ledger_purge_impulses_deleted_total`.

## Privacy and docs

- **Privacy page:** "Raw times from timing devices: 3 months (`IMPULSE_KEEP_DAYS`), then removed. Each event's start, finish and elapsed times, start list and change history are kept so results can be checked later." Nightly backups keep deleted data for up to their own retention: 90 days on production.
- `docs/overview.md` and `docs/deploy.md`: the setting, the job, and how to turn it off.

## Phases

1. **Archive.** The `archived_rows` table and `events.archived_at`; `archive()` in race-sheet with tests; the read-only archived sheet, Copy and Copy all, the event list tag, the 14-day note, and the MCP tools. Includes an operator-only **Archive now** (CLI or admin endpoint) so it can be tried on staging without waiting 3 months.
2. **Purge.** The trigger migration, the `Purge` service (archive stale events, then delete unclaimed old impulses), `purge-cli`, `purge_runs`, the Housekeeping hook, metrics, the privacy page and docs.
3. **Hosted schedule.** The ECS scheduled task and alarm in `infra/`, deployed to staging and then production. Production went live on 2026-12-21, so nothing there is old enough to purge until about **late March 2027**. Dry runs will show empty results until then.

## Decisions (2026-12-23)

1. **The action log is kept** after archiving.
2. **Unfinished events are archived** too, after 90 days with no activity.
3. **90 days everywhere:** hosted, self-hosted and local ledgers all default to `IMPULSE_KEEP_DAYS=90`.
4. **No email warning:** the 14-day note on the event page is enough.
