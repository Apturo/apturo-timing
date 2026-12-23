package app.apturo.uploader.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID

/** Channels a phone sends on. A site configuration maps them to columns. */
object Channels {
  /** The camera line. */
  const val LINE = "C0"
  /** The Tap button: a time recorded by hand. */
  const val TAP = "C1"
  /** Test impulses (the ledger shows them in the Activity view, never on a race sheet). */
  const val TEST = "TEST"
}

/** Flags a phone puts on its impulses. */
object Flags {
  const val CAMERA = "camera"
  const val MANUAL = "manual"
  const val TEST = "test"
  /** From the simulator screen: a person pressed a channel's button. */
  const val SIMULATED = "simulated"
  /** Sent before the phone's clock had been synced with the ledger. */
  const val UNSYNCED = "unsynced"
}

/** The ledger's JSON: unknown fields are ignored, and fields the phone doesn't have are left out. */
val LedgerJson = Json {
  ignoreUnknownKeys = true
  explicitNulls = false
  encodeDefaults = true
}

/** One impulse as an uploader sends it (`POST /v1/impulses`). */
@Serializable
data class ImpulseInput(
  val id: String = UUID.randomUUID().toString(),
  val channel: String,
  /** Time of day, `HH:MM:SS.mmm`. */
  val deviceTime: String,
  val deviceNumber: Int? = null,
  val flags: List<String> = emptyList(),
  val raw: String? = null,
  /** ISO 8601: when the phone recorded it. */
  val deviceReceivedAt: String? = null,
  /** Who crossed, when the phone knows (a bib number). Not yet. */
  val identifier: String? = null,
)

@Serializable
internal data class PostImpulsesRequest(val impulses: List<ImpulseInput>)

@Serializable
enum class PostStatus { created, duplicate, conflict }

@Serializable
internal data class PostImpulsesResponse(val results: List<Result>) {
  @Serializable
  data class Result(val id: String, val seq: String? = null, val status: PostStatus)
}

/** `GET /v1/info`, as much of it as the phone needs. */
@Serializable
data class LedgerInfo(val mode: String, val siteName: String? = null, val serverTime: String)

@Serializable
internal data class StartPairingRequest(val name: String?, val device: String?)

@Serializable
data class PairingUploader(val id: String, val name: String)

/** `POST /v1/pairing` (with `key`) and `GET /v1/pairing` (without). */
@Serializable
internal data class PairingResponse(
  /** waiting, paired or expired. */
  val status: String,
  val code: String,
  val expiresAt: String,
  val uploader: PairingUploader? = null,
  val key: String? = null,
)

@Serializable
internal data class CheckInRequest(
  val deviceConnected: Boolean? = null,
  val clockOffsetMs: Double? = null,
  val computerOffsetMs: Double? = null,
  val queued: Int? = null,
  val software: String? = null,
)

@Serializable
internal data class CheckInResponse(val serverTime: String, val uploader: PairingUploader)

/** Reads the ledger's ISO 8601 times (with or without milliseconds), as seconds since 1970. */
fun parseIsoTime(s: String): Double? {
  val instant = runCatching { Instant.parse(s) }.getOrNull()
    ?: runCatching { OffsetDateTime.parse(s).toInstant() }.getOrNull()
    ?: return null
  return instant.epochSecond + instant.nano / 1e9
}

private val isoFormat = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

/** An ISO 8601 time with milliseconds, in UTC. */
fun isoTime(epochMillis: Long): String = isoFormat.format(Instant.ofEpochMilli(epochMillis))

class LedgerError(
  /** The HTTP status, or null when the ledger couldn't be reached at all. */
  val status: Int?,
  val body: String,
  private val reason: String? = null,
) : Exception(reason) {
  val description: String
    get() = when {
      status == 401 -> "the ledger refused this phone's key (401)"
      status != null -> "HTTP $status"
      else -> reason ?: "can't reach the ledger"
    }

  override val message: String get() = description

  /** No answer, or a proxy saying the ledger isn't there: a hosted ledger may be asleep. */
  val mayBeAsleep: Boolean get() = status == null || status in listOf(502, 503, 504)
}

data class HttpRequest(val method: String, val url: String, val headers: Map<String, String>, val body: String?)

data class HttpResponse(val status: Int, val body: String)

/** Sends a request and returns the status and body. Swapped out in tests. */
fun interface LedgerTransport {
  suspend fun send(req: HttpRequest): HttpResponse
}

/** The real thing, with the platform's own HTTP (no extra libraries). */
val HttpTransport = LedgerTransport { req ->
  withContext(Dispatchers.IO) {
    val c = URI(req.url).toURL().openConnection() as HttpURLConnection
    try {
      c.requestMethod = req.method
      c.connectTimeout = 15_000
      c.readTimeout = 15_000
      c.useCaches = false
      for ((k, v) in req.headers) c.setRequestProperty(k, v)
      if (req.body != null) {
        c.doOutput = true
        c.outputStream.use { it.write(req.body.toByteArray()) }
      }
      val status = c.responseCode
      val stream = if (status >= 400) c.errorStream else c.inputStream
      HttpResponse(status, stream?.use { it.readBytes().decodeToString() } ?: "")
    } finally {
      c.disconnect()
    }
  }
}

/** The parts of the ledger's HTTP API an uploader uses. */
class LedgerClient(val baseUrl: String, val key: String? = null, private val transport: LedgerTransport = HttpTransport) {
  fun withKey(key: String?) = LedgerClient(baseUrl, key, transport)

  private suspend fun send(method: String, path: String, body: String?): String {
    val headers = buildMap {
      if (key != null) put("Authorization", "Bearer $key")
      if (body != null) put("Content-Type", "application/json")
      put("Accept", "application/json")
    }
    val res = try {
      transport.send(HttpRequest(method, baseUrl.trimEnd('/') + path, headers, body))
    } catch (e: IOException) {
      throw LedgerError(null, "", e.message ?: e.javaClass.simpleName)
    }
    if (res.status !in 200..299) throw LedgerError(res.status, res.body.take(500))
    return res.body
  }

  private suspend fun <R> request(method: String, path: String, body: String?, out: KSerializer<R>): R {
    val text = send(method, path, body)
    return try {
      LedgerJson.decodeFromString(out, text)
    } catch (e: IllegalArgumentException) {
      throw LedgerError(200, text.take(500), "unexpected answer")
    }
  }

  suspend fun info(): LedgerInfo = request("GET", "/v1/info", null, LedgerInfo.serializer())

  /** Ask a sleeping hosted ledger to start. Harmless on one that's running. */
  suspend fun wake() {
    send("POST", "/v1/wake", null)
  }

  internal suspend fun startPairing(name: String?, device: String?): PairingResponse = request(
    "POST", "/v1/pairing", LedgerJson.encodeToString(StartPairingRequest.serializer(), StartPairingRequest(name, device)),
    PairingResponse.serializer(),
  )

  internal suspend fun pairingStatus(): PairingResponse = request("GET", "/v1/pairing", null, PairingResponse.serializer())

  internal suspend fun checkIn(req: CheckInRequest): CheckInResponse =
    request("POST", "/v1/checkin", LedgerJson.encodeToString(CheckInRequest.serializer(), req), CheckInResponse.serializer())

  internal suspend fun postImpulses(impulses: List<ImpulseInput>): PostImpulsesResponse = request(
    "POST", "/v1/impulses", LedgerJson.encodeToString(PostImpulsesRequest.serializer(), PostImpulsesRequest(impulses)),
    PostImpulsesResponse.serializer(),
  )
}

/**
 * Ledger addresses as people type them: add https:// (or http:// for a local address) and drop a
 * trailing slash. Null if it isn't an address.
 */
fun normaliseLedgerAddress(s: String): String? {
  var t = s.trim()
  if (t.isEmpty()) return null
  if (!t.contains("://")) {
    val local = t.startsWith("192.168.") || t.startsWith("10.") || t.startsWith("172.") || t.contains(".local") || t.startsWith("localhost")
    t = (if (local) "http://" else "https://") + t
  }
  t = t.trimEnd('/')
  val u = runCatching { URI(t) }.getOrNull() ?: return null
  if (u.host.isNullOrEmpty() || u.scheme !in listOf("http", "https")) return null
  return t
}
