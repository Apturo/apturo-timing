package app.apturo.uploader.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Which way competitors cross the line, as seen on the screen. */
@Serializable
enum class Direction {
  @SerialName("leftToRight") LEFT_TO_RIGHT,
  @SerialName("rightToLeft") RIGHT_TO_LEFT;

  /** How far past the line `x` is, in the direction of travel (negative = not there yet). */
  fun past(x: Double, line: Double): Double = if (this == LEFT_TO_RIGHT) x - line else line - x

  val reversed: Direction get() = if (this == LEFT_TO_RIGHT) RIGHT_TO_LEFT else LEFT_TO_RIGHT
}

/** How crossings are found. */
@Serializable
enum class DetectionMode {
  /** The centre of a head reaching the line. */
  @SerialName("head") HEAD,
  /** A head, or when none is found, the front of anything that moves through the line. */
  @SerialName("headOrMotion") HEAD_OR_MOTION,
  /** The front of anything moving through the line, like a beam being broken. */
  @SerialName("motion") MOTION;

  val usesHeads: Boolean get() = this != MOTION
  val usesMotion: Boolean get() = this != HEAD
}

/** Where to look, in the camera picture's own coordinates: 0…1 across and down. */
@Serializable
data class LineSetup(
  /** The line, across the picture (0 = left edge). */
  val lineX: Double = 0.5,
  val direction: Direction = Direction.LEFT_TO_RIGHT,
  /** The band competitors pass through: top and bottom, 0 = top edge. */
  val zoneTop: Double = 0.15,
  val zoneBottom: Double = 0.85,
  val mode: DetectionMode = DetectionMode.HEAD,
  /** Seconds after a crossing before another can count. */
  val refractory: Double = 1.0,
) {
  fun inZone(y: Double): Boolean = y in zoneTop..zoneBottom

  /**
   * The same setup in a picture turned upside down. Some phones' cameras give their frames that
   * way up in landscape; the phone works on the frames as they come and turns its answers back.
   */
  val upsideDown: LineSetup
    get() = copy(lineX = 1 - lineX, direction = direction.reversed, zoneTop = 1 - zoneBottom, zoneBottom = 1 - zoneTop)
}

/** How a crossing was found. */
@Serializable
enum class CrossingMethod { head, motion }

/** A crossing the camera saw. */
data class DetectedCrossing(
  /** On the host clock (the camera frames' clock), seconds. */
  val time: Double,
  val method: CrossingMethod,
  /** Detection samples used to work out the time. */
  val samples: Int,
  /** 0…1. */
  val confidence: Double,
  /** Picture widths per second, in the direction of travel. */
  val speed: Double,
  /** Where on the line it crossed, 0 = top. */
  val y: Double,
) {
  /** For the impulse's raw line, e.g. `head n=6 conf=0.82 v=0.91/s y=0.48`. */
  val raw: String
    get() = String.format(java.util.Locale.ROOT, "%s n=%d conf=%.2f v=%.2f/s y=%.2f", method.name, samples, confidence, speed, y)
}
