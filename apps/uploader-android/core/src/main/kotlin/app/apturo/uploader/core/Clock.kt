package app.apturo.uploader.core

import java.time.Instant
import java.time.ZoneId
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.min

/**
 * The phone's steady internal clock, which camera frames and touches are turned onto. It has no
 * time of day and doesn't jump when the phone's clock is set. The app points it at
 * `SystemClock.elapsedRealtimeNanos`; on a computer (tests) it's `System.nanoTime`.
 */
object HostClock {
  @Volatile
  var nanos: () -> Long = System::nanoTime
}

/** The host clock in seconds. */
fun hostSeconds(): Double = HostClock.nanos() / 1e9

/** The phone's wall clock (seconds since 1970) at a moment on the host clock. */
fun phoneWallSeconds(atHost: Double): Double {
  val now = Instant.now()
  return now.epochSecond + now.nano / 1e9 - (hostSeconds() - atHost)
}

/**
 * Android stamps camera frames on one of two clocks, depending on the phone: the one that counts
 * deep sleep (elapsed realtime, the host clock) or the one that doesn't (uptime). A frame is always
 * a moment ago, so whichever clock's "now" it's nearer is the one it was stamped on. Returns the
 * frame's moment on the host clock, in seconds. (Before the phone has ever slept the two clocks
 * agree, and so does the answer.)
 */
fun frameHostSeconds(frameNanos: Long, realtimeNowNanos: Long, uptimeNowNanos: Long): Double {
  val onRealtime = abs(realtimeNowNanos - frameNanos) <= abs(uptimeNowNanos - frameNanos)
  val host = if (onRealtime) frameNanos else frameNanos + (realtimeNowNanos - uptimeNowNanos)
  return host / 1e9
}

/** One round trip to the ledger: host clock when sent and when the answer came back, and the ledger's clock. */
data class ClockSample(
  val sentHost: Double,
  val receivedHost: Double,
  /** The ledger's clock, seconds since 1970. */
  val ledgerSeconds: Double,
  /** The phone's wall clock at the middle of the round trip, seconds since 1970. */
  val phoneWallSeconds: Double,
) {
  val roundTrip: Double get() = receivedHost - sentHost
  /** Ledger seconds minus host seconds, assuming the ledger answered halfway through the round trip. */
  val offset: Double get() = ledgerSeconds - (sentHost + receivedHost) / 2
}

/**
 * Keeps "ledger time = host clock + offset" up to date from round trips to the ledger. The
 * quickest recent round trip is the most trustworthy, because the ledger's answer can only have
 * been off by half of it.
 */
class ClockSync {
  /** Samples older than this are dropped, so the phone clock's slow drift is followed. */
  var window = 300.0
  private val list = mutableListOf<ClockSample>()
  val samples: List<ClockSample> get() = list.toList()

  fun add(s: ClockSample) {
    if (s.roundTrip < 0) return
    list.add(s)
    val newest = list.maxOf { it.receivedHost }
    list.removeAll { newest - it.receivedHost > window }
  }

  /** The best sample: the quickest round trip in the window. */
  val best: ClockSample? get() = list.minByOrNull { it.roundTrip }
  val isSynced: Boolean get() = best != null
  /** How far off a time could be: half the best round trip, in seconds. */
  val uncertainty: Double? get() = best?.let { it.roundTrip / 2 }

  /**
   * A host-clock moment on the ledger's clock (seconds since 1970). Before the first sync it uses
   * the phone's own wall clock, and says so.
   */
  fun ledgerSeconds(atHost: Double): Pair<Double, Boolean> {
    val b = best ?: return phoneWallSeconds(atHost) to false
    return (atHost + b.offset) to true
  }

  /** The phone's wall clock minus the ledger's, in ms (`computerOffsetMs` in a check-in). */
  val phoneMinusLedgerMs: Double?
    // Both are for the middle of the round trip.
    get() = best?.let { (it.phoneWallSeconds - it.ledgerSeconds) * 1000 }
}

/** Formats a moment as a time of day (`HH:MM:SS.mmm`) in a time zone. Milliseconds are cut, never rounded up. */
fun timeOfDay(seconds: Double, zone: ZoneId = ZoneId.systemDefault()): String {
  val whole = floor(seconds)
  val ms = min(999, floor((seconds - whole) * 1000).toInt())
  val t = Instant.ofEpochSecond(whole.toLong()).atZone(zone).toLocalTime()
  return "%02d:%02d:%02d.%03d".format(t.hour, t.minute, t.second, ms)
}
