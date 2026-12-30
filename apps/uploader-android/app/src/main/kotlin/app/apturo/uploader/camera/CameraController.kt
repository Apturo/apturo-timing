package app.apturo.uploader.camera

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.TotalCaptureResult
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Range
import android.util.Log
import android.util.Size
import android.view.Surface
import androidx.annotation.OptIn
import androidx.camera.camera2.interop.Camera2CameraControl
import androidx.camera.camera2.interop.Camera2CameraInfo
import androidx.camera.camera2.interop.Camera2Interop
import androidx.camera.camera2.interop.CaptureRequestOptions
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.SurfaceOrientedMeteringPointFactory
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.lifecycle.LifecycleOwner
import app.apturo.uploader.core.CrossingDetector
import app.apturo.uploader.core.DetectedCrossing
import app.apturo.uploader.core.HeadPoint
import app.apturo.uploader.core.HeadSpeed
import app.apturo.uploader.core.LineSetup
import app.apturo.uploader.core.MotionGate
import app.apturo.uploader.core.frameHostSeconds
import app.apturo.uploader.core.hostSeconds
import java.util.concurrent.Executors

/**
 * Runs the camera and the detection.
 *
 * Every frame goes through the motion check on the analysis thread. While something is moving near
 * the line, frames are copied (at most about 40 a second) and handed to the head finder on its own
 * thread, one at a time; its heads come back to the analysis thread for the detector. Each frame
 * keeps the timestamp the camera gave it, so however long the head finder takes, the times are exact.
 *
 * The camera screen is landscape only. Most phones' cameras give landscape frames the right way up;
 * some give them upside down, and then the motion check works on the frame as it is (with the line
 * turned to match) while copies are turned the right way up. Everything else, and everything that
 * leaves this class, is in the picture's own coordinates: 0…1 across and down, as on the screen.
 */
class CameraController(private val context: Context) {
  data class Stats(
    val fps: Double = 0.0,
    /** The picture's width and height in pixels. */
    val width: Int = 0,
    val height: Int = 0,
    /** Whether the phone finds heads often enough to time with. Null while that's being measured. */
    val speed: HeadSpeed.Verdict? = null,
    /** The usual time between looks for heads, once measured. */
    val betweenLooksMs: Double? = null,
    val awake: Boolean = false,
    /** The frames aren't landscape (the screen hasn't turned yet, or a tablet kept it upright). */
    val notLandscape: Boolean = false,
  )

  /** Called on the main thread. Pictures: the copied frames nearest before and after, with ms from the crossing. */
  var onCrossing: ((DetectedCrossing, List<Pair<Double, Bitmap>>) -> Unit)? = null
  var onHeads: ((List<HeadPoint>) -> Unit)? = null
  var onStats: ((Stats) -> Unit)? = null

  /** Where to look. Safe from any thread. */
  @Volatile
  var setup = LineSetup()

  private val main = Handler(Looper.getMainLooper())
  private val analysisThread = Executors.newSingleThreadExecutor { Thread(it, "camera.analysis").apply { priority = Thread.MAX_PRIORITY } }
  private val visionThread = Executors.newSingleThreadExecutor { Thread(it, "camera.heads") }

  // Main thread only.
  private var provider: ProcessCameraProvider? = null
  private var camera: Camera? = null
  private var analysis: ImageAnalysis? = null
  private var preview: Preview? = null
  @Volatile private var rate = 0
  private var locked = false

  // Analysis thread only.
  private val gate = MotionGate()
  private val detector = CrossingDetector().apply {
    // Heads are usually found within a few frames of the line; don't wait longer than the copies
    // of recent frames last.
    headWait = 0.5
  }
  private val copier = FrameCopier()
  private val speed = HeadSpeed()
  private val recent = ArrayDeque<Pair<Double, Bitmap>>()
  private var lastCopyAt = Double.NEGATIVE_INFINITY
  private val frameTimes = ArrayDeque<Double>()
  private var lastStatsAt = 0.0
  @Volatile private var visionBusy = false
  @Volatile private var lastFrameHost = Double.NEGATIVE_INFINITY
  private var heads: HeadDetector? = null
  @Volatile private var headsTried = false

  // Last exposure the camera chose by itself, for the fast shutter.
  @Volatile private var exposureNs: Long? = null
  @Volatile private var iso: Int? = null

  /** Frames arrived in the last two seconds. */
  val isRunning: Boolean get() = hostSeconds() - lastFrameHost < 2

  /** Whether the head finder's model is in the app. */
  val hasHeadFinder: Boolean get() = heads != null || !headsTried

  /**
   * Start the back camera at `frameRate` (or the nearest it can do below) with the preview on
   * `surface`. Returns the rate it got, 0 if there's no camera.
   */
  @OptIn(ExperimentalCamera2Interop::class)
  suspend fun start(owner: LifecycleOwner, surface: Preview.SurfaceProvider, frameRate: Int, rotation: Int): Int {
    val p = provider ?: ProcessCameraProvider.awaitInstance(context).also { provider = it }
    p.unbindAll()
    val selector = CameraSelector.DEFAULT_BACK_CAMERA
    if (!p.hasCamera(selector)) return 0
    val got = supportedRates().filter { it <= frameRate }.maxOrNull() ?: supportedRates().minOrNull() ?: 30
    rate = got

    val previewSelector = ResolutionSelector.Builder()
      .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
      .build()
    val analysisSelector = ResolutionSelector.Builder()
      .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
      .setResolutionStrategy(ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
      .build()

    val previewBuilder = Preview.Builder().setResolutionSelector(previewSelector).setTargetRotation(rotation)
    Camera2Interop.Extender(previewBuilder).setCaptureRequestOption(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(got, got))
    val preview = previewBuilder.build().also { it.surfaceProvider = surface }
    this.preview = preview

    val analysisBuilder = ImageAnalysis.Builder()
      .setResolutionSelector(analysisSelector)
      .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
      .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888)
      .setTargetRotation(rotation)
    Camera2Interop.Extender(analysisBuilder)
      .setCaptureRequestOption(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(got, got))
      .setSessionCaptureCallback(object : CameraCaptureSession.CaptureCallback() {
        override fun onCaptureCompleted(session: CameraCaptureSession, request: CaptureRequest, result: TotalCaptureResult) {
          if (locked) return
          result.get(android.hardware.camera2.CaptureResult.SENSOR_EXPOSURE_TIME)?.let { exposureNs = it }
          result.get(android.hardware.camera2.CaptureResult.SENSOR_SENSITIVITY)?.let { iso = it }
        }
      })
    val a = analysisBuilder.build()
    a.setAnalyzer(analysisThread) { image -> image.use { frame(it) } }
    analysis = a

    camera = p.bindToLifecycle(owner, selector, preview, a)
    locked = false
    analysisThread.execute {
      resetDetection()
      frameTimes.clear()
      speed.reset()
    }
    return got
  }

  /** Measure again how fast this phone finds heads. */
  fun checkSpeed() {
    analysisThread.execute { speed.reset() }
  }

  fun stop() {
    // If the model couldn't be loaded, try again next time the camera starts.
    if (heads == null) headsTried = false
    provider?.unbindAll()
    camera = null
    analysis = null
    preview = null
    locked = false
  }

  /** The screen turned: frames should follow. */
  fun setRotation(rotation: Int) {
    preview?.targetRotation = rotation
    analysis?.targetRotation = rotation
  }

  /** Fixed frame rates this camera can do, of 30, 60, 120 and 240. */
  @OptIn(ExperimentalCamera2Interop::class)
  fun supportedRates(): List<Int> {
    val p = provider ?: return listOf(30)
    val info = runCatching { CameraSelector.DEFAULT_BACK_CAMERA.filter(p.availableCameraInfos).firstOrNull() }.getOrNull() ?: return listOf(30)
    val ranges = Camera2CameraInfo.from(info).getCameraCharacteristic(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES)
      ?: return listOf(30)
    val fixed = ranges.filter { it.lower == it.upper }.map { it.upper }.toSet()
    return listOf(30, 60, 120, 240).filter { it in fixed }.ifEmpty { listOf(30) }
  }

  // Locking

  /** Focus on the line, then fix exposure with a fast shutter and fix white balance, so the picture stays the same while timing. */
  fun lock() {
    val cam = camera ?: return
    locked = true
    val s = setup
    val upsideDown = analysisUpsideDown
    // Metering points are in the analysis frames' own coordinates.
    val px = if (upsideDown) 1 - s.lineX else s.lineX
    val mid = (s.zoneTop + s.zoneBottom) / 2
    val py = if (upsideDown) 1 - mid else mid
    val a = analysis
    val factory = if (a != null) SurfaceOrientedMeteringPointFactory(1f, 1f, a) else SurfaceOrientedMeteringPointFactory(1f, 1f)
    val point = factory.createPoint(px.toFloat(), py.toFloat())
    val action = FocusMeteringAction.Builder(point, FocusMeteringAction.FLAG_AF or FocusMeteringAction.FLAG_AE or FocusMeteringAction.FLAG_AWB)
      .disableAutoCancel()
      .build()
    runCatching { cam.cameraControl.startFocusAndMetering(action) }
    // Give focus and exposure a moment to settle on the line, then hold them.
    main.postDelayed({ if (locked && camera === cam) holdSettings(cam) }, 800)
  }

  @OptIn(ExperimentalCamera2Interop::class)
  private fun holdSettings(cam: Camera) {
    val info = Camera2CameraInfo.from(cam.cameraInfo)
    val caps = info.getCameraCharacteristic(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES) ?: intArrayOf()
    val manual = CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR in caps
    val now = exposureNs
    val nowIso = iso
    val opts = CaptureRequestOptions.Builder().setCaptureRequestOption(CaptureRequest.CONTROL_AWB_LOCK, true)
    if (manual && now != null && nowIso != null) {
      // 1/1000 s (or as short as the camera allows), with ISO raised to keep the same brightness.
      val exposureRange = info.getCameraCharacteristic(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE)
      val isoRange = info.getCameraCharacteristic(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE)
      var target = maxOf(1_000_000L, exposureRange?.lower ?: 0L)
      target = minOf(target, now)
      var newIso = (nowIso * (now.toDouble() / target)).toInt()
      if (isoRange != null) newIso = newIso.coerceIn(isoRange.lower, isoRange.upper)
      opts.setCaptureRequestOption(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_OFF)
        .setCaptureRequestOption(CaptureRequest.SENSOR_EXPOSURE_TIME, target)
        .setCaptureRequestOption(CaptureRequest.SENSOR_SENSITIVITY, newIso)
        .setCaptureRequestOption(CaptureRequest.SENSOR_FRAME_DURATION, 1_000_000_000L / maxOf(1, rate))
    } else {
      opts.setCaptureRequestOption(CaptureRequest.CONTROL_AE_LOCK, true)
    }
    runCatching { Camera2CameraControl.from(cam.cameraControl).setCaptureRequestOptions(opts.build()) }
    analysisThread.execute { resetDetection() }
  }

  /** Back to automatic focus and exposure, for lining up. */
  @OptIn(ExperimentalCamera2Interop::class)
  fun unlock() {
    locked = false
    val cam = camera ?: return
    runCatching { Camera2CameraControl.from(cam.cameraControl).clearCaptureRequestOptions() }
    runCatching { cam.cameraControl.cancelFocusAndMetering() }
  }

  // Frames

  @Volatile private var analysisUpsideDown = false

  private fun resetDetection() {
    gate.reset()
    detector.reset()
  }

  @SuppressLint("UnsafeOptInUsageError")
  private fun frame(image: ImageProxy) {
    val t = frameHostSeconds(image.imageInfo.timestamp, SystemClock.elapsedRealtimeNanos(), System.nanoTime())
    lastFrameHost = t
    val rotation = image.imageInfo.rotationDegrees
    if (rotation == 90 || rotation == 270) {
      stats(t, image, awake = false, notLandscape = true)
      return
    }
    val upsideDown = rotation == 180
    analysisUpsideDown = upsideDown
    val setup = this.setup
    if (detector.setup != setup) detector.setup = setup

    // The motion check reads the frame as it is.
    val y = image.planes[0]
    val m = gate.process(t, y.buffer, image.width, image.height, y.rowStride, if (upsideDown) setup.upsideDown else setup)
    deliver(detector.feedMotion(if (upsideDown) m.copy(lineY = m.lineY?.let { 1 - it }) else m))

    // While the phone's speed is being checked, look all the time, whether or not anything moves.
    val looks = setup.mode.usesHeads && hasHeadFinder
    if (looks) speed.frame(t)
    val awake = detector.isAwake(t) || (looks && speed.checking)
    if (awake && t - lastCopyAt >= 1.0 / 40) {
      val began = hostSeconds()
      val copy = copier.copy(image, upsideDown)
      if (copy != null) {
        lastCopyAt = t
        recent.addLast(t to copy)
        // About 0.7 s of copies: enough for the frames either side of a crossing reported up to
        // half a second late, without holding much memory.
        while (recent.isNotEmpty() && t - recent.first().first > 0.7) recent.removeFirst()
        if (setup.mode.usesHeads && !visionBusy) look(copy, t, setup, began)
      }
    }
    stats(t, image, awake, notLandscape = false)
  }

  private fun look(frame: Bitmap, time: Double, setup: LineSetup, began: Double) {
    visionBusy = true
    // The copy is from a ring that's only reused much later than this takes, but take our own to be safe.
    val mine = frame.copy(Bitmap.Config.ARGB_8888, false)
    visionThread.execute {
      if (!headsTried) {
        headsTried = true
        heads = HeadDetector.create(context)
      }
      val found = runCatching { heads?.detect(mine, setup) }.onFailure { Log.w("CameraController", "couldn't look for heads", it) }.getOrNull() ?: emptyList()
      val busy = hostSeconds() - began
      analysisThread.execute {
        visionBusy = false
        speed.look(busy, measuredFps())
        deliver(detector.feedHeads(time, found))
      }
      main.post { onHeads?.invoke(found) }
    }
  }

  private fun deliver(crossings: List<DetectedCrossing>) {
    for (c in crossings) {
      // The copied frames nearest before and after the crossing, copied again: the ring moves on.
      val before = recent.lastOrNull { it.first <= c.time }
      val after = recent.firstOrNull { it.first > c.time }
      val frames = listOfNotNull(before, after).map { (it.first - c.time) * 1000 to it.second.copy(Bitmap.Config.ARGB_8888, false) }
      main.post { onCrossing?.invoke(c, frames) }
    }
  }

  /** Frames a second lately, or the rate asked for until there are enough to tell. */
  private fun measuredFps(): Double {
    val span = if (frameTimes.size >= 5) frameTimes.last() - frameTimes.first() else 0.0
    return if (span > 0.2) (frameTimes.size - 1) / span else maxOf(1, rate).toDouble()
  }

  private fun stats(t: Double, image: ImageProxy, awake: Boolean, notLandscape: Boolean) {
    frameTimes.addLast(t)
    while (frameTimes.isNotEmpty() && t - frameTimes.first() > 1) frameTimes.removeFirst()
    if (t - lastStatsAt <= 0.5) return
    lastStatsAt = t
    if (!awake) main.post { onHeads?.invoke(emptyList()) }
    val s = Stats(
      frameTimes.size.toDouble(), image.width, image.height,
      // Without a head finder there's nothing to measure: the screen says so instead.
      speed = if (hasHeadFinder) speed.verdict else null, betweenLooksMs = speed.betweenLooks?.let { it * 1000 },
      awake = awake, notLandscape = notLandscape,
    )
    main.post { onStats?.invoke(s) }
  }
}
