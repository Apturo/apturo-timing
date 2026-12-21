# Plan: the uploader as an installable app

Status: agreed (2026-12-21), with the answers under [Decided](#decided). **Phase 1 built 2026-12-21** in [`apps/uploader-desktop`](../apps/uploader-desktop): the wizard, settings, log, menu bar and tray, notifications, several Timys, restart on failure, and unsigned installers (a universal macOS `.dmg` and a Windows x64 installer). Not yet tried on a real Timy or on Windows. "This computer" is left out of the wizard until phase 3.

## Why

The uploader is the most critical part of the system. If it stops, or never gets set up properly, times are lost, and that matters most when it sends to the hosted Apturo ledger over the internet. Today it's a Node program started from a terminal with environment variables. That's fine for developers. The people setting up a timing shed or a start box need an app they can install, set up with a few big buttons, and trust to keep running.

## What we build

**Apturo Uploader** (working name), a desktop app for **macOS and Windows** first.

- It's installed like any other app: a `.dmg` for macOS (one build for Apple silicon and Intel) and an installer `.exe` for Windows.
- It lives in the **macOS menu bar** or the **Windows notification area** (system tray). There's no window unless you open one.
- It can **start when the computer starts** (on by default, set in the wizard and in Settings).
- A **set-up wizard** runs the first time, with big simple buttons and a check at every step.
- A **Settings** page holds everything the wizard set, plus the rarer options.
- One app can run **several uploaders**, one per device. The timing shed's two Timys on one laptop are two uploaders in one app, each with its own queue and key.

On a desktop the device is always a **Timy**. Later: a Raspberry Pi package, and phone apps (iPhone and Android) for push buttons. See [Later](#later).

### Technology: Electron

The uploader is TypeScript on Node, and Electron runs that code unchanged. It also gives us tray and menu bar icons, start at login, keeping the computer awake, installers for both systems, and updates.

Tauri makes smaller downloads, but it would still need Node bundled alongside to run the uploader. That means two languages and two processes for no real gain.

**The uploading runs apart from the window.** Each uploader runs in its own background process (Electron's utility process), and the app restarts it if it ever stops.
- Closing the window, or a fault in the window, never stops uploading.
- The disk queue already makes a restart safe.

## The wizard

Each step is one screen with a few large buttons, a short sentence of help, and **Back**. A step can't be finished until its check passes. A failed check says what's wrong in plain words and what to try, with **Try again**.

### 1. Connect your Timy

On a desktop the device is always a Timy, so there's no device choice yet. When the app supports more than one kind of device, a **Choose your device** screen with a big button and picture for each comes first.

1. **How is it connected?** There are two big buttons:
   - **USB cable.** The app lists the serial ports it finds, with friendly names ("USB serial (FTDI)") and the most likely one first. If there are none, it says so and links to the driver page.
   - **Network adapter.** You type the adapter's address and port.
2. **Check.** The app connects and waits for the Timy's clock ticks.
   - It shows "Timy found ✓" with the Timy's time next to the computer's, and how far apart they are.
   - If nothing arrives within 10 seconds, it gives the likely causes: wrong port, Timy switched off, Timy not in PC mode, wrong cable or speed.
3. **Fire a channel.** "Press a button on the Timy or break a beam." The app shows the impulse as it arrives (channel and time).
   - This step can be skipped ("I'll test the beams later").
   - The impulse is kept and uploaded like any other. It is never thrown away.
4. **Name it.** For example "Start box" or "Shed Timy". It suggests the computer's name.

### 2. Choose your ledger

There are three big buttons:

- **Apturo** (the default, marked Recommended): the hosted ledger at `https://ledger.apturo.app`.
- **This computer** (macOS and Windows only): run a ledger on this computer, for a race with no internet. Other people at the course connect to it over the local network. See [phase 3](#phase-3-this-computer).
- **Another computer on the local network**: a ledger already running at the course.
  - The app lists any ledgers it finds on the network automatically (phase 3).
  - Or you type its address, for example `192.168.1.10:3100`.

**Checks:**

- **Apturo:**
  1. Is there internet? The app tries Apturo's health check.
  2. If that fails, it tells apart "No internet connection" (the name can't be looked up, or there's no network) and "Apturo can't be reached right now".
  3. When it succeeds, it shows "Connected to Apturo ✓" and how long the round trip took.
- **Local network:**
  1. Can it reach the address? The check uses the ledger's `/health` and `/v1/info` over HTTP. HTTP is more useful than a ping, because a ping only proves a computer is there, not the ledger.
  2. When it succeeds, it shows the ledger's name and mode.
  3. When it fails, it says whether nothing answered at that address, something answered but it isn't a ledger, or the ledger answered but its database is down.
- **This computer:** see [phase 3](#phase-3-this-computer).

The clock check runs too. If this computer's clock is more than a second away from the ledger's, the app warns you and says how to turn on automatic time.

### 3. Connect it

The uploader gets its key, using the existing pairing:

- **Local-mode ledger:** it's registered straight away. ✓
- **Apturo or network-mode ledger:** the app shows the **pairing code** in very large letters, with an **Open Apturo Ledger** button and a **Copy code** button.
  - The button opens the console's Uploaders page with the code already filled in. The code isn't personal data, so it's fine in the address.
  - Whoever signs in and confirms becomes the uploader's admin.
  - The wizard ticks as soon as the ledger confirms. Impulses from step 1 queue meanwhile.

### 4. Done

A summary shows the device, the ledger and the account it's paired to, plus:

- **Start when this computer starts** (ticked)
- **Keep this computer awake while uploading** (ticked)

It finishes with a final check-in to the ledger, and the console then shows the uploader as online. **Open the console** goes to the ledger's page for this uploader.

## Running

### Menu bar and tray

The icon shows the state at a glance:

| Icon | Meaning |
| --- | --- |
| Green | Device connected, ledger reachable, nothing waiting |
| Amber | Impulses waiting to send, or the ledger hasn't answered for a while (still collecting safely) |
| Red | Can't reach the device, or impulses rejected, or the disk is nearly full |
| Grey | Paused or not set up |

Clicking it opens a small menu:

- each uploader with its status line ("Shed Timy: connected, 0 waiting, last impulse 10:42:13")
- **Open console**
- **Settings**
- **View log**
- **Quit**

### Notifications

The app tells you, with a system notification, when:
- the device has been unreachable for 10 seconds
- the ledger has been unreachable for a minute, with the number of impulses waiting
- missed impulses are found
- the pairing has been removed in the console

It also tells you when things recover.

### Quitting

Quitting while impulses are waiting asks first: "12 impulses haven't reached the ledger yet. They'll be sent when you start the app again."

### Keeping the computer awake

While uploading, the app stops the computer from sleeping and stops macOS from slowing it down in the background (App Nap). The guide warns that closing a laptop lid still sleeps it on battery.

### Settings

Everything the wizard set, and more:

- **Devices:**
  - add, remove, rename, pause
  - change port or address, with the same checks as the wizard
  - **Advanced:** start-up commands, set the Timy's clock (with a warning)
- **Ledger:**
  - change ledger (re-runs the checks and pairing)
  - see the ledger's name and mode
  - **Forget key**
- **Start when this computer starts**
- **Keep awake**
- **Updates:** see [Updates](#updates)
- **Data folder:**
  - where the queues live
  - **Show in Finder** or **Show in Explorer**
  - the rejected-impulse file, if there is one
- **Log:** the last few thousand lines, with **Copy** for support

Data lives in the normal app-data folder:
- `~/Library/Application Support/Apturo Uploader` on macOS
- `%APPDATA%\Apturo Uploader` on Windows

Uninstalling or reinstalling the app never deletes waiting impulses.

### Updates

- The app checks for updates and **never installs one by itself while an uploader is running or impulses are waiting**.
- It offers **Install update** when idle, or at the next start.
- A race is never the moment to change software.
- Each uploader already reports its version at check-in, so the console can show who's out of date.

## Phases

### Phase 1: the app, wizard and tray, for Timys

- Electron app in `apps/uploader-desktop`. The uploader's code is used as a library, so the command-line uploader stays for the Pi and developers.
- Wizard steps 1–4 for **Timy** (USB and network adapter), and **Apturo** and **local network** ledgers.
- Several uploaders per app.
- Tray and menu bar, notifications, Settings, start at login, keep awake.
- The uploader in a background process, restarted if it stops.
- The ledger needs small additions:
  - a `/v1/info` field the wizard can show (the ledger's name)
  - the console accepting a pairing code from the address
- Unsigned test builds for us to try.
- Tests:
  - the wizard checks, run against the simulator and a test ledger
  - an end-to-end test that drives the app with Playwright's Electron support

### Phase 2: signed installers and updates

Signing waits until we're closer to a release. Apturo already has an Apple Developer account.

- macOS:
  - `.dmg` signed with an Apple Developer ID and notarised by Apple
  - without that, macOS blocks the app, and the way around it is too fiddly for the people we're building this for
- Windows:
  - installer signed, so SmartScreen doesn't warn
  - Azure Trusted Signing, or a code-signing certificate
- Updates from GitHub Releases, with the rules above.
- A GitHub Actions workflow builds, signs and publishes both on each release tag.
- A download page, and a short guide with screenshots.

### Phase 3: this computer

**The ledger and Postgres inside the app.** The ledger depends on real Postgres features (LISTEN/NOTIFY and triggers), so the app bundles real Postgres binaries for each platform rather than a WebAssembly copy. That adds roughly 60–100 MB to the download.

The **This computer** option:
- starts Postgres and the ledger in local mode, in the background, with the same restart and keep-awake care
- checks `/health`

It shows the addresses other people at the course use, as text and a QR code, with **Open the console** for this computer.
- Windows and macOS will ask to allow incoming connections. The wizard explains this just before it happens.

The ledger advertises itself on the local network (mDNS, `_apturo-ledger._tcp`). Then:
- **Another computer on the local network** lists the ledgers it finds, so nobody has to type an address.
- Other uploaders, like the start box's, find this computer.

There's one ledger per computer. A second uploader on the same computer uses it automatically.

## Later

- **Raspberry Pi.** An install script or `.deb` that sets the uploader up as a service. With no screen there's no wizard window: the Pi serves the same wizard and settings as a small web page on the local network, and shows its address on the console's Uploaders page once it checks in.
- **Push buttons.** A button that records a time when pressed, for backup or simple races, most likely on a phone. Not in this plan. (A button wired into a Timy is already one of the Timy's channels.)
- **Phones.**
  - **iPhone:** a push button app. iPhones can't talk to a Timy over USB serial.
  - **Android:** a push button app too. A Timy over USB is possible through a USB-OTG adapter, but it's a later question.
  - A phone that's locked or in someone's pocket isn't a reliable uploader, so phones are for push buttons and backup, not for the main timing.
- **Running as a system service** on Windows and macOS, so uploading carries on when nobody is signed in. Start at login covers race days, so this waits until someone needs it.

## Decided

1. **Apturo's address** is `https://ledger.apturo.app` (live since 2026-12-21). It's the default, can be changed in Settings, and the **Apturo** button says "Apturo isn't available yet" while it doesn't answer.
2. **Signing** waits until later (phase 2). Apturo has an Apple Developer account. Windows signing will be chosen then.
3. **No push buttons for now.** On a desktop the uploader is always for a Timy.
4. **Name:** Apturo Uploader.
5. **This computer** is for macOS and Windows only.
