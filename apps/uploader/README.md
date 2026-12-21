# Uploader

Runs beside a Timy, on the timing-shed laptop or a Raspberry Pi in a portable box, and sends every impulse to the ledger.

- **Nothing is lost.** Each impulse is written to a journal on disk (and flushed) before anything else happens, then delivered to the ledger in order, in batches. If the ledger or network is down, impulses wait on disk and are sent when it's back, including after the uploader restarts.
- **Nothing is doubled.** Each impulse gets its own id when it arrives from the Timy. A batch that is re-sent after a crash comes back from the ledger as `duplicate`.
- **Keeps the Timy line.** The raw line is stored with each impulse for audit.
- **Reconnects** to the Timy with back-off if the cable or adapter drops.
- **Clock check.** Every official clock tick is compared with this computer's clock, and this computer's clock with the ledger's at each check-in, so the console can say whether two Timys agree.
- **Checks in** with the ledger about every 30 seconds, even when nothing fires: whether it can reach the Timy, the clock difference, how many impulses are waiting and its software version. The console shows it as online or offline from that.
- **Notices missed impulses.** The Timy numbers its impulses. If a number is skipped (or numbering starts again above 1), those impulses fired while the uploader wasn't running or connected and never reached it: it logs which ones, and reports them at check-in for 12 hours, so the console's ready check and Uploaders page can say "missed impulses #1–#12" and someone can recover them from the Timy's memory or printout. The last number is kept in `QUEUE_DIR/device-numbers.json`, so a gap across a restart is caught too. The very first impulse an uploader sees isn't checked, since the Timy may still hold numbers from an earlier day.
- **Wakes a sleeping ledger.** Hosted ledgers stop when nobody's using them. If the ledger doesn't answer while impulses are waiting (or while getting a key), the uploader asks it to start (`POST /v1/wake`), at most once a minute. It never wakes it just to check in, so an uploader left running doesn't keep a ledger awake.
- **Gets its own key.** With no `LEDGER_KEY` it asks the ledger for one. On a local-mode ledger it's registered straight away. On a network-mode ledger it prints a pairing code (e.g. `K7P-4QX`) and a link; whoever types the code into the console's Uploaders page becomes the uploader's admin. Impulses queue on disk meanwhile. The key is kept in `QUEUE_DIR/key.json` (readable only by this user) for next time.

For macOS and Windows there's also [Apturo Uploader](../uploader-desktop), an app with a set-up wizard that runs this same code. This package is the command-line version (for the Raspberry Pi and developers) and the library the app uses (`src/index.ts`).

## Running it

```sh
pnpm build
LEDGER_URL=http://192.168.1.10:3100 \
TIMY=tcp://192.168.1.50:4001 \
UPLOADER_NAME="Start box" \
node apps/uploader/dist/main.js
```

To start again with a new key (say the uploader was removed in the console), stop it and delete `key.json`.

| Setting | Default | |
| --- | --- | --- |
| `LEDGER_URL` | required | The ledger's address |
| `LEDGER_KEY` | none | This uploader's key, if you registered it by hand (console Uploaders page, "Register with a key"). Leave it out to pair or register by itself |
| `UPLOADER_NAME` | this computer's name | What to call it when it registers itself (can be renamed in the console) |
| `UPLOADER_DEVICE` | none | What's behind it, e.g. `ALGE Timy3` |
| `TIMY` | required | `tcp://host:port` for a serial-to-Ethernet adapter (or the simulator), or `serial:///dev/tty.usbserial?baud=9600` for USB or RS232 (`serial:///COM3?baud=9600` on Windows) |
| `QUEUE_DIR` | `./uploader-data` | Journal, cursor and `rejected.jsonl` |
| `TIMY_INIT` | none | Commands to send after connecting, comma separated (e.g. `EMU1`). The Timy commands are unverified, so none are sent by default |
| `TIMY_SYNC_CLOCK` | `false` | Set the Timy's clock from this computer on connect. Never turn this on mid-race |
| `BATCH_MAX` | `200` | Impulses per request |
| `STATUS_EVERY_SECONDS` | `30` | How often to log a status line; `0` for never |
| `CHECKIN_EVERY_SECONDS` | `30` | How often to check in with the ledger; `0` for never |
| `PAIRING_POLL_SECONDS` | `3` | How often to ask whether the pairing code has been typed in |

Anything the ledger can never accept (invalid data, or an id it already holds for a different impulse) is written to `rejected.jsonl` for a person to look at, so one bad line can't block the queue.

## Trying it without a Timy

```sh
pnpm db:up
DATABASE_URL=postgres://ledger:ledger@localhost:5433/ledger node apps/ledger/dist/main.js
node tools/simulators/dist/timy-cli.js --port 4100        # a boat every 60 s; type 0-7 to fire a channel
LEDGER_URL=http://localhost:3100 TIMY=tcp://localhost:4100 UPLOADER_NAME="Shed Timy" node apps/uploader/dist/main.js
```

## Tests

`pnpm test` runs the disk-queue tests and end-to-end tests that drive the Timy simulator through the uploader into a real ledger, with the network dropping, the uploader restarting, the Timy connection dropping and impulses fired while the uploader was stopped, plus checking in, registering itself (local mode) and pairing (network mode). Needs `pnpm db:up`.
