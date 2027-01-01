# Apturo Uploader for Android

The Android version of [Apturo Uploader for iPhone](../uploader-ios/README.md). It times a race with the phone's camera, or as a push button you tap. Stand one phone on the start line and one on the finish line, each looking along its line. Each phone records a time whenever a competitor's head crosses the line on its screen. It's for club races where nobody owns a Timy. The times are good to a few hundredths of a second.

The phone is an uploader like any other. Its times go to a ledger, onto the race sheet, and into Excel, the same as a Timy's. Pictures never leave the phone. The plan, and the reasons behind it, are in [docs/camera-uploader-plan.md](../../docs/camera-uploader-plan.md). An Android phone and an iPhone can time the same race: one at the start and one at the finish, say.

**Get it on [Google Play](https://play.google.com/store/apps/details?id=app.apturo.uploader)**, free.

Status: tried in the Android emulator, on a modern phone, where it works well, and on an older Huawei. The Huawei was too slow to record any camera times, which is why the app now checks (see [Minimum phone](#minimum-phone)). It **hasn't timed a real race yet**. It needs Android 8.0 or later.

## Camera + Tap or Tap only

The app opens on a screen with Apturo's mark that asks how the phone will time, every time it starts:

- **Camera + Tap**, in landscape (either way up): the camera records a time when a head crosses the line, and you tap for any it misses (below).
- **Tap only**, in portrait: no camera, just a big **Tap** button pressed the moment each competitor crosses, like a push button wired to a timer. It's good as a backup beside a camera or another device, or where there's nowhere to stand a phone. Every tap counts (there's no Record), on channel `C1` with the `manual` flag. The screen stays on, and the last few times show under the button with ✓ once the ledger has them.

Either way the time is taken when the finger **touches** the button, from the touch's own timestamp, not when it lifts. A second touch within 0.2 s of a tap (a palm and a finger) is ignored. **Settings → Change mode…** goes back to the opening screen, which marks the mode used last time.

## Timing a race with the camera

1. **Connect.** Choose Apturo (`ledger.apturo.app`) or type a ledger's address, and give the phone a name such as *Finish phone*. On a ledger in network mode, the phone shows a pairing code. Sign in to the console on a computer or another phone, open **Uploaders** and type the code in. On a ledger in local mode, the phone is registered straight away.
2. **Put the phone on the line.** Use a tripod or a post standing *on* the start or finish line, looking along it across the course, in landscape. If the phone stands behind the line, the time is out by different amounts for competitors on the near and far sides. The **Level** chip shows when the phone is straight.
3. **Line up:**
   - Drag the green line onto the finish pole or marker.
   - Drag the two dashed lines to the top and bottom of where competitors pass (the water, the track), so people on the bank don't count.
   - Tap the arrow to set the direction of travel.
   - Yellow circles show the heads the phone can see.
   - Turn the phone over if its camera sits better at the other end. Line it up again afterwards: the camera has moved.
4. **Record.** The phone focuses on the line and fixes the white balance. Phones that allow it get a fixed fast shutter (1/1000 s, with the sensitivity raised to match); on the others the exposure is held where it was. From now on, every head crossing the line is a time. Nothing is recorded until you press Record, and **Stop** ends it so you can line up again. The screen stays the way up it was until then, so a knock can't move the line. **Dim screen** saves the battery while the camera keeps running.
5. **Tap** records a time by hand while recording, for a crossing the camera missed.
6. **The list** (the button beside the gear) shows each time, with ✓ once the ledger has it, and the pictures from just before and just after the crossing. Pictures are deleted after a day, or straight away from Settings.

**Simulator** (Settings → Simulator) has big buttons, C0 to C3 to start with, that each send a **real** time on their channel, as if the phone had recorded it: for trying out a race sheet without anyone crossing a line. It works without Record or the camera. **Edit** changes each button's channel and label, adds, removes and reorders them. Simulated times are flagged `simulated`, timed on the ledger's clock, and show in the list of times. Unlike a test impulse they go on race sheets.

In the console, set up the site configuration with one column per phone, for example:

- `Start = Start phone C0 › Start phone C1`
- `Finish = Finish phone C0 › Finish phone C1`

Tapped times then show in the backup colour. The ready check shows whether both phones are online and whether their clocks agree. Fire to identify works by walking through a line.

Keep the app open while timing: Android, like iOS, only lets the camera run in an app that's on screen. Bring a power bank. If the phone gets hot, it drops to 30 frames a second by itself and says so.

## Minimum phone

**Tap only** works on any phone with Android 8.0 or later. **Camera + Tap** needs a phone that can look for heads often enough, so the app measures it for a few seconds each time the camera starts:

| Time between looks | What the app does |
|---|---|
| 100 ms or less | Ready to time |
| 100 to 150 ms | Warns that it can miss fast or distant competitors, and to have someone tap as well |
| More than 150 ms | Says the phone is too slow, doesn't record, and offers **Tap only** |

It measures the phone and doesn't go by its model or age, because heat and battery saver matter too (**Check again** repeats it). The opening screen says so if the last check failed. It keeps measuring while it times: a phone that slows down shows a red **Too slow: tap each one**, and carries on so taps still count. Settings shows the figure.

The limits come from how a crossing is worked out. The head has to be seen just before and just after the line, no more than 0.2 s apart, and a head that jumps too far between looks can't be followed. Slower than that and the yellow circle trails behind the person and nothing is ever recorded, however good the light or the frame rate. `HeadSpeed` has the limits, and its tests run the real tracker at each speed.

## Frame rates

Settings offers the rates the phone's camera says it can hold steadily, up to 240 a second. Most Android phones only give an app 30 or 60 frames a second to analyse, even when their own camera app films slow motion faster than that, so **60 is the usual best** (the iPhone app uses 120). At 60 a second the frames are 17 ms apart. The crossing is worked out between frames from the head's path, so a time is still good to a few hundredths.

## What it sends

| Field | Value |
|---|---|
| `channel` | `C0` camera line, `C1` Tap, `TEST` test impulse (Settings), or any channel from the simulator |
| `deviceTime` | time of day on the ledger's clock, `HH:MM:SS.mmm`, in the phone's time zone |
| `deviceNumber` | the phone's own count of times |
| `flags` | `camera`, `manual` (Tap), `test` or `simulated`; plus `unsynced` if the phone hadn't synced its clock with the ledger yet |
| `raw` | how it was found, e.g. `head n=6 conf=0.82 v=0.91/s y=0.48` |

The uploader's device note says *Android camera* (or *Android phone* in Tap only) and the phone's model.

**Clock.** The phone syncs with the ledger when it starts and every 30 seconds after. It makes a few round trips to `/v1/info` and keeps the quickest. Each time is a camera frame's timestamp (or a touch's) turned into ledger time, so a start phone and a finish phone agree to within a few milliseconds on Wi-Fi, or 10–20 ms over 4G. Check-ins report `computerOffsetMs` (the phone's clock minus the ledger's) and `clockOffsetMs` (the correction applied to times). The console adds them up to show how well the phones agree.

**Queue.** Times are written to a journal on the phone before anything else happens. With no signal, they wait there and are sent when the signal comes back, just like the desktop uploader. The key is kept encrypted with a key in the Android Keystore, one per ledger address, and the app's data is never backed up.

## How it finds a crossing

- **Every frame.** The motion check reads the brightness of pixels near the line, inside the zone, and compares them with a background it keeps learning (`MotionGate`). It costs well under a millisecond a frame.
- **While something moves near the line,** frames are copied (about 40 a second) and a pose model looks for heads in a band around the line. The model is [MoveNet MultiPose Lightning](https://www.kaggle.com/models/google/movenet) (Apache 2.0), run on the phone by [LiteRT](https://ai.google.dev/edge/litert), Google's on-device runtime (formerly TensorFlow Lite). The head's centre is the middle of the nose, eyes and ears, or a point above the shoulders when the face isn't visible. Every frame keeps the timestamp the camera gave it, so the times are exact however long the model takes.
- **The crossing.** `HeadTracker` follows each head from frame to frame. `CrossingSolver` fits its path and works out when the centre of the head reached the line, between frames. A crossing only counts if the head was moving the chosen way, came from upstream, was a believable size and was inside the zone. Times within the "ignore after a time" setting (1 s) of the last one don't count.
- **Only heads make times.** The motion check only wakes the head finder: something moving through the line without a head (a wave, a paddle, a bird) records nothing.

The crossing maths, the motion check, the clock, the queue and the uploader loop are the iPhone app's, line for line, with the same tests.

No usage logging or trackers: the app talks only to the ledger you choose. (That's why it uses LiteRT directly rather than MediaPipe, which brings Google's usage logging with it.)

## Building

The code is in two parts:
- `core/` is a plain Kotlin module with everything that isn't the camera or the screens: crossing maths, the motion check, clock sync, the disk queue, the ledger client and the uploader loop. Its tests run on any computer.
- `app/` is the Android app (Jetpack Compose): the camera (CameraX), heads (LiteRT) and the screens.

You need JDK 17 or later (Android Studio's own is fine) and the Android SDK (`ANDROID_HOME`, or `sdk.dir` in `local.properties`).

```sh
cd apps/uploader-android

# The tests
./gradlew :core:test

# The app (as CI does): app/build/outputs/apk/debug/app-debug.apk
./gradlew :app:assembleDebug
```

The first build downloads the pose model (about 9.6 MB) from Kaggle, checks its SHA-256 and keeps it in `app/src/main/assets/`, which git ignores.

For Google Play, put the upload key's details in `keystore.properties` in this folder (git ignores it: `storeFile`, `storePassword`, `keyAlias`, `keyPassword`), add one to `versionCode` in `app/build.gradle.kts`, and run `./gradlew :app:bundleRelease`. The signed bundle is `app/build/outputs/bundle/release/app-release.aab`. Without that file the bundle is built unsigned.

To run it on your phone, open `apps/uploader-android` in Android Studio, turn on USB debugging on the phone and press Run. Or `adb install app/build/outputs/apk/debug/app-debug.apk`. It installs as **Apturo Test**, beside the Google Play app if you have it, with its own pairing and times. The emulator works for everything except finding heads: its camera shows a virtual room, and its `10.0.2.2` is your computer, so a ledger running on it is `10.0.2.2:3100`.
