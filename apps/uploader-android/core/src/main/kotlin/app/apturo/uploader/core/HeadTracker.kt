package app.apturo.uploader.core

import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** A head found in one frame, in the picture's 0…1 coordinates. */
data class HeadPoint(
  val x: Double,
  val y: Double,
  /** About how wide the head is, as a fraction of the picture's width. */
  val size: Double,
  /** 0…1. */
  val confidence: Double,
) {
  /** The same head in a picture turned upside down. */
  val upsideDown: HeadPoint get() = copy(x = 1 - x, y = 1 - y)
}

/** A head at a moment on the host clock. */
data class HeadSample(val time: Double, val head: HeadPoint)

/** A position along the picture's width at a moment. */
data class Position(val time: Double, val x: Double)

/** Works out when a moving point reached the line, between frames. */
object CrossingSolver {
  data class Solution(
    val time: Double,
    /** Picture widths per second in the direction of travel. */
    val speed: Double,
    /** Samples the fit used. */
    val used: Int,
    /** The bracketing samples: the last before the line and the first after. */
    val before: Int,
    val after: Int,
  )

  /**
   * `samples` in time order. Finds the first pair either side of the line in the direction of
   * travel, fits a straight line through up to `perSide` samples on each side and returns where it
   * meets the line. Falls back to straight interpolation between the two bracketing samples if the
   * fit lands outside them.
   */
  fun solve(samples: List<Position>, line: Double, direction: Direction, perSide: Int = 3, maxGap: Double = 0.2): Solution? {
    if (samples.size < 2) return null
    val u = samples.map { direction.past(it.x, line) }
    var found: Int? = null
    for (k in 0 until samples.size - 1) {
      val gap = samples[k + 1].time - samples[k].time
      if (u[k] < 0 && u[k + 1] >= 0 && gap <= maxGap) {
        found = k
        break
      }
    }
    val i = found ?: return null
    val lo = max(0, i - perSide + 1)
    val hi = min(samples.size - 1, i + perSide)
    // Only use samples on the right side of the line for their half, so a head that wavers back
    // doesn't bend the fit.
    val idx = mutableListOf<Int>()
    for (k in lo..i) if (u[k] < 0) idx.add(k)
    for (k in (i + 1)..hi) if (u[k] >= 0) idx.add(k)
    val t0 = samples[i].time
    val ts = idx.map { samples[it].time - t0 }
    val us = idx.map { u[it] }
    val n = idx.size.toDouble()
    val mt = ts.sum() / n
    val mu = us.sum() / n
    var sxy = 0.0
    var sxx = 0.0
    for (k in idx.indices) {
      sxy += (ts[k] - mt) * (us[k] - mu)
      sxx += (ts[k] - mt) * (ts[k] - mt)
    }
    val ta = samples[i].time
    val tb = samples[i + 1].time
    val lerp = ta + (tb - ta) * (-u[i]) / (u[i + 1] - u[i])
    val lerpSpeed = (u[i + 1] - u[i]) / max(tb - ta, 1e-6)
    val fallback = Solution(lerp, lerpSpeed, 2, i, i + 1)
    if (sxx <= 0) return fallback
    val slope = sxy / sxx
    if (slope <= 0) return fallback
    val t = t0 + mt - mu / slope
    if (t < ta || t > tb) return fallback
    return Solution(t, slope, idx.size, i, i + 1)
  }
}

/** Follows heads from frame to frame and reports each one that crosses the line. */
class HeadTracker {
  data class Settings(
    /** Heads smaller or larger than this (fraction of the picture's width) are ignored. */
    val minSize: Double = 0.008,
    val maxSize: Double = 0.35,
    /** Slower than this (picture widths a second) isn't a competitor: someone standing on the line. */
    val minSpeed: Double = 0.03,
    /**
     * A head must be seen at least this far before the line (fraction of the width), so someone
     * standing on it and swaying isn't a crossing.
     */
    val minApproach: Double = 0.015,
    /** A track with nothing new for this long is finished. */
    val staleAfter: Double = 0.35,
  )

  internal class Track(s: HeadSample) {
    val samples = mutableListOf(s)
    var reported = false
    val last: HeadSample get() = samples.last()
  }

  var settings = Settings()
  internal val tracks = mutableListOf<Track>()

  /** Heads found in one frame. Returns crossings now certain. */
  fun add(time: Double, heads: List<HeadPoint>, setup: LineSetup): List<DetectedCrossing> {
    val free = heads.filter { it.size >= settings.minSize && it.size <= settings.maxSize }.toMutableList()
    // Each live track takes its nearest head, closest pairs first.
    data class Pair(val track: Int, val head: Int, val d: Double)
    val pairs = mutableListOf<Pair>()
    for ((ti, tr) in tracks.withIndex()) {
      if (time - tr.last.time > settings.staleAfter || time <= tr.last.time) continue
      for ((hi, h) in free.withIndex()) {
        val dx = h.x - tr.last.head.x
        val dy = h.y - tr.last.head.y
        val d = sqrt(dx * dx + dy * dy)
        if (d <= max(0.06, 3 * tr.last.head.size)) pairs.add(Pair(ti, hi, d))
      }
    }
    pairs.sortBy { it.d }
    val usedTracks = mutableSetOf<Int>()
    val usedHeads = mutableSetOf<Int>()
    for (p in pairs) {
      if (p.track in usedTracks || p.head in usedHeads) continue
      tracks[p.track].samples.add(HeadSample(time, free[p.head]))
      usedTracks.add(p.track)
      usedHeads.add(p.head)
    }
    for (hi in free.indices.reversed()) if (hi in usedHeads) free.removeAt(hi)
    for (h in free) tracks.add(Track(HeadSample(time, h)))
    return collect(time, setup)
  }

  /** Time passes with no frames looked at (nothing moving): finish stale tracks. */
  fun tick(now: Double, setup: LineSetup): List<DetectedCrossing> = collect(now, setup)

  private fun collect(now: Double, setup: LineSetup): List<DetectedCrossing> {
    val out = mutableListOf<DetectedCrossing>()
    for (tr in tracks) {
      if (tr.reported) continue
      val stale = now - tr.last.time > settings.staleAfter
      val past = tr.samples.count { setup.direction.past(it.head.x, setup.lineX) >= 0 }
      // Two samples past the line, or one and nothing more coming.
      if (!(past >= 2 || (past >= 1 && stale))) continue
      val s = CrossingSolver.solve(tr.samples.map { Position(it.time, it.head.x) }, setup.lineX, setup.direction) ?: continue
      tr.reported = true
      val earliest = tr.samples.minOf { setup.direction.past(it.head.x, setup.lineX) }
      if (earliest > -settings.minApproach) continue
      val a = tr.samples[s.before].head
      val b = tr.samples[s.after].head
      val y = (a.y + b.y) / 2
      if (s.speed < settings.minSpeed || !setup.inZone(y)) continue
      val conf = tr.samples.subList(max(0, s.before - 2), min(tr.samples.size - 1, s.after + 2) + 1).map { it.head.confidence }
      out.add(DetectedCrossing(s.time, CrossingMethod.head, s.used, conf.sum() / conf.size, s.speed, y))
    }
    tracks.removeAll { now - it.last.time > settings.staleAfter * 3 }
    return out
  }
}
