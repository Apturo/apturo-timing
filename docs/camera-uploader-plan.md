# Plan: a camera uploader for iPhone

Status: agreed (2026-12-22), with the answers under [Decided](#decided). **Phase 1 built 2026-12-22** in [`apps/uploader-ios`](../apps/uploader-ios). It hasn't been tried at a real race yet. **The Android version was built 2026-12-23** in [`apps/uploader-android`](../apps/uploader-android): the same app in Kotlin, with MoveNet run by LiteRT finding the heads; tried in the emulator, not yet on a real phone.

## Why

Plenty of clubs would race after work if timing were easy, but most don't own a Timy. **Apturo Uploader for iPhone** (called Apturo Camera while it was planned) lets a few people time a race with the phones in their pockets. One phone stands at the start and one at the finish. Each one watches a line on its screen and records a time when a competitor's head crosses it.

It's an uploader like any other. Its times go to the ledger, onto the race sheet, and into Excel exactly as a Timy's do. The ledger doesn't change.

It's for **club races, not championships**. A few hundredths of a second is good enough.

## What it does

1. **Connect.** Choose the ledger (Apturo by default, or a ledger's address) and pair, using the same pairing code as the desktop uploader. In local mode the phone registers straight away.
2. **Set up the line.** Put the phone on a tripod or a post *on* the start or finish line, looking along it across the course, in landscape. A vertical line sits in the middle of the camera picture. Drag it onto the finish pole or marker. Choose the direction competitors travel (left to right by default). Drag two dashed lines to the top and bottom of where they pass (the water, the track), so people on the bank are ignored.
3. **Record.** One tap locks focus, exposure and white balance, and switches to a fast shutter so heads aren't blurred. From then on the phone times, until **Stop**. Nothing is recorded while lining up, Tap included.
4. **Time.** Every crossing becomes an impulse on channel **C0**. If the head was out of sight at the line, the time is worked out from how it was moving and marked **estimated** (iPhone, December 2026; Android to follow). A big **Tap** button records a time by hand on channel **C1**, for a crossing the camera missed. The site configuration's channel order decides how each looks on the race sheet, so `Finish = Finish phone C0 › C1` shows tapped times in the backup colour.
5. **Check.** A list shows each crossing as it's recorded, ✓ once the ledger has it, and the frames around the crossing, kept on the phone. **Send a test impulse** works as it does on the desktop.

The phone checks in every 30 seconds like any uploader, reporting online status, queue length and clock. So the console's ready check, fire to identify (walk through the line) and Swap uploader all work unchanged.

## Detecting the crossing

The main idea: **timing needs accuracy, not speed.** The phone may report a crossing half a second late, as long as the time it reports is right. So the expensive work only runs on the few frames around each crossing, taken from a buffer of recent frames.

1. **Every frame (120 per second).** Each frame gets an exact timestamp from the camera. A cheap motion check looks only at a narrow strip around the line, inside the box, and compares it with the background. It costs well under a millisecond. All it does is wake stage 2, so a wave setting it off doesn't matter.
2. **When woken.** While anything moves near the line, the phone copies frames (about 40 a second) and looks for heads in as many as it can keep up with. It uses Apple's on-device body pose and person detection (Vision), and only searches a band around the line. The wake-up band is wide, so heads are being followed before they reach the line. Every frame keeps the timestamp the camera gave it, so however long Vision takes, the times are exact. The last 0.7 s of copies are kept, for the pictures either side of each crossing.
3. **The crossing.** The phone follows the head from frame to frame and fits its path. Then it works out exactly when the **centre of the head** reached the line, between frames, so the time isn't limited to the frame steps. A crossing only counts if:
   - it's in the chosen direction
   - the head is a believable size
   - it's between the dashed lines
   - the head came from upstream (someone standing on the line and swaying doesn't count)
   - it isn't too soon after the last one
4. **If no head is found,** nothing is recorded. (The first builds fell back to "anything moving", like a beam being broken, but on the water those times only filled the list, so the app now times heads only. `CameraKit` still has the motion modes for a sport where no head is in view.)

Why the centre of the head: it's the steadiest point. The front edge of a head jumps about with spray, hair and helmet peaks. Measuring to the centre adds the same small delay at the start and at the finish, so elapsed times don't change.

What helps most:
- **Where the phone stands.** On the line, looking along it, the line on screen *is* the line in the world, however far across the course the competitor is. A phone a metre behind the line is wrong by different amounts for the near and far sides. The set-up screen says so, and a level guide keeps the phone straight.
- **A fast shutter** (1/1000 s or faster) once locked, with ISO raised to keep the brightness. This needs daylight, which after-work summer races have.
- **Frame rate.** 120 frames a second on every phone, which is a frame every 8 ms before working out the time between frames. Drop to 60 if the phone gets hot (its thermal state says so). 240 is a setting for newer phones.

If Apple's body pose turns out unreliable on seated, helmeted, side-on paddlers, the next step is a head detector of our own, trained on frames from real races in Create ML. That's [phase 2](#phases). Ultralytics YOLO is not used: it's AGPL, and this repo is MIT.

## Times and clocks

- A camera frame's timestamp is on the phone's internal clock, which runs steadily but has no time of day. When the app starts, and at every check-in, it **syncs with the ledger**. It asks `/v1/info` several times, keeps the answer with the fastest round trip, and works out "ledger time = phone clock + offset". Each time sent is a **time of day on the ledger's clock**, in the phone's time zone, to the millisecond (`HH:MM:SS.mmm`).
- So a start phone and a finish phone agree to within their syncs: a few milliseconds on Wi-Fi, 10–20 ms over 4G. That's plenty for club racing.
- Before the first sync (no signal, say), times use the phone's own clock and carry the flag `unsynced`. Phones keep their clocks within a few tens of milliseconds of the right time anyway.
- Check-ins report both numbers the console already understands: `computerOffsetMs` (phone clock minus ledger, as measured) and `clockOffsetMs` (the correction applied to times). The ready check adds them and shows whether the start and finish phones agree.

## The ledger

Nothing changes. A phone is an uploader of kind `timer`, with the device note "iPhone camera". Its impulses:

| Field | Value |
|---|---|
| `channel` | `C0` camera line, `C1` Tap button, `TEST` test impulse |
| `deviceTime` | time of day on the ledger's clock, `HH:MM:SS.mmm` |
| `deviceNumber` | the phone's own count of crossings since set-up |
| `flags` | `camera` or `manual` (Tap); `unsynced` before the first clock sync; `test` |
| `raw` | a short line describing the detection (head or motion, confidence, frames used) |
| `meta` | nothing yet |
| `identifier` | the bib number, from [phase 2](#phases) |

**Pictures stay on the phone.** The ledger only ever stores times. The phone keeps the frames from around each crossing for the day so the person holding it can check one, then deletes them. They're never uploaded.

## Technology

- **A native iPhone app in Swift.** This is the exception to TypeScript everywhere: running the camera at 120 frames a second, keeping a frame buffer and running the Neural Engine all need native code.
- SwiftUI for the screens, AVFoundation for the camera, Vision for heads, URLSession for the ledger. The motion check is plain Swift: it samples only a few thousand pixels a frame.
- `apps/uploader-ios`:
  - `CameraKit`, a Swift package holding everything that isn't the camera or screens: crossing maths, motion check, clock sync, disk queue, ledger client. It's tested with `swift test` on a Mac and in CI.
  - The app itself, built in CI for the simulator.
- **Oldest phone: iPhone XR** (2018). It has a Neural Engine and films 240 frames a second, and its last iOS is 18, so the app targets **iOS 18**.
- The key is kept in the iOS Keychain, and the queue in the app's own files (a journal and a cursor, as on the desktop). Impulses survive the app being closed or the phone restarting.
- The camera only runs while the app is open (iOS doesn't allow otherwise), so the app keeps the screen awake and dims the picture while timing. Bring a power bank.

## Phases

1. **The app** *(built 2026-12-22)*:
   - set-up (ledger, pairing)
   - the camera screen (line, direction, box, lock, level guide)
   - detection (head, with the motion fallback)
   - Tap, test impulse
   - clock sync, queue, check-in, waking a sleeping ledger
   - the crossings list with frames kept on the phone
   - falling back when hot
   - `CameraKit` tests

   Built and run from Xcode onto our own phones.
2. **Better eyes:**
   - **bib numbers** read from the crossing frames (Vision's on-device text recognition) and sent as the impulse's `identifier`, with the race sheet using it to suggest the row
   - a head detector of our own (Create ML) if Apple's pose isn't good enough on real competitors
   - a Mac tool that replays slow-motion videos through the same detection, to compare with a Timy's photocells
3. **Getting it to people:** signing, TestFlight, then the App Store, using Apturo's Apple Developer account.

## Decided

- **For club races with phones only**, not to replace a Timy at big events. A few hundredths is good enough. (2026-12-22)
- **Which part of the head:** left to us. We use the centre, the steadiest point. (2026-12-22)
- **Oldest phone:** the iPhone XR, so iOS 18. (2026-12-22)
- **Pictures stay on the phone.** Storing them isn't the ledger's job. (2026-12-22)
- **Bib numbers** go in the impulse's `identifier`, in phase 2. (2026-12-22)

## Later

- A photo-finish strip on the phone (the line's pixels over time), to pick a missed time by eye and send it.
- Two lines on one phone, for short courses where the start and finish are both in view.
- A Raspberry Pi with a camera.
