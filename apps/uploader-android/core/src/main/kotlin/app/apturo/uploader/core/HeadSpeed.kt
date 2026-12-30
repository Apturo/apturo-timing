package app.apturo.uploader.core

/**
 * The minimum a phone must manage to time with its camera: how often it can look for heads.
 *
 * It's measured on the phone, not taken from a list of models. A crossing needs a look just before
 * the line and one just after, no more than 0.2 s apart (`CrossingSolver`), and a head that moves
 * too far between looks isn't followed at all (`HeadTracker`). A phone slower than that shows a
 * circle now and then, well behind the person, and never records a time.
 *
 * The camera's frame rate counts too: a new look waits for the next frame.
 * Not thread-safe: use it from one thread.
 */
class HeadSpeed {
  enum class Verdict {
    /** Keeps up with competitors. */
    good,
    /** Follows slower or closer competitors, but can miss fast or distant ones. */
    borderline,
    /** Below the minimum: most or all crossings would be missed. */
    tooSlow,
  }

  companion object {
    /** Seconds between looks, at most, for each verdict. */
    const val GOOD = 0.100
    const val MINIMUM = 0.150
    /** The first looks load the model and are always slow. */
    const val WARM_UP = 2
    /** Looks the check needs, after warming up. */
    const val ENOUGH = 10
    /** The check gives up waiting for more looks after this long, seconds. */
    const val CHECK_FOR = 5.0
    private const val KEEP = 15

    fun verdict(secondsBetweenLooks: Double): Verdict = when {
      secondsBetweenLooks <= GOOD -> Verdict.good
      secondsBetweenLooks <= MINIMUM -> Verdict.borderline
      else -> Verdict.tooSlow
    }
  }

  private var skipped = 0
  private val recent = ArrayDeque<Double>()
  private var startedAt: Double? = null

  /** Measuring, so look at every frame it can, whether or not anything is moving. */
  var checking = true
    private set

  /** Measure again from the start. */
  fun reset() {
    skipped = 0
    recent.clear()
    startedAt = null
    checking = true
  }

  /** A frame arrived at `now`. Ends the check when it has run long enough. */
  fun frame(now: Double) {
    val s = startedAt ?: now.also { startedAt = it }
    if (checking && now - s >= CHECK_FOR) checking = false
  }

  /** A look took `busy` seconds, from copying the frame to having the heads, at `fps` frames a second. */
  fun look(busy: Double, fps: Double) {
    if (skipped < WARM_UP) {
      skipped += 1
      return
    }
    recent.addLast(busy + 1 / maxOf(1.0, fps))
    while (recent.size > KEEP) recent.removeFirst()
    if (recent.size >= ENOUGH) checking = false
  }

  /** The usual time between looks lately, seconds. Null until one has been measured. */
  val betweenLooks: Double? get() = if (recent.isEmpty()) null else recent.sorted()[recent.size / 2]

  /** Null while checking. A phone that couldn't finish a single look in the time is too slow. */
  val verdict: Verdict? get() = if (checking) null else betweenLooks?.let(::verdict) ?: Verdict.tooSlow
}
