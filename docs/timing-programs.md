# Building a timing program for your sport

The ledger stores impulses and nothing else (see [How Apturo Timing fits together](overview.md)). Everything that makes timing *about a sport* belongs in a **timing program** that reads the ledger. The [slalom app](../apps/slalom) is the first. This page is for anyone who wants to write one, for any sport, and for anyone who wants to connect a new kind of timer.

## The pattern

```
ledger (impulses, never changed)
   │  follow live, from any point
   ▼
your timing program
   ├─ its own database: competitors, start lists, penalties, laps, decisions
   ├─ a log of decisions: "impulse 1234 is bib 17's finish", "void impulse 1240"
   └─ results = your sport's rules applied to (impulses + decisions)
```

A good timing program:

1. **Never asks the ledger to change anything.** Corrections are decisions in your own database: void this impulse, move that one to another competitor, use the backup beam's time. The ledger can't change or delete an impulse anyway.
2. **Can rebuild its results from scratch.** Keep decisions as a log, and work results out by replaying the log over the impulses. Then a correction is just another entry, history comes for free, and undo is easy. The [race sheet](../packages/race-sheet) works like this. It isn't the only way: the slalom app keeps ordinary tables with a version on every value, because up to nine people work on the same boat at once ([why](slalom-plan.md)). Either way, keep a history of who changed what.
3. **Remembers how far it has read.** Every impulse has a sequence number (`seq`) that only goes up. Store the last one you handled and ask for everything after it when you reconnect.
4. **Keeps full precision.** `deviceTime` is exactly what the timer reported, and `timeMicros` is the same time as whole microseconds since midnight. Don't round until your sport's rules say to, and do it in one place.
5. **Treats the timer as the truth.** If your program and the Timy's printout disagree, the program is wrong.

## Reading the ledger

The ledger has a plain HTTP API ([reference](../apps/ledger/README.md#api)). A program reads it with a **read-only key**, which an operator makes under **Connected apps** in the console (every uploader, or only chosen ones); send it as `Authorization: Bearer ldr_…`. The key can read impulses and uploaders and nothing else. The calls a timing program needs:

| Call | What it gives you |
| --- | --- |
| `GET /v1/impulses?afterSeq=&uploaderId=&limit=` | Impulses in order, with `nextAfterSeq` for paging |
| `GET /v1/impulses/stream?afterSeq=&uploaderId=` | Server-sent events: everything after `afterSeq`, then each new impulse as it's stored (`impulse.received`), with a `ping` now and then |
| `GET /v1/read/uploaders` | The uploaders your key can read, with when each last sent an impulse and the sites they're used at |
| `GET /v1/read/uploaders/:id/channels` | The channels an uploader has sent on lately |
| `GET /v1/read/sites` | Sites and their saved setups: which uploader and channels are the start, splits and finish |

Each impulse looks like this:

```json
{
  "seq": "1234",
  "id": "5d1c…",
  "uploaderId": "9a0e…",
  "channel": "C5",
  "deviceTime": "10:44:28.5121",
  "timeMicros": "38668512100",
  "decimals": 4,
  "deviceNumber": 57,
  "flags": [],
  "raw": " 0057 C5  10:44:28.5121",
  "deviceReceivedAt": "2026-12-21T21:44:28.530Z",
  "receivedAt": "2026-12-21T21:44:28.611Z",
  "identifier": null,
  "meta": null
}
```

- `channel` is the timer's input. What it *means* (start, split, finish, backup) is your program's business. The race sheet lets operators map channels to columns, with a priority order of primary beam, backup beam and push button.
- `flags` can include `manual` (a manual impulse on the timer) and `keyed` (a time typed in by a person from a stopwatch).
- `identifier` is set when the timer knows who crossed, such as a chip reader or a camera reading bibs. Timys never send one.
- `receivedAt` is when the ledger stored it. Use it to work out which day a time of day belongs to; races can cross midnight.

In TypeScript, [`packages/ledger-client`](../packages/ledger-client) does the work:

```ts
import { LedgerClient, type Impulse } from '@apturo-timing/ledger-client';

const ledger = new LedgerClient({ baseUrl: 'http://192.168.1.10:3100', token: process.env.LEDGER_TOKEN });
let lastSeq = await loadLastSeq(); // from your own database

async function follow(): Promise<never> {
  for (;;) {
    try {
      await ledger.stream((imp: Impulse) => {
        // Your sport: whose start or finish is this? Store it, with imp.seq as
        // the point to carry on from, in the same transaction.
        handle(imp);
        lastSeq = imp.seq;
      }, { afterSeq: lastSeq });
    } catch (e) {
      console.warn('Lost the ledger; reconnecting', e);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}
```

Any language with HTTP works the same way.

**Access.** An operator of the ledger makes the read-only key, so on a ledger you run yourself you can make your own. A ledger in local mode needs no key. With an address on the key, your program can also use **Sign in with Apturo**, so people sign in with the account they already have on that ledger ([how](../apps/ledger/README.md#api)). To read Apturo's hosted ledger from your own program, open an issue.

## Where your sport's ideas live

The ledger has no events, bibs or penalties, but the ledger console does have **events** and **sets of runs** for its race sheet. A timing program can:

- **keep its own events and start lists**, reading impulses from the uploaders it's told to use (the slalom app does this), or
- **work alongside the race sheet**, for example by reading results the same way [the MCP server](mcp.md) does.

Put rules that never touch a screen in their own package with thorough tests against real results, as [`packages/slalom-rules`](../packages/slalom-rules) does for canoe slalom: penalty totals, ranking, ties and who goes through from heats to finals.

## Connecting a new kind of timer

Anything that produces impulses can feed the ledger. An uploader:

1. Reads the device (a serial port, a network socket, a GPIO pin, a camera).
2. Turns each event into an impulse: a fresh UUID for `id`, a `channel` (1–16 letters, digits, `-` or `_`), `deviceTime` as `HH:MM:SS` with up to 6 decimals, plus `deviceNumber`, `flags`, `raw` and `identifier` if it has them.
3. Writes it to disk before anything else, then posts batches to `POST /v1/impulses` with its uploader key, retrying until the ledger accepts them. Re-sending is safe: the ledger stores each `id` once.
4. Gets its key by pairing (`POST /v1/pairing`, then someone types the code into the console), and checks in every 30 seconds (`POST /v1/checkin`).

The [Timy uploader](../apps/uploader) does all of this, and its code (`src/uploader.ts`, `src/disk-queue.ts`) is the best starting point. Usually only the part that talks to the device needs replacing.

## Getting started

1. Run a ledger and the Timy simulator ([CONTRIBUTING.md](../CONTRIBUTING.md#running-it)). The simulator can send a boat every few seconds, with realistic missed beams and splashes.
2. Follow the stream and print what arrives.
3. Open an issue describing the sport and what it needs, so others can help and nothing is built twice.

New sport programs live under `apps/` (for example `apps/mtb` for mountain biking), with their rules in `packages/`.
