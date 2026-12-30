package app.apturo.uploader.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class HeadSpeedTest {
  /**
   * How many of 40 crossings the real tracker records when it looks every `every` seconds. The
   * looks fall at a different moment each time. As on the phone, it only looks 0.3 of the picture
   * either side of the line.
   */
  private fun recorded(every: Double, speed: Double, size: Double): Int = (0 until 40).count { n ->
    val tracker = HeadTracker()
    val setup = LineSetup()
    val out = mutableListOf<DetectedCrossing>()
    var t = every * n / 40
    while (speed * t < 1) {
      val x = speed * t
      out += tracker.add(t, if (x in 0.2..0.8) listOf(HeadPoint(x, 0.5, size, 0.9)) else emptyList(), setup)
      t += every
    }
    out += tracker.tick(t + 5, setup)
    out.size == 1
  }

  @Test
  fun aGoodPhoneRecordsEveryone() {
    for ((speed, size) in listOf(0.3 to 0.02, 0.5 to 0.02, 0.8 to 0.03, 1.2 to 0.04)) {
      assertEquals(40, recorded(HeadSpeed.GOOD, speed, size), "speed $speed, size $size")
    }
  }

  @Test
  fun aBorderlinePhoneMissesFastOnes() {
    assertEquals(40, recorded(HeadSpeed.MINIMUM, 0.5, 0.04))
    assertEquals(0, recorded(HeadSpeed.MINIMUM, 0.8, 0.03))
  }

  @Test
  fun aSlowPhoneRecordsNobody() {
    // What the minimum is for: past 0.2 s between looks no crossing counts, however slow or close.
    for (speed in listOf(0.3, 0.5, 0.8)) for (size in listOf(0.02, 0.04, 0.06)) assertEquals(0, recorded(0.21, speed, size))
    assertEquals(HeadSpeed.Verdict.tooSlow, HeadSpeed.verdict(0.21))
  }

  private fun measured(busy: Double, fps: Double): HeadSpeed = HeadSpeed().apply {
    repeat(HeadSpeed.WARM_UP) { look(3.0, fps) } // loading the model doesn't count
    repeat(HeadSpeed.ENOUGH) { look(busy, fps) }
  }

  @Test
  fun verdicts() {
    assertEquals(HeadSpeed.Verdict.good, measured(0.060, 60.0).verdict)
    // The frame rate counts: the same phone at 30 frames a second waits longer for the next one.
    assertEquals(HeadSpeed.Verdict.borderline, measured(0.075, 30.0).verdict)
    assertEquals(HeadSpeed.Verdict.good, measured(0.075, 60.0).verdict)
    assertEquals(HeadSpeed.Verdict.tooSlow, measured(0.250, 30.0).verdict)
  }

  @Test
  fun checksUntilItHasEnough() {
    val s = HeadSpeed()
    s.frame(0.0)
    repeat(HeadSpeed.WARM_UP + HeadSpeed.ENOUGH - 1) { s.look(0.05, 30.0) }
    assertTrue(s.checking)
    assertNull(s.verdict)
    s.look(0.05, 30.0)
    assertEquals(HeadSpeed.Verdict.good, s.verdict)
    s.reset()
    assertTrue(s.checking)
    assertNull(s.betweenLooks)
  }

  @Test
  fun aPhoneThatHardlyLooksIsTooSlow() {
    val s = HeadSpeed()
    s.frame(100.0)
    s.look(4.0, 30.0)
    s.frame(104.9)
    assertNull(s.verdict)
    s.frame(105.0)
    assertEquals(HeadSpeed.Verdict.tooSlow, s.verdict)
  }

  @Test
  fun oneSlowLookDoesNotChangeTheVerdict() {
    val s = measured(0.05, 30.0)
    s.look(0.9, 30.0)
    assertEquals(HeadSpeed.Verdict.good, s.verdict)
    // A phone that slows down (heat) does, once most looks are slow.
    repeat(15) { s.look(0.3, 30.0) }
    assertEquals(HeadSpeed.Verdict.tooSlow, s.verdict)
  }
}
