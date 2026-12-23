package app.apturo.uploader.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import java.io.File
import java.nio.file.Files
import java.time.ZoneId
import java.util.Collections
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

class ClockTest {
  @Test
  fun usesTheQuickestRoundTrip() {
    val c = ClockSync()
    assertFalse(c.isSynced)
    // Ledger = host + 1000 s. A slow round trip that came back late looks off by 0.1 s.
    c.add(ClockSample(10.0, 10.4, 1010.1, 0.0))
    c.add(ClockSample(20.0, 20.02, 1020.01, 0.0))
    assertTrue(c.isSynced)
    assertTrue(abs(c.ledgerSeconds(30.0).first - 1030) < 1e-9)
    assertTrue(abs((c.uncertainty ?: 1.0) - 0.01) < 1e-9)
  }

  @Test
  fun forgetsOldSamples() {
    val c = ClockSync()
    c.add(ClockSample(0.0, 0.001, 5.0, 0.0))
    c.add(ClockSample(400.0, 400.05, 410.025, 0.0))
    assertEquals(1, c.samples.size)
    assertTrue(abs(c.ledgerSeconds(500.0).first - 510) < 1e-9)
  }

  @Test
  fun unsyncedUsesThePhoneClock() {
    val r = ClockSync().ledgerSeconds(hostSeconds())
    assertFalse(r.second)
    assertTrue(abs(r.first - System.currentTimeMillis() / 1000.0) < 0.5)
  }

  @Test
  fun timeOfDayCutsMilliseconds() {
    val utc = ZoneId.of("UTC")
    assertEquals("01:01:01.999", timeOfDay(3661.9999, utc))
    assertEquals("12:34:56.040", timeOfDay(86_400.0 * 3 + 45_296.0405, utc))
    // 2026-12-22 05:00:00 UTC is 18:00 in New Zealand summer time.
    assertEquals("18:00:00.000", timeOfDay(1_797_915_600.0, ZoneId.of("Pacific/Auckland")))
  }

  @Test
  fun readsAndWritesLedgerTimes() {
    assertEquals(1_797_915_600.25, parseIsoTime("2026-12-22T05:00:00.250Z"))
    assertEquals(1_797_915_600.0, parseIsoTime("2026-12-22T05:00:00Z"))
    assertEquals(1_797_915_600.0, parseIsoTime("2026-12-22T18:00:00+13:00"))
    assertEquals(null, parseIsoTime("yesterday"))
    assertEquals("2026-12-22T05:00:00.250Z", isoTime(1_797_915_600_250))
  }

  @Test
  fun framesAreTurnedOntoTheHostClock() {
    // The phone slept for 100 s at some point, so uptime is 100 s behind elapsed realtime.
    val realtime = 5_000_000_000_000L
    val uptime = realtime - 100_000_000_000L
    // Stamped on elapsed realtime, 20 ms ago: as it is.
    assertEquals((realtime - 20_000_000) / 1e9, frameHostSeconds(realtime - 20_000_000, realtime, uptime))
    // Stamped on uptime, 20 ms ago: moved onto elapsed realtime.
    assertEquals((realtime - 20_000_000) / 1e9, frameHostSeconds(uptime - 20_000_000, realtime, uptime))
  }
}

class DiskQueueTest {
  // A space in the path, as in some phones' storage folders.
  private fun tempDir(): File = File(Files.createTempDirectory("uploader core").toFile(), "queue")

  @Test
  fun survivesReopening() {
    val dir = tempDir()
    val q = DiskQueue(dir, ImpulseInput.serializer())
    for (n in 1..3) q.append(ImpulseInput(channel = "C0", deviceTime = "10:00:0$n.000", deviceNumber = n))
    q.ack(2)
    val again = DiskQueue(dir, ImpulseInput.serializer())
    assertEquals(1, again.count)
    assertEquals(3, again.peek(5).first().deviceNumber)
  }

  @Test
  fun dropsAHalfWrittenLine() {
    val dir = tempDir()
    val q = DiskQueue(dir, ImpulseInput.serializer())
    q.append(ImpulseInput(channel = "C0", deviceTime = "10:00:01.000"))
    File(dir, "journal.jsonl").appendText("{\"id\":\"half")
    val again = DiskQueue(dir, ImpulseInput.serializer())
    assertEquals(1, again.count)
    again.append(ImpulseInput(channel = "C0", deviceTime = "10:00:02.000"))
    assertEquals(2, DiskQueue(dir, ImpulseInput.serializer()).count)
  }

  @Test
  fun startsAFreshJournalOnceAllIsDelivered() {
    val dir = tempDir()
    val q = DiskQueue(dir, ImpulseInput.serializer(), compactAfter = 3)
    repeat(3) { q.append(ImpulseInput(channel = "C0", deviceTime = "10:00:0$it.000")) }
    q.ack(3)
    assertEquals("", File(dir, "journal.jsonl").readText())
    q.append(ImpulseInput(channel = "C0", deviceTime = "10:00:09.000"))
    val again = DiskQueue(dir, ImpulseInput.serializer())
    assertEquals(1, again.count)
    assertEquals("10:00:09.000", again.peek(1).first().deviceTime)
  }

  @Test
  fun impulsesLeaveOutWhatTheyDontHave() {
    val i = ImpulseInput(id = "6f1c2a8e-1111-4c4c-8888-123456789abc", channel = "C0", deviceTime = "10:00:01.000", flags = listOf("camera"))
    val json = LedgerJson.encodeToString(ImpulseInput.serializer(), i)
    assertFalse(json.contains("identifier"))
    assertFalse(json.contains("deviceNumber"))
    assertTrue(json.contains("\"flags\":[\"camera\"]"))
  }
}

/** A pretend ledger in local mode: registers at once, stores impulses, answers check-ins. */
class FakeLedger {
  data class Seen(val method: String, val path: String, val body: JsonObject)

  val requests: MutableList<Seen> = Collections.synchronizedList(mutableListOf())
  val stored: MutableList<String> = Collections.synchronizedList(mutableListOf())
  @Volatile var failImpulses = 0
  @Volatile var asleepForCheckIns = false

  val transport = LedgerTransport { req -> handle(req) }

  private fun handle(req: HttpRequest): HttpResponse {
    val path = req.url.removePrefix("http://ledger.test")
    val body = req.body?.let { Json.parseToJsonElement(it).jsonObject } ?: JsonObject(emptyMap())
    requests.add(Seen(req.method, path, body))
    val now = isoTime(System.currentTimeMillis())
    fun json(o: JsonObject, status: Int = 200) = HttpResponse(status, o.toString())
    return when ("${req.method} $path") {
      "GET /v1/info" -> json(buildJsonObject { put("mode", "local"); put("signup", "invite"); put("serverTime", now) })
      "POST /v1/pairing" -> json(
        buildJsonObject {
          put("status", "paired"); put("code", "ABC-123"); put("expiresAt", now); put("key", "ldg_test")
          putJsonObject("uploader") { put("id", "u1"); put("name", body["name"]?.jsonPrimitive?.contentOrNull ?: "?") }
        },
      )
      "POST /v1/checkin" ->
        if (asleepForCheckIns) json(buildJsonObject { put("message", "unavailable") }, 503)
        else json(buildJsonObject { put("serverTime", now); putJsonObject("uploader") { put("id", "u1"); put("name", "Finish phone") } })
      "POST /v1/impulses" -> {
        if (failImpulses > 0) {
          failImpulses--
          json(buildJsonObject { put("message", "unavailable") }, 503)
        } else {
          val ids = (body["impulses"] as? JsonArray ?: JsonArray(emptyList())).map { it.jsonObject["id"]!!.jsonPrimitive.content }
          stored += ids
          json(
            buildJsonObject {
              put("results", buildJsonArray { ids.forEachIndexed { n, id -> add(buildJsonObject { put("id", id); put("seq", "${n + 1}"); put("status", "created") }) } })
            },
          )
        }
      }
      "POST /v1/wake" -> json(buildJsonObject { put("ok", true) })
      else -> json(buildJsonObject { put("message", "not found") }, 404)
    }
  }

  fun paths(): List<String> = synchronized(requests) { requests.map { "${it.method} ${it.path}" } }
  fun firstCheckIn(): JsonObject? = synchronized(requests) { requests.firstOrNull { it.path == "/v1/checkin" }?.body }
}

class MemoryKeys : KeyStore {
  @Volatile private var key: String? = null
  override fun load() = key
  override fun save(key: String) { this.key = key }
  override fun clear() { key = null }
}

class UploaderTest {
  private fun queueDir() = Files.createTempDirectory("uploader-core").toFile()

  private suspend fun until(timeoutMs: Long, done: () -> Boolean) {
    val end = System.currentTimeMillis() + timeoutMs
    while (!done() && System.currentTimeMillis() < end) delay(50)
  }

  @Test
  fun registersSyncsAndDelivers() = runBlocking {
    val ledger = FakeLedger().apply { failImpulses = 1 }
    val keys = MemoryKeys()
    val delivered = Collections.synchronizedList(mutableListOf<String>())
    val up = Uploader(
      UploaderSettings("http://ledger.test", "Finish phone", "Android camera", "apturo-uploader-android test"),
      queueDir(), keys, ledger.transport, onStatus = {}, onDelivered = { delivered += it.keys },
    )
    val i = ImpulseInput(channel = Channels.LINE, deviceTime = "18:00:00.123", deviceNumber = 1, flags = listOf(Flags.CAMERA))
    up.enqueue(i)
    up.start()
    // The first delivery fails (the ledger is starting); the retry gets through.
    until(6_000) { ledger.stored.isNotEmpty() }
    assertEquals(listOf(i.id), ledger.stored.toList())
    assertEquals("ldg_test", keys.load())
    until(2_000) { ledger.firstCheckIn() != null && delivered.isNotEmpty() }
    val status = up.currentStatus()
    assertTrue(status.hasKey)
    assertTrue(status.clockSynced)
    assertEquals(0, status.queued)
    assertTrue("POST /v1/wake" in ledger.paths())
    val checkIn = assertNotNull(ledger.firstCheckIn())
    assertEquals("apturo-uploader-android test", checkIn["software"]?.jsonPrimitive?.content)
    assertEquals(true, checkIn["deviceConnected"]?.jsonPrimitive?.booleanOrNull)
    assertEquals(listOf(i.id), delivered.toList())
    up.stop()
  }

  /** Check-ins alone never wake a sleeping hosted ledger: only times to send (or a key to get) do. */
  @Test
  fun checkInsDontKeepTheLedgerAwake() = runBlocking {
    val ledger = FakeLedger().apply { asleepForCheckIns = true }
    val keys = MemoryKeys().apply { save("ldg_kept") }
    val up = Uploader(UploaderSettings("http://ledger.test", "Start phone", "Android camera", "t"), queueDir(), keys, ledger.transport, {}, {})
    up.start()
    until(2_000) { "POST /v1/checkin" in ledger.paths() }
    delay(200)
    assertTrue("POST /v1/checkin" in ledger.paths())
    assertFalse("POST /v1/wake" in ledger.paths())
    assertFalse("POST /v1/pairing" in ledger.paths())
    assertTrue(up.currentStatus().lastError != null)
    up.stop()
  }

  @Test
  fun aKeyTheLedgerRefusesSaysSo() = runBlocking {
    val keys = MemoryKeys().apply { save("ldg_old") }
    val refusing = LedgerTransport { req ->
      if (req.url.endsWith("/v1/info")) HttpResponse(200, """{"mode":"network","serverTime":"${isoTime(System.currentTimeMillis())}"}""")
      else HttpResponse(401, """{"message":"Unauthorized"}""")
    }
    val up = Uploader(UploaderSettings("http://ledger.test", "Start phone", "Android camera", "t"), queueDir(), keys, refusing, {}, {})
    up.start()
    until(2_000) { runBlocking { up.currentStatus().keyRefused } }
    val s = up.currentStatus()
    assertTrue(s.keyRefused)
    assertEquals("the ledger refused this phone's key (401)", s.lastError)
    up.stop()
  }
}

class SimulatorTest {
  @Test
  fun defaultsToC0ToC3() = assertEquals(listOf("C0", "C1", "C2", "C3"), SimButton.defaults.map { it.channel })

  @Test
  fun takesOnlyChannelsTheLedgerTakes() {
    for (ok in listOf("C0", "C12", "start-1", "FIN_B")) assertTrue(SimButton.isChannel(ok), ok)
    for (bad in listOf("", "C 0", "TEST", "Č1", "C0/1", "C".repeat(17))) assertFalse(SimButton.isChannel(bad), bad)
  }

  @Test
  fun addsTheNextFreeChannel() {
    assertEquals("C4", SimButton.nextChannel(SimButton.defaults))
    assertEquals("C0", SimButton.nextChannel(listOf(SimButton("C1"))))
  }

  @Test
  fun savedButtonsReadBack() {
    val b = listOf(SimButton("C7", "Finish"))
    val text = LedgerJson.encodeToString(kotlinx.serialization.builtins.ListSerializer(SimButton.serializer()), b)
    assertEquals(b, LedgerJson.decodeFromString(kotlinx.serialization.builtins.ListSerializer(SimButton.serializer()), text))
  }
}

class TapTest {
  @Test
  fun usesTheTouchsOwnTime() = assertEquals(100.020, pressTime(100.020, 100.035))

  @Test
  fun fallsBackToNowForAMissingOrOddStamp() {
    assertEquals(100.0, pressTime(null, 100.0))
    assertEquals(100.0, pressTime(0.0, 100.0))
    assertEquals(100.0, pressTime(50.0, 100.0))
  }

  @Test
  fun ignoresASecondTouchStraightAfter() {
    val g = TapGuard()
    // Palm and finger make one time; the gap counts from the last tap that counted.
    assertEquals(listOf(true, false, true, true), listOf(10.0, 10.1, 10.25, 11.0).map { g.accept(it) })
  }

  @Test
  fun modesReadBack() {
    val s = kotlinx.serialization.builtins.ListSerializer(TimingMode.serializer())
    assertEquals(TimingMode.entries.toList(), LedgerJson.decodeFromString(s, LedgerJson.encodeToString(s, TimingMode.entries.toList())))
    assertEquals("[\"camera\",\"tap\"]", LedgerJson.encodeToString(s, TimingMode.entries.toList()))
  }
}

class AddressTest {
  @Test
  fun addsTheSchemeAndDropsTheSlash() {
    assertEquals("http://192.168.1.20:3100", normaliseLedgerAddress(" 192.168.1.20:3100/ "))
    assertEquals("https://ledger.example.org", normaliseLedgerAddress("ledger.example.org"))
    assertEquals("http://timing.local:3100", normaliseLedgerAddress("timing.local:3100"))
    assertEquals("https://ledger.apturo.app", normaliseLedgerAddress("https://ledger.apturo.app/"))
    assertEquals(null, normaliseLedgerAddress(""))
    assertEquals(null, normaliseLedgerAddress("ftp://x.org"))
    assertEquals(null, normaliseLedgerAddress("not an address"))
  }

  @Test
  fun lineSetupsReadTheSameAsTheIPhones() {
    val text = LedgerJson.encodeToString(LineSetup.serializer(), LineSetup())
    assertTrue(text.contains("\"direction\":\"leftToRight\""), text)
    assertTrue(text.contains("\"mode\":\"head\""), text)
  }
}
