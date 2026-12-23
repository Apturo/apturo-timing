# Apturo Uploader (desktop)

The uploader as an app for **macOS and Windows**: a set-up wizard with big buttons, a settings page, and an icon in the menu bar (macOS) or notification area (Windows). Each Timy's uploading runs in its own background process, using the same code as the [command-line uploader](../uploader/README.md). The plan is in [docs/uploader-app-plan.md](../../docs/uploader-app-plan.md).

## What it does

- **Set-up wizard.** Every step is checked before you can go on.
  1. **Connect your Timy.** Choose USB cable (it lists the serial ports, likely ones first) or network adapter (type its address). The app listens for the Timy's clock and shows how far it is from this computer's. Then "fire a channel" shows each impulse as it arrives. Impulses heard here are kept and uploaded with everything else.
  2. **Name it**, for example "Start box".
  3. **Choose your ledger.**
     - **Apturo** (`https://ledger.apturo.app`, the free hosted ledger) checks the internet connection, and tells "no internet" apart from "Apturo isn't available".
     - **Another computer on the local network**: type its address (`192.168.1.10` means port 3100). It checks the ledger's health and says what went wrong if it can't: nothing answered, something that isn't a ledger answered, the ledger's database is down, it timed out, and so on.
     - Both compare this computer's clock with the ledger's.
  4. **Connect it.** A local-mode ledger registers it straight away. Otherwise it shows the pairing code in big letters, with **Open Apturo Ledger** (or **Open the console**), which opens the console's Uploaders page with the code filled in, and **Copy code**.
  5. **Done.** Start when this computer starts; keep this computer awake while uploading.
- **Menu bar or tray icon.** A stopwatch that's green (all well), amber (impulses waiting, ledger not answering, pairing, missed impulses), red (can't reach the Timy, key refused, impulses rejected, disk nearly full, restarting) or grey (paused or not set up). The menu shows each uploader's status (click one to open its live view), **Live view and test**, **Open the console**, **Settings**, **Add a Timy**, **View log** and **Quit**.
- **Live view.** Each impulse appears as the Timy sends it (channel, Timy time, the Timy's impulse number), then shows **✓ in the ledger** with the ledger's number for it once delivered. Above it: whether the Timy is connected (with its clock ticking), when the ledger last answered, and how many impulses are waiting to send.
- **Send a test impulse.** Checks the whole route without the Timy: a test impulse (channel `TEST`, timed by this computer) goes through the same queue to the ledger, and the page says when it arrives, or why it hasn't (not paired yet, the ledger asleep or unreachable; it's kept and sent when the ledger answers). In the console it shows in the Activity view, in the ready check, and under Uploaders when you press Identify. It never goes on a race sheet, so it's safe during a race.
- **Simulator** (the Simulator button on an uploader's card in Settings). Big buttons, C0 to C3 to start with, each sending a **real** impulse on its channel, timed now, as if the Timy had fired it. Unlike a test impulse it goes on race sheets, so you can try out a race (start, splits, finish) without a Timy or anyone crossing a beam. Press a button with the mouse or its number key (1–9). **Edit buttons** changes each button's channel and adds a label (Start, Finish…), adds and removes buttons and puts them in order; they're saved per uploader. Simulated impulses carry the flag `simulated` (and `meta.simulated`), have no Timy impulse number, and are timed by this computer's clock moved onto the Timy's when a Timy is connected and its clock is known.
- **A quiet link to Apturo** (who make the app and host the free ledger): at the foot of the "All set" step and Settings, and **About Apturo** in the tray menu. It opens in the browser.
- **Log** of everything the uploaders did, with new lines appearing as they're written.
- **Notifications** when the Timy has been unreachable for 10 seconds, the ledger hasn't answered for 90 seconds, missed impulses are found, the key is refused or impulses are rejected, and again when things recover.
- **Several Timys** on one computer, each with its own queue, key and status.
- **Settings:**
  - for each Timy: Pause or Resume, Open the console, Change Timy, Change ledger, Log, Rename, Pair again, Remove, the Timy's start-up commands and clock setting
  - for the computer: start at login, keep awake, data folder, free space, Apturo's address
- **Safe by default:**
  - A background uploader that stops unexpectedly is restarted (after 1 s, backing off to 30 s).
  - Quitting asks first, and says how many impulses are still waiting.
  - Removing a Timy with waiting impulses moves its queue to `removed/` instead of deleting it.
  - Only one copy of the app runs at a time.
- **Data** lives in `~/Library/Application Support/Apturo Uploader` (macOS) or `%APPDATA%\Apturo Uploader` (Windows):
  - `settings.json`
  - `uploaders/<id>/` (each queue and key, as for the command-line uploader)
  - `logs/`

## Running it from the repo

```sh
pnpm install
pnpm build
pnpm --filter @apturo-timing/uploader-desktop start
```

pnpm doesn't run Electron's own download step. `start`, `test` and `package` fetch the Electron binary first if it's missing.

To try it without a Timy, run the simulator (`node tools/simulators/dist/timy-cli.js --port 4100`) and choose **Network adapter**, `127.0.0.1:4100`.

Settings for development and tests:

| Variable | |
| --- | --- |
| `APTURO_UPLOADER_HOME` | Use this data folder instead of the usual one (and run separately from any other copy) |
| `APTURO_UPLOADER_CHECKIN_SECONDS` | Check-in interval (default 30) |
| `APTURO_UPLOADER_NO_CONFIRM=1` | Quit without asking |

Start at login only takes effect in the installed app. A development copy would register the bare Electron binary.

## Installers

```sh
pnpm --filter @apturo-timing/uploader-desktop package            # this computer's platform
pnpm --filter @apturo-timing/uploader-desktop package -- --mac --win
```

Installers are written to `release/`:

- `Apturo-Uploader-<version>-mac.dmg`: one app for both Apple silicon and Intel Macs, which is why it's around 220 MB.
- `Apturo-Uploader-<version>-windows-setup.exe`: x64, which also runs on Arm Windows.

Packaging bundles the code with esbuild into `app/` and copies serialport's prebuilt native binaries beside it, so nothing from the workspace's `node_modules` goes in.

**The installers aren't signed yet** (phase 2):
- macOS: right-click the app and choose **Open** the first time, or remove the quarantine flag with `xattr -dr com.apple.quarantine "/Applications/Apturo Uploader.app"`.
- Windows: SmartScreen warns; choose **More info › Run anyway**.

## Tests

`pnpm test` runs:
- **Unit tests:** the ledger and Timy-address checks (against a real test ledger, plus simulated network failures) and the green, amber and red rules.
- **An end-to-end test** that drives the real app with Playwright:
  1. The wizard against the Timy simulator and a network-mode test ledger, including a wrong address and pairing.
  2. It checks the impulse fired during set-up arrives, the live view, the test impulse and the simulator (its buttons, a changed button fired by its number key, a bad channel refused).
  3. It kills the background uploader and checks it comes back with nothing lost.
  4. It quits and starts the app again, and checks uploading resumes without the wizard.

The end-to-end test needs `pnpm db:up` and a screen, so it's skipped on Linux without a display.

Not yet tried: a real Timy on USB, the Windows build on Windows, and start at login in the installed app.
