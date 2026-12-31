package app.apturo.uploader

import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.os.PowerManager
import android.util.Log
import androidx.camera.core.Preview
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.LifecycleOwner
import app.apturo.uploader.camera.CameraController
import app.apturo.uploader.core.Channels
import app.apturo.uploader.core.DetectedCrossing
import app.apturo.uploader.core.Flags
import app.apturo.uploader.core.HeadPoint
import app.apturo.uploader.core.HeadSpeed
import app.apturo.uploader.core.ImpulseInput
import app.apturo.uploader.core.LineSetup
import app.apturo.uploader.core.PostStatus
import app.apturo.uploader.core.SimButton
import app.apturo.uploader.core.TapGuard
import app.apturo.uploader.core.TimingMode
import app.apturo.uploader.core.Uploader
import app.apturo.uploader.core.UploaderSettings
import app.apturo.uploader.core.UploaderStatus
import app.apturo.uploader.core.hostSeconds
import app.apturo.uploader.core.isoTime
import app.apturo.uploader.core.phoneWallSeconds
import app.apturo.uploader.core.timeOfDay
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** A screen shown over the main one, like the iPhone's sheets. */
sealed interface Page {
  data object Times : Page
  data class Time(val id: String) : Page
  data object Settings : Page
  data object Simulator : Page
  data object SimButtons : Page
}

/** The app's state: settings, the camera, the uploader and the list of times. Main thread only. */
class AppModel(private val app: Application) {
  companion object {
    val software = "apturo-uploader-android ${BuildConfig.VERSION_NAME}"
  }

  private val scope = MainScope()
  val files = LocalFiles(app)

  var settings by mutableStateOf(AppSettings.load(app))
    private set

  /** How this phone times, chosen on the opening screen each time the app starts (null = not yet). */
  var mode by mutableStateOf<TimingMode?>(null)
    private set
  var status by mutableStateOf(UploaderStatus())
    private set
  var crossings by mutableStateOf(files.pruned(files.loadCrossings()))
    private set
  /** Ids the ledger has stored. */
  private val delivered = mutableSetOf<String>()
  /** Recording: the line is fixed and crossings (and Tap) record times. Otherwise lining up. */
  var recording by mutableStateOf(false)
    private set
  var cameraRate by mutableStateOf(0)
    private set
  /** The camera couldn't start. Tap still works. */
  var cameraFailed by mutableStateOf(false)
    private set
  var supportedRates by mutableStateOf(listOf(30, 60))
    private set
  var stats by mutableStateOf(CameraController.Stats())
    private set
  var heads by mutableStateOf<List<HeadPoint>>(emptyList())
    private set
  /** The line flashes for a moment when a time is recorded. */
  var flashing by mutableStateOf(false)
    private set
  /** Degrees the phone leans left or right (0 = level), when known. */
  var tilt by mutableStateOf<Double?>(null)
  /** The phone is hot: the camera drops to 30 frames a second. */
  var hot by mutableStateOf(false)
    private set
  var dimmed by mutableStateOf(false)
  /** Screens shown over the main one, last on top. */
  val pages = mutableStateListOf<Page>()

  val camera = CameraController(app)
  private var uploader: Uploader? = null
  private val beeper = Beeper(app)
  private val tapGuard = TapGuard()
  private val prefs = AppSettings.prefs(app)
  private var deviceNumber = prefs.getInt("deviceNumber", 0)
  private var cameraWanted = false

  init {
    camera.setup = settings.setup
    camera.onCrossing = { c, frames -> recordCrossing(c, frames) }
    camera.onHeads = { h -> if (settings.showDetections) heads = h }
    camera.onStats = { s ->
      stats = s
      // Remembered for the opening screen. Not while recording: a phone that got hot may be fine next time.
      if (s.speed != null && !recording) update { it.copy(cameraTooSlow = s.speed == HeadSpeed.Verdict.tooSlow) }
    }
    if (Build.VERSION.SDK_INT >= 29) {
      val pm = app.getSystemService(Context.POWER_SERVICE) as PowerManager
      pm.addThermalStatusListener(app.mainExecutor) { s -> thermalChanged(s >= PowerManager.THERMAL_STATUS_SEVERE) }
    }
    if (settings.connected) connect()
  }

  fun update(change: (AppSettings) -> AppSettings) {
    val next = change(settings)
    if (next == settings) return
    settings = next
    next.save(app)
    camera.setup = next.setup
  }

  fun updateSetup(change: (LineSetup) -> LineSetup) = update { it.copy(setup = change(it.setup)) }

  fun open(p: Page) {
    pages.add(p)
  }

  fun back(): Boolean {
    if (pages.isEmpty()) return false
    pages.removeAt(pages.lastIndex)
    return true
  }

  // Mode

  /** Camera + Tap or Tap only, from the opening screen. null goes back to it. */
  fun choose(m: TimingMode?) {
    if (m != TimingMode.camera) changeRecording(false)
    mode = m
    pages.clear()
    if (m != null) update { it.copy(lastMode = m) }
  }

  // Ledger

  /** Start (or restart) the uploader for the ledger in the settings. */
  fun connect() {
    uploader?.stop()
    val tapping = (mode ?: settings.lastMode) == TimingMode.tap
    val s = UploaderSettings(
      ledgerUrl = settings.ledgerUrl,
      name = settings.name,
      device = (if (tapping) "Android phone (" else "Android camera (") + deviceModel() + ")",
      software = software,
    )
    try {
      val up = Uploader(
        s, files.queue(settings.ledgerUrl), KeystoreKeyStore(app, settings.ledgerUrl),
        onStatus = { st -> scope.launch { status = st } },
        onDelivered = { r -> scope.launch { markDelivered(r) } },
      )
      up.deviceConnected = { mode == TimingMode.tap || camera.isRunning }
      uploader = up
      up.start()
    } catch (e: Exception) {
      status = status.copy(lastError = "Can't open the queue: ${e.message}")
    }
  }

  /** Use another ledger: forget this one's key. Times not yet delivered stay in its queue. */
  fun forgetLedger() {
    KeystoreKeyStore(app, settings.ledgerUrl).clear()
    uploader?.stop()
    uploader = null
    status = UploaderStatus()
    update { it.copy(connected = false) }
  }

  private fun markDelivered(r: Map<String, PostStatus>) {
    for ((id, s) in r) if (s != PostStatus.conflict) delivered.add(id)
    if (crossings.none { it.delivered != true && it.id in delivered }) return
    crossings = crossings.map { if (it.delivered != true && it.id in delivered) it.copy(delivered = true) else it }
    files.saveCrossings(crossings)
  }

  fun isDelivered(r: CrossingRecord): Boolean = r.delivered == true || r.id in delivered

  // Camera

  /** Start the camera with its preview on `surface`. Call once the camera's allowed. */
  fun startCamera(owner: LifecycleOwner, surface: Preview.SurfaceProvider, rotation: Int) {
    cameraWanted = true
    lastSurface = Triple(owner, surface, rotation)
    scope.launch {
      try {
        cameraRate = camera.start(owner, surface, effectiveRate, rotation)
        supportedRates = camera.supportedRates()
        cameraFailed = cameraRate == 0
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        // Never close the app over it: Tap can still time the race.
        Log.w("AppModel", "couldn't start the camera", e)
        cameraRate = 0
        cameraFailed = true
      }
      if (!cameraWanted) {
        camera.stop()
        return@launch
      }
      if (recording) camera.lock()
    }
  }

  fun stopCamera() {
    cameraWanted = false
    camera.stop()
    stats = CameraController.Stats()
    undim()
  }

  /** The rate asked for, or 30 while the phone is hot. */
  private val effectiveRate: Int get() = if (hot) minOf(30, settings.frameRate) else settings.frameRate

  private var lastSurface: Triple<LifecycleOwner, Preview.SurfaceProvider, Int>? = null

  /** Start the camera again with the frame rate now wanted (frame rate changed, or the phone got hot or cooled). */
  fun applyFrameRate() {
    val (o, s, r) = lastSurface ?: return
    if (cameraWanted) startCamera(o, s, r)
  }

  private fun thermalChanged(isHot: Boolean) {
    if (isHot == hot) return
    hot = isHot
    applyFrameRate()
  }

  /** Below the minimum: this phone can't time with its camera, only by tapping. */
  val tooSlow: Boolean get() = stats.speed == HeadSpeed.Verdict.tooSlow
  /** Still measuring how fast it finds heads (a few seconds after the camera starts). */
  val checkingSpeed: Boolean get() = stats.fps > 0 && !stats.notLandscape && stats.speed == null && camera.hasHeadFinder

  /** Measure the phone's speed again, for example once it has cooled down. */
  fun checkSpeed() {
    stats = stats.copy(speed = null, betweenLooksMs = null)
    camera.checkSpeed()
  }

  /** Record, unless the camera couldn't time anyone. Stop always works, and a phone that slows down while recording carries on: Tap still counts. */
  fun changeRecording(on: Boolean) {
    if (on && (tooSlow || checkingSpeed)) return
    recording = on
    if (on) camera.lock() else {
      camera.unlock()
      undim()
    }
  }

  /** Dim the screen while timing, to save the battery. The camera keeps going. */
  fun dim() {
    dimmed = true
  }

  fun undim() {
    dimmed = false
  }

  // Times

  private fun recordCrossing(c: DetectedCrossing, frames: List<Pair<Double, Bitmap>>) {
    if (!recording) return // lining up: nothing counts yet
    val id = UUID.randomUUID().toString()
    val lineX = settings.setup.lineX
    scope.launch {
      record(id, c.time, Channels.LINE, listOf(Flags.CAMERA), c.raw, CrossingRecord.Kind.head, lineX)
      if (frames.isEmpty()) return@launch
      val saved = withContext(Dispatchers.IO) { saveFrames(frames, id) }
      crossings = crossings.map { if (it.id == id) it.copy(frames = saved) else it }
      files.saveCrossings(crossings)
    }
  }

  /** Pictures as small JPEGs, kept on the phone only. */
  private fun saveFrames(frames: List<Pair<Double, Bitmap>>, id: String): List<CrossingRecord.Frame> =
    frames.mapIndexedNotNull { i, (offsetMs, bmp) ->
      val name = "$id-${i + 1}.jpg"
      runCatching {
        File(files.frames, name).outputStream().use { bmp.compress(Bitmap.CompressFormat.JPEG, 70, it) }
        CrossingRecord.Frame(name, offsetMs)
      }.getOrNull()
    }

  /**
   * The Tap button, at the moment the finger touched it (host clock). With the camera it's for a
   * crossing the camera missed, and only counts while recording; in Tap only it always counts.
   */
  fun tap(host: Double = hostSeconds()) {
    if (!(mode == TimingMode.tap || recording) || !tapGuard.accept(host)) return
    scope.launch { record(UUID.randomUUID().toString(), host, Channels.TAP, listOf(Flags.MANUAL), "tap", CrossingRecord.Kind.tap) }
  }

  /** Send a test impulse through the queue to the ledger. It never goes on a race sheet. */
  fun sendTest() {
    val host = hostSeconds()
    scope.launch { record(UUID.randomUUID().toString(), host, Channels.TEST, listOf(Flags.TEST), "test", CrossingRecord.Kind.test) }
  }

  /**
   * The simulator: a real time on `channel`, as if the device had fired it. Works without the camera
   * or Record, and goes on race sheets like any other time (flag `simulated`).
   */
  fun simulate(channel: String) {
    if (!SimButton.isChannel(channel)) return
    val host = hostSeconds()
    scope.launch { record(UUID.randomUUID().toString(), host, channel, listOf(Flags.SIMULATED), "simulator", CrossingRecord.Kind.simulated) }
  }

  /** The newest simulated time on a channel, to show under its button. */
  fun lastSimulated(channel: String): CrossingRecord? = crossings.firstOrNull { it.kind == CrossingRecord.Kind.simulated && it.channel == channel }

  private suspend fun record(id: String, host: Double, channel: String, flags: List<String>, raw: String, kind: CrossingRecord.Kind, lineX: Double? = null) {
    val (seconds, synced) = uploader?.ledgerSeconds(host) ?: (phoneWallSeconds(host) to false)
    val time = timeOfDay(seconds)
    var number: Int? = null
    if (kind != CrossingRecord.Kind.test) {
      deviceNumber += 1
      prefs.edit().putInt("deviceNumber", deviceNumber).apply()
      number = deviceNumber
    }
    val impulse = ImpulseInput(
      id = id, channel = channel, deviceTime = time, deviceNumber = number,
      flags = flags + (if (synced) emptyList() else listOf(Flags.UNSYNCED)), raw = raw,
      deviceReceivedAt = isoTime(System.currentTimeMillis()),
    )
    try {
      withContext(Dispatchers.IO) { uploader?.enqueue(impulse) }
    } catch (e: Exception) {
      status = status.copy(lastError = "Couldn't save a time: ${e.message}")
    }
    crossings = listOf(
      CrossingRecord(
        id = id, kind = kind, deviceTime = time, recordedAt = System.currentTimeMillis(), raw = raw, synced = synced,
        channel = if (kind == CrossingRecord.Kind.simulated) channel else null, lineX = lineX, delivered = if (id in delivered) true else null,
      ),
    ) + crossings
    files.saveCrossings(crossings)
    flashing = true
    scope.launch {
      delay(400)
      flashing = false
    }
    if (settings.feedback) {
      beeper.beep()
      beeper.buzz()
    }
  }

  fun deleteAllPictures() {
    crossings = files.deleteAllFrames(crossings)
    files.saveCrossings(crossings)
  }

  fun clearList() {
    files.deleteAllFrames(emptyList())
    crossings = emptyList()
    files.saveCrossings(crossings)
  }
}
