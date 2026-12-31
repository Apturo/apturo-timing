# Apturo Uploader for iPhone

An iPhone app that times a race with the phone's camera, or as a push button you tap. Stand one phone on the start line and one on the finish line, each looking along its line. Each phone records a time whenever a competitor's head crosses the line on its screen. It's for club races where nobody owns a Timy. The times are good to a few hundredths of a second.

The phone is an uploader like any other. Its times go to a ledger, onto the race sheet, and into Excel, the same as a Timy's. Pictures never leave the phone. The plan, and the reasons behind it, are in [docs/camera-uploader-plan.md](../../docs/camera-uploader-plan.md).

**Get it on the [App Store](https://apps.apple.com/app/apturo-uploader/id6850446162)**, free. It needs iOS 18 or later, so an iPhone XR or newer. It's new, so try it at a training session first, and keep a backup at a race.

## Camera + Tap or Tap only

The app opens on a screen with Apturo's mark that asks how the phone will time, every time it starts:

- **Camera + Tap**, in landscape (either way up): the camera records a time when a head crosses the line, and you tap for any it misses (below).
- **Tap only**, in portrait: no camera, just a big **Tap** button pressed the moment each competitor crosses, like a push button wired to a timer. It's good as a backup beside a camera or another device, or where there's nowhere to stand a phone. Every tap counts (there's no Record), on channel `C1` with the `manual` flag. The screen stays on, and the last few times show under the button with ✓ once the ledger has them.

Either way the time is taken when the finger **touches** the button, from the touch's own timestamp, not when it lifts. A second touch within 0.2 s of a tap (a palm and a finger) is ignored. **Settings → Change mode…** goes back to the opening screen; the opening screen marks the mode used last time.

## Timing a race with the camera

1. **Connect.** Choose Apturo (`ledger.apturo.app`) or type a ledger's address, and give the phone a name such as *Finish phone*. On a ledger in network mode, the phone shows a pairing code. Sign in to the console on a computer or another phone, open **Uploaders** and type the code in. On a ledger in local mode, the phone is registered straight away.
2. **Put the phone on the line.** Use a tripod or a post standing *on* the start or finish line, looking along it across the course, in landscape. If the phone stands behind the line, the time is out by different amounts for competitors on the near and far sides. The **Level** chip shows when the phone is straight.
3. **Line up:**
   - Drag the green line onto the finish pole or marker.
   - Drag the two dashed lines to the top and bottom of where competitors pass (the water, the track), so people on the bank don't count.
   - Tap the arrow to set the direction of travel.
   - Yellow circles show the heads the phone can see.
   - Turn the phone over if its camera sits better at the other end. Line it up again afterwards: the camera has moved. If the screen doesn't follow, turn off the iPhone's rotation lock in Control Centre.
4. **Record.** The phone focuses on the line, fixes the exposure with a fast shutter (1/1000 s) and fixes the white balance. From now on, every head crossing the line is a time. Nothing is recorded until you press Record, and **Stop** ends it so you can line up again. The screen stays the way up it was until then, so a knock can't move the line. **Dim screen** saves the battery while the camera keeps running.
5. **Tap** records a time by hand while recording, for a crossing the camera missed.
6. **The list** (the button under the gear) shows each time, with ✓ once the ledger has it, and the pictures from just before and just after the crossing. A time marked **estimated** was worked out from how the head was moving, because it was out of sight at the line. Below the times, **Lost near the line** lists anyone the camera saw coming and lost without being sure they crossed. Nothing is sent for those; if one was a competitor, key the time in on the race sheet.

**Simulator** (Settings → Simulator) has big buttons, C0 to C3 to start with, that each send a **real** time on their channel, as if the phone had recorded it: for trying out a race sheet without anyone crossing a line. It works without Record or the camera. **Edit** changes each button's channel and label, adds, removes and reorders them. Simulated times are flagged `simulated`, timed on the ledger's clock, and show in the list of times. Unlike a test impulse they go on race sheets.

In the console, set up the site configuration with one column per phone, for example:

- `Start = Start phone C0 › Start phone C1`
- `Finish = Finish phone C0 › Finish phone C1`

Tapped times then show in the backup colour. The ready check shows whether both phones are online and whether their clocks agree. Fire to identify works by walking through a line.

Keep the app open while timing: iOS only lets the camera run in an app that's on screen. Bring a power bank. If the phone gets hot, it drops to 60 frames a second by itself and says so.

## Minimum phone

**Tap only** works on any iPhone the app installs on. **Camera + Tap** needs a phone that can look for heads often enough, so the app measures it for a few seconds each time the camera starts:

| Time between looks | What the app does |
|---|---|
| 100 ms or less | Ready to time |
| 100 to 200 ms | Warns that it can miss people or only estimate their times, and to have someone tap as well |
| More than 200 ms | Says the phone is too slow, doesn't record, and offers **Tap only** |

It measures the phone and doesn't go by its model, because heat and Low Power Mode matter too (**Check again** repeats it). The opening screen says so if the last check failed. It keeps measuring while it times: a phone that slows down shows a red **Too slow: tap each one**, and carries on so taps still count. Settings shows the figure.

The limits come from running the real tracker at each speed (`HeadSpeedTests`). Up to 200 ms apart, looks either side of the line give a proper time. Past that every time is an estimate and fast competitors start being missed, and past 500 ms nobody is recorded. They haven't been checked against real phones yet: if yours is refused but times people well, please open an issue with the figure from Settings.

## What it sends

| Field | Value |
|---|---|
| `channel` | `C0` camera line, `C1` Tap, `TEST` test impulse (Settings), or any channel from the simulator |
| `deviceTime` | time of day on the ledger's clock, `HH:MM:SS.mmm`, in the phone's time zone |
| `deviceNumber` | the phone's own count of times |
| `flags` | `camera`, `manual` (Tap), `test` or `simulated`; plus `estimated` if the head was out of sight at the line, and `unsynced` if the phone hadn't synced its clock with the ledger yet |
| `raw` | how it was found, e.g. `head n=6 conf=0.82 v=0.91/s y=0.48`. An estimate adds how (`est=across 0.34s` or `est=ahead 0.12s`); a crossing seen properly adds how far out an estimate would have been (`chk=+0.013s`) |

**Clock.** The phone syncs with the ledger when it starts and every 30 seconds after. It makes a few round trips to `/v1/info` and keeps the quickest. Each time is a camera frame's timestamp turned into ledger time, so a start phone and a finish phone agree to within a few milliseconds on Wi-Fi, or 10–20 ms over 4G. Check-ins report `computerOffsetMs` (the phone's clock minus the ledger's) and `clockOffsetMs` (the correction applied to times). The console adds them up to show how well the phones agree.

**Queue.** Times are written to a journal on the phone before anything else happens. With no signal, they wait there and are sent when the signal comes back, just like the desktop uploader. The key is kept in the Keychain, one per ledger address.

## How it finds a crossing

- **Every frame (120 a second).** The motion check reads the brightness of pixels near the line, inside the zone, and compares them with a background it keeps learning (`MotionGate`). It costs well under a millisecond a frame.
- **While something moves near the line,** frames are copied (about 40 a second) and Apple's Vision looks for heads in a band around the line. It uses body pose (the centre of the nose, eyes and ears), or the top of an upper-body box when no pose is found. Every frame keeps the timestamp the camera gave it, so the times are exact however long Vision takes.
- **The crossing.** `HeadTracker` follows each head from frame to frame. `CrossingSolver` fits its path and works out when the centre of the head reached the line, between frames. A crossing only counts if the head was moving the chosen way, came from upstream, was a believable size and was inside the zone. Times within the "ignore after a time" setting (1 s) of the last one don't count.
- **Heads that drop out of sight.** A paddle, spray or a turned face can hide a head for a moment, often right at the line. `HeadTracker` expects each head to carry on as it was going, so it picks it up again up to half a second later. If it was hidden at the line for more than 0.2 s, the time is marked estimated. If it never comes back, the time is worked out from its speed, but only if it was seen at least three times moving steadily, should have reached the line within 0.4 s of being lost, and the motion check saw something go through the line then. Anyone else lost near the line goes in the phone's list with the reason, and no time. An estimate is recorded about a second after the crossing, so the beep comes late; the time doesn't.
- **How good estimates are.** For each crossing seen properly, the phone hides the last 0.15 s before the line, estimates the time from the rest, and records the difference as `chk`. In simulated crossings with bobbing, surging heads, half the estimates were within 0.02 s and 95% within 0.04 s. Real figures are still to come.
- **Only heads make times.** The motion check only wakes the head finder: something moving through the line without a head (a wave, a paddle, a bird) records nothing.

## Building

The code is in two parts:
- `CameraKit/` is a Swift package with everything that isn't the camera or the screens: crossing maths, the motion check, clock sync, the disk queue, the ledger client and the uploader loop.
- `ApturoCamera/` is the SwiftUI app: the camera (AVFoundation), heads (Vision) and the screens.

```sh
# The tests, on a Mac
cd apps/uploader-ios/CameraKit && swift test

# The app, without signing (as CI does)
cd apps/uploader-ios
xcodebuild build -project ApturoCamera.xcodeproj -scheme ApturoCamera \
  -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO
```

To run it on your iPhone:
1. Open `ApturoCamera.xcodeproj` in Xcode 16 or later.
2. Choose your team under *Signing & Capabilities*. If `app.apturo.camera` is taken, change the bundle identifier.
3. Pick your phone and press Run.

The simulator has no camera, so try it on a real phone.

The app is Swift rather than TypeScript, like the rest of the repo, because it has to run the camera at 120 frames a second, copy frames and use the Neural Engine.
