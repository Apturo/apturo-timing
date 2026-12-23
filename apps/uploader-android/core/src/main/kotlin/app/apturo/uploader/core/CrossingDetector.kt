package app.apturo.uploader.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * The usual level of a noisy measurement (water, leaves, light), learnt while nothing is happening,
 * so a threshold can sit just above it.
 */
internal class Baseline(private val minRise: Double, private val k: Double) {
  var mean = 0.0
  var dev = 0.01
  private var seeded = false

  val threshold: Double get() = mean + max(minRise, k * dev)

  fun learn(x: Double) {
    if (!seeded) {
      mean = x
      seeded = true
      return
    }
    // Learn only from quiet frames, so a passing competitor doesn't raise the bar.
    if (x >= threshold) return
    mean += (x - mean) * 0.02
    dev += (abs(x - mean) - dev) * 0.02
  }
}

/**
 * Turns motion samples and heads into crossings, one at a time, in the order the frames were taken.
 * Not thread-safe: use it from one thread.
 */
class CrossingDetector(setup: LineSetup = LineSetup()) {
  var setup: LineSetup = setup
    set(value) {
      val changed = value != field
      field = value
      if (changed) reset()
    }
  val tracker = HeadTracker()
  /** How long after the band last moved to keep looking for heads, seconds. */
  var wakeFor = 0.7
  /** In `headOrMotion`, how long to wait for a head before using the motion time. */
  var headWait = 1.0

  private var band = Baseline(0.015, 4.0)
  private var line = Baseline(0.06, 5.0)
  private var up = Baseline(0.04, 4.0)
  private var down = Baseline(0.04, 4.0)
  private var last: MotionSample? = null
  private var lineArmed = true
  private var quietFrames = 0
  private var upRiseAt: Double? = null
  private var downRiseAt: Double? = null
  private var wakeUntil = Double.NEGATIVE_INFINITY
  private var lastEmitted = Double.NEGATIVE_INFINITY
  private var pending: DetectedCrossing? = null
  private val headTimes = mutableListOf<Double>()

  fun reset() {
    band = Baseline(0.015, 4.0)
    line = Baseline(0.06, 5.0)
    up = Baseline(0.04, 4.0)
    down = Baseline(0.04, 4.0)
    last = null
    lineArmed = true
    quietFrames = 0
    upRiseAt = null
    downRiseAt = null
    wakeUntil = Double.NEGATIVE_INFINITY
    pending = null
    headTimes.clear()
  }

  /** Whether something is moving near the line, so heads are worth looking for at `time`. */
  fun isAwake(time: Double): Boolean = time <= wakeUntil

  /** The motion check's result for one frame. */
  fun feedMotion(m: MotionSample): List<DetectedCrossing> {
    val out = mutableListOf<DetectedCrossing>()
    if (m.band > band.threshold) wakeUntil = m.time + wakeFor
    if (m.upstream > up.threshold && (upRiseAt?.let { m.time - it > 1.5 } ?: true)) upRiseAt = m.time
    if (m.downstream > down.threshold && (downRiseAt?.let { m.time - it > 1.5 } ?: true)) downRiseAt = m.time

    val thr = line.threshold
    val prev = last
    if (prev != null && lineArmed && m.line > thr && prev.line <= thr) {
      val frac = (thr - prev.line) / max(m.line - prev.line, 1e-9)
      val t = prev.time + (m.time - prev.time) * frac
      lineArmed = false
      quietFrames = 0
      if (rightWay(t) && setup.mode.usesMotion) {
        val c = DetectedCrossing(
          t, CrossingMethod.motion, 2, min(1.0, (m.line - line.mean) / max(0.3, thr)), 0.0,
          m.lineY ?: ((setup.zoneTop + setup.zoneBottom) / 2),
        )
        if (setup.mode == DetectionMode.MOTION) out += emit(c) else if (pending == null) pending = c
      }
    }
    if (!lineArmed) {
      quietFrames = if (m.line < line.mean + (thr - line.mean) / 2) quietFrames + 1 else 0
      if (quietFrames >= 3) lineArmed = true
    }
    band.learn(m.band)
    line.learn(m.line)
    up.learn(m.upstream)
    down.learn(m.downstream)
    last = m
    out += tracker.tick(m.time, setup).flatMap(::headCrossing)
    out += flush(m.time)
    return out
  }

  /** Heads found in the frame taken at `time`. */
  fun feedHeads(time: Double, heads: List<HeadPoint>): List<DetectedCrossing> {
    if (!setup.mode.usesHeads) return emptyList()
    return tracker.add(time, heads, setup).flatMap(::headCrossing) + flush(time)
  }

  /** Something moved through the line in the direction of travel: the area just before it changed first. */
  private fun rightWay(t: Double): Boolean {
    val u = upRiseAt ?: return false
    if (t - u > 1.5 || u > t + 0.05) return false
    val d = downRiseAt
    if (d != null && t - d <= 1.5 && d < u - 0.02) return false
    return true
  }

  private fun headCrossing(c: DetectedCrossing): List<DetectedCrossing> {
    headTimes.add(c.time)
    headTimes.removeAll { c.time - it > 10 }
    pending?.let { if (abs(it.time - c.time) <= 0.6) pending = null }
    return emit(c)
  }

  private fun flush(now: Double): List<DetectedCrossing> {
    val p = pending ?: return emptyList()
    if (now - p.time <= headWait) return emptyList()
    pending = null
    // A head crossing near it already counted.
    if (headTimes.any { abs(it - p.time) <= 0.6 }) return emptyList()
    return emit(p)
  }

  private fun emit(c: DetectedCrossing): List<DetectedCrossing> {
    if (c.time - lastEmitted < setup.refractory) return emptyList()
    lastEmitted = c.time
    return listOf(c)
  }
}
