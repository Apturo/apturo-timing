import Foundation
import Testing
@testable import CameraKit

@Suite struct ClockTests {
  @Test func usesTheQuickestRoundTrip() {
    var c = ClockSync()
    #expect(!c.isSynced)
    // Ledger = host + 1000 s. A slow round trip that came back late looks off by 0.1 s.
    c.add(ClockSample(sentHost: 10, receivedHost: 10.4, ledgerSeconds: 1010.1, phoneWallSeconds: 0))
    c.add(ClockSample(sentHost: 20, receivedHost: 20.02, ledgerSeconds: 1020.01, phoneWallSeconds: 0))
    #expect(c.isSynced)
    #expect(abs(c.ledgerSeconds(atHost: 30).seconds - 1030) < 1e-9)
    #expect(abs((c.uncertainty ?? 1) - 0.01) < 1e-9)
  }

  @Test func forgetsOldSamples() {
    var c = ClockSync()
    c.add(ClockSample(sentHost: 0, receivedHost: 0.001, ledgerSeconds: 5, phoneWallSeconds: 0))
    c.add(ClockSample(sentHost: 400, receivedHost: 400.05, ledgerSeconds: 410.025, phoneWallSeconds: 0))
    #expect(c.samples.count == 1)
    #expect(abs(c.ledgerSeconds(atHost: 500).seconds - 510) < 1e-9)
  }

  @Test func unsyncedUsesThePhoneClock() {
    let c = ClockSync()
    let r = c.ledgerSeconds(atHost: hostSeconds())
    #expect(!r.synced)
    #expect(abs(r.seconds - Date().timeIntervalSince1970) < 0.5)
  }

  @Test func timeOfDayCutsMilliseconds() {
    let utc = TimeZone(identifier: "UTC")!
    #expect(timeOfDay(3661.9999, in: utc) == "01:01:01.999")
    #expect(timeOfDay(86_400 * 3 + 45_296.0405, in: utc) == "12:34:56.040")
    let nz = TimeZone(identifier: "Pacific/Auckland")!
    // 2026-12-22 05:00:00 UTC is 18:00 in New Zealand summer time.
    let t = Date(timeIntervalSince1970: 1_797_915_600).timeIntervalSince1970
    #expect(timeOfDay(t, in: nz) == "18:00:00.000")
  }

  @Test func readsLedgerTimes() {
    #expect(parseISOTime("2026-12-22T05:00:00.250Z")?.timeIntervalSince1970 == 1_797_915_600.25)
    #expect(parseISOTime("2026-12-22T05:00:00Z")?.timeIntervalSince1970 == 1_797_915_600)
  }
}

@Suite struct DiskQueueTests {
  func tempDir() -> URL { // A space in the path, as in iOS's Application Support folder.
    FileManager.default.temporaryDirectory.appending(path: "Application Support/camerakit-\(UUID().uuidString)")
  }

  @Test func survivesReopening() async throws {
    let dir = tempDir()
    let q = try DiskQueue<ImpulseInput>(dir: dir)
    for n in 1...3 { try await q.append(ImpulseInput(channel: "C0", deviceTime: "10:00:0\(n).000", deviceNumber: n)) }
    try await q.ack(2)
    let again = try DiskQueue<ImpulseInput>(dir: dir)
    #expect(await again.count == 1)
    #expect(await again.peek(5).first?.deviceNumber == 3)
  }

  @Test func dropsAHalfWrittenLine() async throws {
    let dir = tempDir()
    let q = try DiskQueue<ImpulseInput>(dir: dir)
    try await q.append(ImpulseInput(channel: "C0", deviceTime: "10:00:01.000"))
    let h = try FileHandle(forWritingTo: dir.appending(path: "journal.jsonl"))
    try h.seekToEnd()
    try h.write(contentsOf: Data("{\"id\":\"half".utf8))
    try h.close()
    let again = try DiskQueue<ImpulseInput>(dir: dir)
    #expect(await again.count == 1)
    try await again.append(ImpulseInput(channel: "C0", deviceTime: "10:00:02.000"))
    let third = try DiskQueue<ImpulseInput>(dir: dir)
    #expect(await third.count == 2)
  }

  @Test func impulsesLeaveOutWhatTheyDontHave() throws {
    let i = ImpulseInput(id: "6f1c2a8e-1111-4c4c-8888-123456789abc", channel: "C0", deviceTime: "10:00:01.000", flags: ["camera"])
    let json = try #require(String(data: JSONEncoder().encode(i), encoding: .utf8))
    #expect(!json.contains("identifier"))
    #expect(!json.contains("deviceNumber"))
    #expect(json.contains("\"flags\":[\"camera\"]"))
  }
}

/// A pretend ledger in local mode: registers at once, stores impulses, answers check-ins.
actor FakeLedger {
  var requests: [(method: String, path: String, body: [String: Any])] = []
  var stored: [String] = []
  var failImpulses = 0
  var asleepForCheckIns = false

  func handle(_ req: URLRequest) -> (Data, Int) {
    let path = req.url!.path()
    let body = req.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
    requests.append((req.httpMethod ?? "GET", path, body))
    let now = isoTime(Date())
    func json(_ o: Any, _ status: Int = 200) -> (Data, Int) { (try! JSONSerialization.data(withJSONObject: o), status) }
    switch (req.httpMethod ?? "GET", path) {
    case ("GET", "/v1/info"):
      return json(["mode": "local", "signup": "invite", "serverTime": now])
    case ("POST", "/v1/pairing"):
      return json(["status": "paired", "code": "ABC-123", "expiresAt": now, "key": "ldg_test", "uploader": ["id": "u1", "name": body["name"] ?? "?"]])
    case ("POST", "/v1/checkin"):
      if asleepForCheckIns { return json(["message": "unavailable"], 503) }
      return json(["serverTime": now, "uploader": ["id": "u1", "name": "Finish phone"]])
    case ("POST", "/v1/impulses"):
      if failImpulses > 0 {
        failImpulses -= 1
        return json(["message": "unavailable"], 503)
      }
      let items = body["impulses"] as? [[String: Any]] ?? []
      let ids = items.compactMap { $0["id"] as? String }
      stored += ids
      return json(["results": ids.enumerated().map { ["id": $1, "seq": String($0 + 1), "status": "created"] }])
    case ("POST", "/v1/wake"):
      return json(["ok": true])
    default:
      return json(["message": "not found"], 404)
    }
  }

  func setFailImpulses(_ n: Int) { failImpulses = n }
  func setAsleepForCheckIns() { asleepForCheckIns = true }
  func paths() -> [String] { requests.map { "\($0.method) \($0.path)" } }
  func firstCheckIn() -> (software: String?, deviceConnected: Bool?)? {
    requests.first { $0.path == "/v1/checkin" }.map { ($0.body["software"] as? String, $0.body["deviceConnected"] as? Bool) }
  }
}

final class MemoryKeys: KeyStore, @unchecked Sendable {
  private let lock = NSLock()
  private var key: String?
  func load() -> String? { lock.withLock { key } }
  func save(_ k: String) { lock.withLock { key = k } }
  func clear() { lock.withLock { key = nil } }
}

@Suite struct UploaderTests {
  @Test func registersSyncsAndDelivers() async throws {
    let ledger = FakeLedger()
    await ledger.setFailImpulses(1)
    let keys = MemoryKeys()
    let delivered = Delivered()
    let up = try Uploader(
      settings: UploaderSettings(ledgerURL: URL(string: "http://ledger.test")!, name: "Finish phone", device: "iPhone camera", software: "apturo-camera test"),
      queueDir: FileManager.default.temporaryDirectory.appending(path: "camerakit-\(UUID().uuidString)"),
      keyStore: keys,
      transport: { req in await ledger.handle(req) },
      onStatus: { _ in },
      onDelivered: { r in Task { await delivered.add(r) } })
    let i = ImpulseInput(channel: CameraChannel.line, deviceTime: "18:00:00.123", deviceNumber: 1, flags: [CameraFlag.camera])
    try await up.enqueue(i)
    await up.start()
    // The first delivery fails (the ledger is starting); the retry gets through.
    for _ in 0..<60 where await ledger.stored.isEmpty { try await Task.sleep(for: .milliseconds(100)) }
    #expect(await ledger.stored == [i.id])
    #expect(keys.load() == "ldg_test")
    let status = await up.currentStatus()
    #expect(status.hasKey)
    #expect(status.clockSynced)
    #expect(status.queued == 0)
    #expect(await ledger.paths().contains("POST /v1/wake"))
    let checkIn = try #require(await ledger.firstCheckIn())
    #expect(checkIn.software == "apturo-camera test")
    #expect(checkIn.deviceConnected == true)
    for _ in 0..<20 where await delivered.ids.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
    #expect(await delivered.ids == [i.id])
    await up.stop()
  }
}

extension UploaderTests {
  /// Check-ins alone never wake a sleeping hosted ledger: only times to send (or a key to get) do.
  @Test func checkInsDontKeepTheLedgerAwake() async throws {
    let ledger = FakeLedger()
    await ledger.setAsleepForCheckIns()
    let keys = MemoryKeys()
    keys.save("ldg_kept")
    let up = try Uploader(
      settings: UploaderSettings(ledgerURL: URL(string: "http://ledger.test")!, name: "Start phone", device: "iPhone camera", software: "t"),
      queueDir: FileManager.default.temporaryDirectory.appending(path: "camerakit-\(UUID().uuidString)"),
      keyStore: keys, transport: { req in await ledger.handle(req) }, onStatus: { _ in }, onDelivered: { _ in })
    await up.start()
    for _ in 0..<40 where !(await ledger.paths().contains("POST /v1/checkin")) { try await Task.sleep(for: .milliseconds(50)) }
    try await Task.sleep(for: .milliseconds(200))
    #expect(await ledger.paths().contains("POST /v1/checkin"))
    #expect(!(await ledger.paths().contains("POST /v1/wake")))
    #expect(!(await ledger.paths().contains("POST /v1/pairing")))
    await up.stop()
  }
}

actor Delivered {
  var ids: [String] = []
  func add(_ r: [String: PostStatus]) { ids += r.keys }
}

@Suite struct SimulatorTests {
  @Test func defaultsToC0ToC3() {
    #expect(SimButton.defaults.map(\.channel) == ["C0", "C1", "C2", "C3"])
  }

  @Test func takesOnlyChannelsTheLedgerTakes() {
    for ok in ["C0", "C12", "start-1", "FIN_B"] { #expect(SimButton.isChannel(ok)) }
    for bad in ["", "C 0", "TEST", "Č1", "C0/1", String(repeating: "C", count: 17)] { #expect(!SimButton.isChannel(bad)) }
  }

  @Test func addsTheNextFreeChannel() {
    #expect(SimButton.nextChannel(after: SimButton.defaults) == "C4")
    #expect(SimButton.nextChannel(after: [SimButton(channel: "C1")]) == "C0")
  }

  @Test func savedButtonsReadBack() throws {
    let b = [SimButton(channel: "C7", label: "Finish")]
    let back = try JSONDecoder().decode([SimButton].self, from: JSONEncoder().encode(b))
    #expect(back == b)
  }
}

@Suite struct TapTests {
  @Test func usesTheTouchsOwnTime() {
    #expect(pressTime(touchTimestamp: 100.020, now: 100.035) == 100.020)
  }

  @Test func fallsBackToNowForAMissingOrOddStamp() {
    #expect(pressTime(touchTimestamp: nil, now: 100) == 100)
    #expect(pressTime(touchTimestamp: 0, now: 100) == 100)
    #expect(pressTime(touchTimestamp: 50, now: 100) == 100)
  }

  @Test func ignoresASecondTouchStraightAfter() {
    var g = TapGuard()
    let counted = [10.0, 10.1, 10.25, 11.0].map { g.accept($0) }
    // Palm and finger make one time; the gap counts from the last tap that counted.
    #expect(counted == [true, false, true, true])
  }

  @Test func modesReadBack() throws {
    let back = try JSONDecoder().decode([TimingMode].self, from: JSONEncoder().encode(TimingMode.allCases))
    #expect(back == [.camera, .tap])
  }
}
