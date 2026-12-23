package app.apturo.uploader.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.io.File

/** Where the phone keeps its ledger key (the Android Keystore in the app). */
interface KeyStore {
  fun load(): String?
  fun save(key: String)
  fun clear()
}

/** What the screens show about the connection to the ledger. */
data class UploaderStatus(
  /** The code to type into the console, while waiting for someone to (network mode). */
  val pairingCode: String? = null,
  /** Seconds since 1970. */
  val pairingExpiresAt: Double? = null,
  /** What the ledger calls this phone, once its key works. */
  val uploaderName: String? = null,
  val hasKey: Boolean = false,
  val keyRefused: Boolean = false,
  val queued: Int = 0,
  /** Delivered since the app started. */
  val delivered: Int = 0,
  val lastError: String? = null,
  /** Milliseconds since 1970. */
  val lastCheckIn: Long? = null,
  val lastLedgerContact: Long? = null,
  /** Whether times are on the ledger's clock yet. */
  val clockSynced: Boolean = false,
  /** How far off a time could be, in ms (half the best round trip). */
  val clockUncertaintyMs: Double? = null,
  /** The phone's own clock minus the ledger's, in ms. */
  val phoneMinusLedgerMs: Double? = null,
  /** Local mode (anyone on the network) or network mode (sign-in). */
  val ledgerMode: String? = null,
)

data class UploaderSettings(
  val ledgerUrl: String,
  /** e.g. "Finish phone". People can rename it in the console. */
  val name: String,
  /** e.g. "Android camera (Google Pixel 9)". */
  val device: String,
  val software: String,
)

/**
 * Gets a key, delivers queued impulses, checks in every 30 seconds and keeps the clock synced with
 * the ledger. Impulses queue on disk whatever the ledger is doing, so times recorded with no signal
 * are sent when it comes back.
 *
 * Its state lives on one thread of its own (like a Swift actor): waiting for the ledger never holds
 * it up, so [enqueue] always returns at once.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class Uploader(
  private val settings: UploaderSettings,
  queueDir: File,
  private val keyStore: KeyStore,
  transport: LedgerTransport = HttpTransport,
  private val onStatus: (UploaderStatus) -> Unit,
  private val onDelivered: (Map<String, PostStatus>) -> Unit,
) {
  companion object {
    const val CHECK_IN_EVERY = 30.0
    const val WAKE_EVERY = 60.0
    const val BATCH_MAX = 100
  }

  private val confined = Dispatchers.Default.limitedParallelism(1)
  private val scope = CoroutineScope(SupervisorJob() + confined)
  private val queue = DiskQueue(queueDir, ImpulseInput.serializer())
  private val bare = LedgerClient(settings.ledgerUrl, null, transport)
  private val rejectedFile = File(queueDir, "rejected.jsonl")
  private var client: LedgerClient? = null
  private val clock = ClockSync()
  private var status = UploaderStatus()
  private val jobs = mutableListOf<Job>()
  private var lastWakeAt = Double.NEGATIVE_INFINITY

  /** Whether the device is working (the camera running, or Tap only), for check-ins. */
  @Volatile
  var deviceConnected: () -> Boolean = { true }

  fun start() {
    scope.launch {
      if (jobs.isNotEmpty()) return@launch
      status = status.copy(queued = queue.count)
      publish()
      jobs += launch { clockLoop() }
      jobs += launch {
        val key = getKey() ?: return@launch
        useKey(key)
        launch { deliverLoop() }
        launch { checkInLoop() }
      }
    }
  }

  fun stop() {
    scope.launch {
      jobs.forEach { it.cancel() }
      jobs.clear()
    }
  }

  /** Queue an impulse. It's on disk when this returns. */
  suspend fun enqueue(i: ImpulseInput) = withContext(confined) {
    queue.append(i)
    status = status.copy(queued = queue.count)
    publish()
  }

  /** A host-clock moment on the ledger's clock (seconds since 1970), and whether the clock had been synced. */
  suspend fun ledgerSeconds(atHost: Double): Pair<Double, Boolean> = withContext(confined) { clock.ledgerSeconds(atHost) }

  suspend fun currentStatus(): UploaderStatus = withContext(confined) { status }

  // Key

  private fun useKey(key: String) {
    client = bare.withKey(key)
    status = status.copy(hasKey = true, pairingCode = null, pairingExpiresAt = null)
    publish()
  }

  /**
   * The kept key, else a new one from the ledger: registered at once in local mode; in network
   * mode, a code for someone to type into the console.
   */
  private suspend fun getKey(): String? {
    keyStore.load()?.let { if (it.startsWith("ldg_")) return it }
    var backoff = 2.0
    while (scope.isActive) {
      try {
        val r = bare.startPairing(settings.name, settings.device)
        val key = r.key ?: throw LedgerError(200, "", "no key in the answer")
        if (r.status == "paired") {
          keyStore.save(key)
          status = status.copy(uploaderName = r.uploader?.name ?: settings.name)
          return key
        }
        status = status.copy(pairingCode = r.code, pairingExpiresAt = parseIsoTime(r.expiresAt), lastError = null)
        publish()
        val mine = bare.withKey(key)
        backoff = 2.0
        while (true) {
          delay(4_000)
          val st = try {
            mine.pairingStatus()
          } catch (e: CancellationException) {
            throw e
          } catch (e: Exception) {
            continue
          }
          if (st.status == "paired") {
            keyStore.save(key)
            status = status.copy(uploaderName = st.uploader?.name ?: settings.name)
            return key
          }
          if (st.status == "expired") break
        }
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        fail(e)
        delay((backoff * 1000).toLong())
        backoff = minOf(backoff * 2, 60.0)
      }
    }
    return null
  }

  // Delivering

  private suspend fun deliverLoop() {
    var backoff = 1.0
    while (true) {
      val batch = queue.peek(BATCH_MAX)
      val client = client
      if (batch.isEmpty() || client == null) {
        delay(250)
        continue
      }
      try {
        val res = client.postImpulses(batch)
        val results = mutableMapOf<String, PostStatus>()
        for (r in res.results) {
          results[r.id] = r.status
          if (r.status == PostStatus.conflict) batch.firstOrNull { it.id == r.id }?.let { keepRejected(it, "conflict") }
        }
        queue.ack(batch.size)
        status = status.copy(delivered = status.delivered + batch.size, queued = queue.count)
        contact()
        onDelivered(results)
        backoff = 1.0
      } catch (e: CancellationException) {
        throw e
      } catch (e: LedgerError) {
        if (e.status == 400) {
          // The ledger will never take this batch as it is. Keep it for a person to look at, and move on.
          for (b in batch) keepRejected(b, "invalid: ${e.body}")
          queue.ack(batch.size)
          status = status.copy(queued = queue.count, lastError = "The ledger refused ${batch.size} times as invalid")
          publish()
        } else {
          fail(e)
          delay((backoff * 1000).toLong())
          backoff = minOf(backoff * 2, 30.0)
        }
      } catch (e: Exception) {
        fail(e)
        delay((backoff * 1000).toLong())
        backoff = minOf(backoff * 2, 30.0)
      }
    }
  }

  @Serializable
  private data class Rejected(val why: String, val at: String, val entry: ImpulseInput)

  private fun keepRejected(i: ImpulseInput, why: String) {
    runCatching {
      rejectedFile.appendText(LedgerJson.encodeToString(Rejected.serializer(), Rejected(why, isoTime(System.currentTimeMillis()), i)) + "\n")
    }
  }

  // Clock and check-in

  /** Sync the clock: a few quick round trips to `/v1/info`. */
  suspend fun syncClock(samples: Int = 4) = withContext(confined) {
    repeat(samples) {
      val sent = hostSeconds()
      val info = try {
        bare.info()
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        return@withContext
      }
      val back = hostSeconds()
      status = status.copy(ledgerMode = info.mode)
      addSample(sent, back, info.serverTime)
    }
  }

  private fun addSample(sent: Double, back: Double, serverTime: String) {
    val server = parseIsoTime(serverTime) ?: return
    clock.add(ClockSample(sent, back, server, phoneWallSeconds((sent + back) / 2)))
    status = status.copy(
      clockSynced = clock.isSynced,
      clockUncertaintyMs = clock.uncertainty?.let { it * 1000 },
      phoneMinusLedgerMs = clock.phoneMinusLedgerMs,
    )
    contact()
  }

  /** Syncs often until the first good sample, then with every check-in. */
  private suspend fun clockLoop() {
    while (true) {
      syncClock(if (clock.isSynced) 3 else 8)
      delay(if (clock.isSynced) (CHECK_IN_EVERY * 1000).toLong() else 5_000)
    }
  }

  suspend fun checkInNow() = withContext(confined) {
    val client = client ?: return@withContext
    // Times go out on the ledger's clock, so the "device" (the camera timeline as sent) differs
    // from the phone's own clock by the correction applied.
    val phoneMinusLedger = clock.phoneMinusLedgerMs
    val sent = hostSeconds()
    try {
      val r = client.checkIn(
        CheckInRequest(
          deviceConnected = runCatching { deviceConnected() }.getOrDefault(true),
          clockOffsetMs = phoneMinusLedger?.let { -it },
          computerOffsetMs = phoneMinusLedger,
          queued = queue.count,
          software = settings.software,
        ),
      )
      val back = hostSeconds()
      addSample(sent, back, r.serverTime)
      status = status.copy(uploaderName = r.uploader.name, lastCheckIn = System.currentTimeMillis(), keyRefused = false, lastError = null)
      publish()
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      fail(e, wake = false)
    }
  }

  private suspend fun checkInLoop() {
    while (true) {
      checkInNow()
      delay((CHECK_IN_EVERY * 1000).toLong())
    }
  }

  // Status

  private fun contact() {
    status = status.copy(lastLedgerContact = System.currentTimeMillis(), keyRefused = false, lastError = null)
    publish()
  }

  /**
   * `wake`: ask a hosted ledger that may be asleep to start. Only when there's something to send or
   * a key to get, as the desktop uploader does: check-ins alone must never keep a ledger awake.
   */
  private fun fail(error: Exception, wake: Boolean = true) {
    val e = error as? LedgerError
    status = status.copy(
      keyRefused = status.keyRefused || e?.status == 401,
      lastError = e?.description ?: (error.message ?: error.javaClass.simpleName),
    )
    publish()
    if (wake && (e?.mayBeAsleep ?: true) && hostSeconds() - lastWakeAt > WAKE_EVERY) {
      lastWakeAt = hostSeconds()
      scope.launch(Dispatchers.IO) { runCatching { bare.wake() } }
    }
  }

  private fun publish() {
    val s = status
    onStatus(s)
  }
}
