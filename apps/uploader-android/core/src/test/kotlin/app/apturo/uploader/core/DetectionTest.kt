package app.apturo.uploader.core

import java.nio.ByteBuffer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.math.abs

/** A small repeatable random generator, so tests with noise always behave the same. */
class SeededRandom(private var state: ULong) {
  fun next(): ULong {
    state = state * 6364136223846793005uL + 1442695040888963407uL
    return state
  }

  fun double(from: Double, to: Double): Double = from + (next() shr 11).toDouble() / (1uL shl 53).toDouble() * (to - from)
  fun int(from: Int, to: Int): Int = from + ((next() shr 33) % (to - from + 1).toULong()).toInt()
}

class CrossingSolverTest {
  @Test
  fun findsTheTimeBetweenFrames() {
    // A head moving 0.8 picture widths a second from x = 0.3, filmed at 120 fps: it reaches the
    // line at 0.5 after exactly 0.25 s, which falls between frames.
    val samples = (0 until 60).map { k ->
      val t = k / 120.0 + 0.003
      Position(t, 0.3 + 0.8 * t)
    }
    val s = assertNotNull(CrossingSolver.solve(samples, 0.5, Direction.LEFT_TO_RIGHT))
    assertTrue(abs(s.time - 0.25) < 1e-9)
    assertTrue(abs(s.speed - 0.8) < 1e-9)
    assertEquals(6, s.used)
  }

  @Test
  fun rightToLeft() {
    val samples = (0 until 30).map { k ->
      val t = k / 30.0
      Position(t, 0.9 - 0.5 * t)
    }
    val s = assertNotNull(CrossingSolver.solve(samples, 0.5, Direction.RIGHT_TO_LEFT))
    assertTrue(abs(s.time - 0.8) < 1e-9)
    assertNull(CrossingSolver.solve(samples, 0.5, Direction.LEFT_TO_RIGHT))
  }

  @Test
  fun noisyPositionsStillGiveAGoodTime() {
    val rng = SeededRandom(7u)
    // Head positions wobble by up to ±0.004 of the width (about 8 px at 1080p).
    val samples = (0 until 40).map { k ->
      val t = k / 60.0
      Position(t, 0.2 + 0.6 * t + rng.double(-0.004, 0.004))
    }
    val s = assertNotNull(CrossingSolver.solve(samples, 0.5, Direction.LEFT_TO_RIGHT))
    assertTrue(abs(s.time - 0.5) < 0.01)
  }

  @Test
  fun aGapInTheFramesIsNotACrossing() {
    // Nothing seen for half a second either side of the line: too big a gap to trust.
    val samples = listOf(Position(0.0, 0.3), Position(0.1, 0.4), Position(0.7, 0.6), Position(0.8, 0.7))
    assertNull(CrossingSolver.solve(samples, 0.5, Direction.LEFT_TO_RIGHT))
  }
}

class HeadTrackerTest {
  private fun run(tracker: HeadTracker, setup: LineSetup, frames: Int, fps: Double, heads: (Double) -> List<HeadPoint>): List<DetectedCrossing> {
    val out = mutableListOf<DetectedCrossing>()
    for (k in 0 until frames) {
      val t = k / fps
      out += tracker.add(t, heads(t), setup)
    }
    out += tracker.tick(frames / fps + 5, setup)
    return out
  }

  @Test
  fun oneCrossingForOneHead() {
    val found = run(HeadTracker(), LineSetup(), 60, 30.0) { t -> listOf(HeadPoint(0.1 + 0.5 * t, 0.5, 0.04, 0.9)) }
    assertEquals(1, found.size)
    val c = found.first()
    assertTrue(abs(c.time - 0.8) < 1e-6)
    assertEquals(CrossingMethod.head, c.method)
    assertTrue(abs(c.confidence - 0.9) < 1e-9)
  }

  @Test
  fun ignoresAPersonStandingOnTheLine() {
    val rng = SeededRandom(3u)
    val found = run(HeadTracker(), LineSetup(), 90, 30.0) { listOf(HeadPoint(0.5 + rng.double(-0.003, 0.003), 0.5, 0.04, 0.8)) }
    assertTrue(found.isEmpty())
  }

  @Test
  fun ignoresTheWrongDirectionAndOutsideTheZone() {
    val back = run(HeadTracker(), LineSetup(), 60, 30.0) { t -> listOf(HeadPoint(0.9 - 0.5 * t, 0.5, 0.04, 0.9)) }
    assertTrue(back.isEmpty())
    val onTheBank = run(HeadTracker(), LineSetup(), 60, 30.0) { t -> listOf(HeadPoint(0.1 + 0.5 * t, 0.05, 0.04, 0.9)) }
    assertTrue(onTheBank.isEmpty())
  }

  @Test
  fun twoCompetitorsTogether() {
    // One in front of the other, both crossing: two crossings, in order.
    val found = run(HeadTracker(), LineSetup(), 90, 30.0) { t ->
      listOf(HeadPoint(0.1 + 0.5 * t, 0.4, 0.04, 0.9), HeadPoint(0.0 + 0.5 * t, 0.7, 0.05, 0.9))
    }
    assertEquals(2, found.size)
    assertTrue(abs(found[0].time - 0.8) < 1e-6)
    assertTrue(abs(found[1].time - 1.0) < 1e-6)
  }

  @Test
  fun anUpsideDownPictureGivesTheSameTime() {
    // Some phones give their frames upside down in landscape: the setup and heads are turned
    // together, so the crossing is the same.
    val setup = LineSetup(lineX = 0.4, zoneTop = 0.2, zoneBottom = 0.7)
    val upright = run(HeadTracker(), setup, 60, 30.0) { t -> listOf(HeadPoint(0.1 + 0.5 * t, 0.5, 0.04, 0.9)) }
    val turned = run(HeadTracker(), setup.upsideDown, 60, 30.0) { t -> listOf(HeadPoint(0.1 + 0.5 * t, 0.5, 0.04, 0.9).upsideDown) }
    assertEquals(1, upright.size)
    assertEquals(1, turned.size)
    assertTrue(abs(upright[0].time - turned[0].time) < 1e-9)
    assertEquals(Direction.RIGHT_TO_LEFT, setup.upsideDown.direction)
    assertTrue(abs(setup.upsideDown.zoneTop - 0.3) < 1e-9 && abs(setup.upsideDown.zoneBottom - 0.8) < 1e-9)
  }
}

/** Draws frames of an even grey scene with a little noise, and optionally a dark block. */
class SyntheticScene {
  val width = 320
  val height = 180
  private val rng = SeededRandom(11u)

  /** A block `blockWidth` wide whose front edge is at `front` (pixels), moving in `direction`. */
  fun frame(front: Double?, direction: Direction = Direction.LEFT_TO_RIGHT, blockWidth: Double = 40.0): ByteBuffer {
    val px = ByteArray(width * height)
    for (y in 0 until height) {
      for (x in 0 until width) {
        var v = 120 + rng.int(-6, 6)
        if (front != null && y > 60 && y < 130) {
          val fx = x + 0.5
          val inside = if (direction == Direction.LEFT_TO_RIGHT) fx <= front && fx > front - blockWidth else fx >= front && fx < front + blockWidth
          if (inside) v = 40
        }
        px[y * width + x] = v.toByte()
      }
    }
    return ByteBuffer.wrap(px)
  }
}

class MotionTest {
  private fun run(setup: LineSetup, frames: Int, fps: Double, direction: Direction = Direction.LEFT_TO_RIGHT, front: (Double) -> Double?): List<DetectedCrossing> {
    val scene = SyntheticScene()
    val gate = MotionGate()
    val detector = CrossingDetector(setup)
    val out = mutableListOf<DetectedCrossing>()
    for (k in 0 until frames) {
      val t = k / fps
      val m = gate.process(t, scene.frame(front(t), direction), scene.width, scene.height, scene.width, setup)
      out += detector.feedMotion(m)
    }
    return out
  }

  @Test
  fun aBlockBreakingTheLineLikeABeam() {
    val setup = LineSetup(mode = DetectionMode.MOTION)
    // From 1 s in, the block's front edge moves 300 px a second from x = 0; the line is at x = 160,
    // so it gets there at about 1.53 s.
    val found = run(setup, 300, 120.0) { t -> if (t < 1) null else (t - 1) * 300 }
    assertEquals(1, found.size)
    val c = found.first()
    assertEquals(CrossingMethod.motion, c.method)
    // The line is a few pixels wide: within a frame (8 ms) of the front edge reaching it.
    assertTrue(abs(c.time - (1 + 160.0 / 300)) < 0.01)
    assertTrue(c.y > 0.33 && c.y < 0.73)
  }

  @Test
  fun theWrongWayIsIgnored() {
    val setup = LineSetup(mode = DetectionMode.MOTION)
    val found = run(setup, 300, 120.0, Direction.RIGHT_TO_LEFT) { t -> if (t < 1) null else 320 - (t - 1) * 300 }
    assertTrue(found.isEmpty())
  }

  @Test
  fun wakesForHeadsWhenSomethingComes() {
    val scene = SyntheticScene()
    val setup = LineSetup()
    val gate = MotionGate()
    val detector = CrossingDetector(setup)
    var wokeAt: Double? = null
    for (k in 0 until 240) {
      val t = k / 120.0
      val m = gate.process(t, scene.frame(if (t < 1) null else (t - 1) * 300), scene.width, scene.height, scene.width, setup)
      detector.feedMotion(m)
      if (wokeAt == null && detector.isAwake(t)) wokeAt = t
    }
    // The band starts 0.18 of the width before the line: well before the block reaches it.
    val w = assertNotNull(wokeAt)
    assertTrue(w > 1 && w < 1 + 160.0 / 300 - 0.1)
  }

  @Test
  fun headOrMotionPrefersTheHead() {
    val d = CrossingDetector(LineSetup(mode = DetectionMode.HEAD_OR_MOTION))
    // Motion first (the bow), the head's crossing found a little later.
    val out = mutableListOf<DetectedCrossing>()
    out += d.feedMotion(MotionSample(0.0, 0.0, 0.0, 0.0, 0.0))
    out += d.feedMotion(MotionSample(0.5, 0.5, 0.0, 0.5, 0.0))
    out += d.feedMotion(MotionSample(1.0, 0.5, 0.5, 0.5, 0.0))
    for (k in 0 until 20) {
      val t = 1.0 + k / 30.0
      out += d.feedHeads(t, listOf(HeadPoint(0.4 + 0.5 * (t - 1), 0.5, 0.04, 0.9)))
    }
    out += d.feedMotion(MotionSample(3.0, 0.0, 0.0, 0.0, 0.0))
    assertEquals(1, out.size)
    assertEquals(CrossingMethod.head, out.first().method)
    assertTrue(abs(out.first().time - 1.2) < 1e-6)
  }

  @Test
  fun headOrMotionFallsBackToMotion() {
    val d = CrossingDetector(LineSetup(mode = DetectionMode.HEAD_OR_MOTION))
    val out = mutableListOf<DetectedCrossing>()
    out += d.feedMotion(MotionSample(0.0, 0.0, 0.0, 0.0, 0.0))
    out += d.feedMotion(MotionSample(0.5, 0.5, 0.0, 0.5, 0.0))
    out += d.feedMotion(MotionSample(1.0, 0.5, 0.5, 0.5, 0.0))
    assertTrue(out.isEmpty())
    out += d.feedMotion(MotionSample(2.5, 0.0, 0.0, 0.0, 0.0))
    assertEquals(1, out.size)
    assertEquals(CrossingMethod.motion, out.first().method)
  }

  @Test
  fun refractoryStopsDoubleCounts() {
    val d = CrossingDetector(LineSetup(mode = DetectionMode.HEAD))
    val out = mutableListOf<DetectedCrossing>()
    // Two heads 0.3 s apart (a paddler and their reflection, say): one crossing.
    for (k in 0 until 60) {
      val t = k / 30.0
      out += d.feedHeads(t, listOf(HeadPoint(0.1 + 0.5 * t, 0.4, 0.04, 0.9), HeadPoint(0.1 + 0.5 * (t - 0.3), 0.8, 0.04, 0.9)))
    }
    assertEquals(1, out.size)
  }

  @Test
  fun rawLineReadsTheSameEverywhere() {
    val c = DetectedCrossing(1.0, CrossingMethod.head, 6, 0.8213, 0.912, 0.48)
    assertEquals("head n=6 conf=0.82 v=0.91/s y=0.48", c.raw)
  }
}
