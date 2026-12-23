package app.apturo.uploader.core

import kotlinx.serialization.Serializable
import java.util.UUID
import kotlin.math.abs

/** How the phone times, chosen on the opening screen each time the app starts. */
@Serializable
enum class TimingMode {
  /** The camera records a time when a head crosses the line; Tap covers any it misses. */
  camera,

  /** No camera: a big button, tapped as each competitor crosses (like a push button). */
  tap,
}

/**
 * The moment a finger touched the Tap button, on the host clock.
 *
 * Android stamps each touch when the screen saw it, so the touch's own time is used rather than
 * when the app got round to handling it. If the stamp is missing or far from now (it never should
 * be), now is used instead.
 */
fun pressTime(touchTimestamp: Double?, now: Double = hostSeconds()): Double {
  if (touchTimestamp == null || touchTimestamp <= 0 || abs(now - touchTimestamp) >= 1) return now
  return touchTimestamp
}

/**
 * Ignores a second touch straight after one: a palm and a finger, or a bounce, would otherwise
 * make two times for one competitor. No two competitors cross this close.
 */
class TapGuard {
  companion object {
    /** Seconds after a tap during which another is ignored. */
    const val GAP = 0.2
  }

  private var last: Double? = null

  /** True if a tap at `host` (host-clock seconds) counts. */
  fun accept(host: Double): Boolean {
    val l = last
    if (l != null && host - l >= 0 && host - l < GAP) return false
    last = host
    return true
  }
}

/**
 * One button on the simulator screen: pressing it sends a real impulse on `channel`, timed now, as
 * if the device had fired it (flag `simulated`). It goes on race sheets like any other time.
 */
@Serializable
data class SimButton(
  /** What the ledger calls the channel, e.g. C0. */
  val channel: String,
  /** What the button says, e.g. Start; blank shows the channel. */
  val label: String = "",
  val id: String = UUID.randomUUID().toString(),
) {
  companion object {
    /** C0 to C3, until someone changes them. */
    val defaults: List<SimButton> get() = listOf("C0", "C1", "C2", "C3").map { SimButton(it) }

    private val channelChars = Regex("^[A-Za-z0-9_-]{1,16}$")

    /** A channel the ledger takes: 1 to 16 letters, digits, - or _, and not TEST (test impulses). */
    fun isChannel(c: String): Boolean = c != Channels.TEST && channelChars.matches(c)

    /** The next channel not used yet by these buttons: C0, C1… */
    fun nextChannel(after: List<SimButton>): String {
      val used = after.map { it.channel }.toSet()
      var n = 0
      while ("C$n" in used) n++
      return "C$n"
    }
  }
}
