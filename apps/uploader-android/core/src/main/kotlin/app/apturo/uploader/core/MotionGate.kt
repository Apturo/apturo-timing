package app.apturo.uploader.core

import java.nio.ByteBuffer
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** How much changed near the line in one frame: fractions (0…1) of pixels that differ from the background. */
data class MotionSample(
  val time: Double,
  /** The wide band around the line: wakes the head detector. */
  val band: Double,
  /** The line itself: a few pixels wide, like a beam. */
  val line: Double,
  /** Just before and just after the line, in the direction of travel. */
  val upstream: Double,
  val downstream: Double,
  /** Where on the line things changed, 0 = top (null if nothing did). */
  val lineY: Double? = null,
)

/**
 * The cheap check run on every frame. It only reads the brightness (luma) of pixels near the line,
 * inside the zone, and compares them with a background it keeps learning, so it costs well under a
 * millisecond a frame.
 */
class MotionGate {
  /** Half the width of the band that wakes the head detector, as a fraction of the picture's width. */
  var bandHalfWidth = 0.18
  /** Half the width of the line, as a fraction of the picture's width. */
  var lineHalfWidth = 0.004
  /** How much brighter or darker than the background a pixel must be to count as changed (0…255). */
  var pixelThreshold = 24f

  private class Region(
    /** Byte offsets into the plane. */
    val points: IntArray = IntArray(0),
    /** 0…1 down the picture, per point. */
    val ys: DoubleArray = DoubleArray(0),
  ) {
    val background = FloatArray(points.size)
  }

  private var key = ""
  private var band = Region()
  private var line = Region()
  private var up = Region()
  private var down = Region()

  /** Forget the background (after the line or zone moves, or the camera is relocked). */
  fun reset() {
    key = ""
  }

  /** One frame's luma plane, as the camera gives it (8 bits a pixel, rows `rowStride` apart). */
  fun process(time: Double, luma: ByteBuffer, width: Int, height: Int, rowStride: Int, setup: LineSetup): MotionSample {
    val k = "${width}x$height/$rowStride/${setup.lineX}/${setup.zoneTop}/${setup.zoneBottom}/${setup.direction}"
    val fresh = k != key
    if (fresh) {
      key = k
      build(width, height, rowStride, setup)
    }
    val b = measure(band, luma, fresh)
    val l = measure(line, luma, fresh, wantY = true)
    val u = measure(up, luma, fresh)
    val d = measure(down, luma, fresh)
    return MotionSample(time, b.first, l.first, u.first, d.first, l.second)
  }

  private fun build(width: Int, height: Int, rowStride: Int, setup: LineSetup) {
    val top = max(0, (setup.zoneTop * height).toInt())
    val bottom = min(height - 1, (setup.zoneBottom * height).toInt())
    val lineCol = setup.lineX * width
    fun region(x0: Double, x1: Double, colStep: Int, rowStep: Int): Region {
      val a = max(0, floor(min(x0, x1)).toInt())
      val b = min(width - 1, ceil(max(x0, x1)).toInt())
      if (a > b || top > bottom) return Region()
      val pts = ArrayList<Int>()
      val ys = ArrayList<Double>()
      for (y in top..bottom step rowStep) {
        for (x in a..b step colStep) {
          pts.add(y * rowStride + x)
          ys.add(y.toDouble() / height)
        }
      }
      return Region(pts.toIntArray(), ys.toDoubleArray())
    }
    val w = width.toDouble()
    // Coarse over the wide band, fine on the line itself.
    val step = max(2, width / 320)
    band = region(lineCol - bandHalfWidth * w, lineCol + bandHalfWidth * w, step * 2, step * 2)
    line = region(lineCol - lineHalfWidth * w, lineCol + lineHalfWidth * w, 1, step)
    val sign = if (setup.direction == Direction.LEFT_TO_RIGHT) -1.0 else 1.0
    up = region(lineCol + sign * 0.02 * w, lineCol + sign * 0.05 * w, step, step)
    down = region(lineCol - sign * 0.02 * w, lineCol - sign * 0.05 * w, step, step)
  }

  private fun measure(r: Region, luma: ByteBuffer, learn: Boolean, wantY: Boolean = false): Pair<Double, Double?> {
    val n = r.points.size
    if (n == 0) return 0.0 to null
    var changed = 0
    var ySum = 0.0
    val bg = r.background
    val pts = r.points
    val limit = luma.limit()
    for (i in 0 until n) {
      val at = pts[i]
      if (at >= limit) continue
      val p = (luma.get(at).toInt() and 0xFF).toFloat()
      if (learn) {
        bg[i] = p
        continue
      }
      val diff = abs(p - bg[i])
      if (diff > pixelThreshold) {
        changed++
        if (wantY) ySum += r.ys[i]
        bg[i] += (p - bg[i]) * 0.01f // something there: learn it only slowly
      } else {
        bg[i] += (p - bg[i]) * 0.08f // follow light changes and ripples
      }
    }
    return changed.toDouble() / n to (if (wantY && changed > 0) ySum / changed else null)
  }
}
