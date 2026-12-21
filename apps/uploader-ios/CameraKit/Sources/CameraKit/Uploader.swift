import Foundation

/// Where the phone keeps its ledger key (the Keychain in the app).
public protocol KeyStore: Sendable {
  func load() -> String?
  func save(_ key: String)
  func clear()
}

/// What the screens show about the connection to the ledger.
public struct UploaderStatus: Sendable, Equatable {
  /// The code to type into the console, while waiting for someone to (network mode).
  public var pairingCode: String?
  public var pairingExpiresAt: Date?
  /// What the ledger calls this phone, once its key works.
  public var uploaderName: String?
  public var hasKey = false
  public var keyRefused = false
  public var queued = 0
  /// Delivered since the app started.
  public var delivered = 0
  public var lastError: String?
  public var lastCheckIn: Date?
  public var lastLedgerContact: Date?
  /// Whether times are on the ledger's clock yet.
  public var clockSynced = false
  /// How far off a time could be, in ms (half the best round trip).
  public var clockUncertaintyMs: Double?
  /// The phone's own clock minus the ledger's, in ms.
  public var phoneMinusLedgerMs: Double?
  /// Local mode (anyone on the network) or network mode (sign-in).
  public var ledgerMode: String?

  public init() {}
}

public struct UploaderSettings: Sendable {
  public var ledgerURL: URL
  /// e.g. "Finish phone". People can rename it in the console.
  public var name: String
  /// e.g. "iPhone camera (iPhone XR)".
  public var device: String
  public var software: String

  public init(ledgerURL: URL, name: String, device: String, software: String) {
    self.ledgerURL = ledgerURL
    self.name = name
    self.device = device
    self.software = software
  }
}

/// Gets a key, delivers queued impulses, checks in every 30 seconds and keeps
/// the clock synced with the ledger. Impulses queue on disk whatever the ledger
/// is doing, so times recorded with no signal are sent when it comes back.
public actor Uploader {
  public static let checkInEvery: Double = 30
  public static let wakeEvery: Double = 60
  static let batchMax = 100

  private let settings: UploaderSettings
  private let keyStore: any KeyStore
  private let queue: DiskQueue<ImpulseInput>
  private let bare: LedgerClient
  private var client: LedgerClient?
  private var clock = ClockSync()
  private var status = UploaderStatus()
  private var tasks: [Task<Void, Never>] = []
  private var lastWakeAt: Double = -.infinity
  private var deviceConnected: @Sendable () -> Bool = { true }
  private var rejectedURL: URL

  private let onStatus: @Sendable (UploaderStatus) -> Void
  private let onDelivered: @Sendable ([String: PostStatus]) -> Void

  public init(
    settings: UploaderSettings, queueDir: URL, keyStore: any KeyStore,
    transport: @escaping LedgerTransport = urlSessionTransport,
    onStatus: @escaping @Sendable (UploaderStatus) -> Void,
    onDelivered: @escaping @Sendable ([String: PostStatus]) -> Void
  ) throws {
    self.settings = settings
    self.keyStore = keyStore
    self.queue = try DiskQueue(dir: queueDir)
    self.bare = LedgerClient(baseURL: settings.ledgerURL, transport: transport)
    self.rejectedURL = queueDir.appending(path: "rejected.jsonl")
    self.onStatus = onStatus
    self.onDelivered = onDelivered
  }

  public func setDeviceConnected(_ f: @escaping @Sendable () -> Bool) { deviceConnected = f }

  public func start() async {
    guard tasks.isEmpty else { return }
    status.queued = await queue.count
    publish()
    tasks.append(Task { await self.clockLoop() })
    tasks.append(Task {
      guard let key = await self.getKey() else { return }
      self.useKey(key)
      async let d: Void = self.deliverLoop()
      async let c: Void = self.checkInLoop()
      _ = await (d, c)
    })
  }

  public func stop() {
    for t in tasks { t.cancel() }
    tasks = []
  }

  /// Queue an impulse. It's on disk when this returns.
  public func enqueue(_ i: ImpulseInput) async throws {
    try await queue.append(i)
    status.queued = await queue.count
    publish()
  }

  /// A host-clock moment on the ledger's clock (seconds since 1970), and whether the clock had been synced.
  public func ledgerSeconds(atHost host: Double) -> (seconds: Double, synced: Bool) {
    clock.ledgerSeconds(atHost: host)
  }

  public func currentStatus() -> UploaderStatus { status }

  // MARK: - Key

  private func useKey(_ key: String) {
    client = bare.with(key: key)
    status.hasKey = true
    status.pairingCode = nil
    status.pairingExpiresAt = nil
    publish()
  }

  /// The kept key, else a new one from the ledger: registered at once in local
  /// mode; in network mode, a code for someone to type into the console.
  private func getKey() async -> String? {
    if let k = keyStore.load(), k.hasPrefix("ldg_") { return k }
    var backoff: Double = 2
    while !Task.isCancelled {
      do {
        let r = try await bare.startPairing(name: settings.name, device: settings.device)
        guard let key = r.key else { throw LedgerError(status: 200, body: "", message: "no key in the answer") }
        if r.status == "paired" {
          keyStore.save(key)
          status.uploaderName = r.uploader?.name ?? settings.name
          return key
        }
        status.pairingCode = r.code
        status.pairingExpiresAt = parseISOTime(r.expiresAt)
        status.lastError = nil
        publish()
        let mine = bare.with(key: key)
        backoff = 2
        while !Task.isCancelled {
          try? await Task.sleep(for: .seconds(4))
          guard let st = try? await mine.pairingStatus() else { continue }
          if st.status == "paired" {
            keyStore.save(key)
            status.uploaderName = st.uploader?.name ?? settings.name
            return key
          }
          if st.status == "expired" { break }
        }
      } catch {
        fail(error)
        try? await Task.sleep(for: .seconds(backoff))
        backoff = min(backoff * 2, 60)
      }
    }
    return nil
  }

  // MARK: - Delivering

  private func deliverLoop() async {
    var backoff: Double = 1
    while !Task.isCancelled {
      let batch = await queue.peek(Self.batchMax)
      guard !batch.isEmpty, let client else {
        try? await Task.sleep(for: .milliseconds(250))
        continue
      }
      do {
        let res = try await client.postImpulses(batch)
        var results: [String: PostStatus] = [:]
        for r in res.results {
          results[r.id] = r.status
          if r.status == .conflict, let b = batch.first(where: { $0.id == r.id }) { keepRejected(b, why: "conflict") }
        }
        try? await queue.ack(batch.count)
        status.delivered += batch.count
        status.queued = await queue.count
        contact()
        onDelivered(results)
        backoff = 1
      } catch let e as LedgerError where e.status == 400 {
        // The ledger will never take this batch as it is. Keep it for a person to look at, and move on.
        for b in batch { keepRejected(b, why: "invalid: \(e.body)") }
        try? await queue.ack(batch.count)
        status.queued = await queue.count
        status.lastError = "The ledger refused \(batch.count) times as invalid"
        publish()
      } catch {
        fail(error)
        try? await Task.sleep(for: .seconds(backoff))
        backoff = min(backoff * 2, 30)
      }
    }
  }

  private func keepRejected(_ i: ImpulseInput, why: String) {
    struct Rejected: Encodable { var why: String; var at: String; var entry: ImpulseInput }
    guard var line = try? JSONEncoder().encode(Rejected(why: why, at: isoTime(Date()), entry: i)) else { return }
    line.append(0x0A)
    if let h = try? FileHandle(forWritingTo: rejectedURL) {
      _ = try? h.seekToEnd()
      try? h.write(contentsOf: line)
      try? h.close()
    } else {
      try? line.write(to: rejectedURL)
    }
  }

  // MARK: - Clock and check-in

  /// Sync the clock: a few quick round trips to `/v1/info`.
  public func syncClock(samples: Int = 4) async {
    for _ in 0..<samples {
      let sent = hostSeconds()
      guard let info = try? await bare.info() else { return }
      let back = hostSeconds()
      status.ledgerMode = info.mode
      addSample(sent: sent, back: back, serverTime: info.serverTime)
    }
  }

  private func addSample(sent: Double, back: Double, serverTime: String) {
    guard let server = parseISOTime(serverTime) else { return }
    clock.add(ClockSample(
      sentHost: sent, receivedHost: back, ledgerSeconds: server.timeIntervalSince1970,
      phoneWallSeconds: phoneWallSeconds(atHost: (sent + back) / 2)))
    status.clockSynced = clock.isSynced
    status.clockUncertaintyMs = clock.uncertainty.map { $0 * 1000 }
    status.phoneMinusLedgerMs = clock.phoneMinusLedgerMs
    contact()
  }

  /// Syncs often until the first good sample, then with every check-in.
  private func clockLoop() async {
    while !Task.isCancelled {
      await syncClock(samples: clock.isSynced ? 3 : 8)
      try? await Task.sleep(for: .seconds(clock.isSynced ? Self.checkInEvery : 5))
    }
  }

  public func checkInNow() async {
    guard let client else { return }
    // Times go out on the ledger's clock, so the "device" (the camera timeline
    // as sent) differs from the phone's own clock by the correction applied.
    let phoneMinusLedger = clock.phoneMinusLedgerMs
    let sent = hostSeconds()
    do {
      let r = try await client.checkIn(CheckInRequest(
        deviceConnected: deviceConnected(),
        clockOffsetMs: phoneMinusLedger.map { -$0 },
        computerOffsetMs: phoneMinusLedger,
        queued: await queue.count,
        software: settings.software))
      let back = hostSeconds()
      addSample(sent: sent, back: back, serverTime: r.serverTime)
      status.uploaderName = r.uploader.name
      status.lastCheckIn = Date()
      status.keyRefused = false
      status.lastError = nil
      publish()
    } catch {
      fail(error, wake: false)
    }
  }

  private func checkInLoop() async {
    while !Task.isCancelled {
      await checkInNow()
      try? await Task.sleep(for: .seconds(Self.checkInEvery))
    }
  }

  // MARK: - Status

  private func contact() {
    status.lastLedgerContact = Date()
    status.keyRefused = false
    status.lastError = nil
    publish()
  }

  /// `wake`: ask a hosted ledger that may be asleep to start. Only when there's
  /// something to send or a key to get, as the desktop uploader does: check-ins
  /// alone must never keep a ledger awake.
  private func fail(_ error: Error, wake: Bool = true) {
    let e = error as? LedgerError
    if e?.status == 401 { status.keyRefused = true }
    status.lastError = e?.description ?? error.localizedDescription
    publish()
    if wake, e?.mayBeAsleep ?? true, hostSeconds() - lastWakeAt > Self.wakeEvery {
      lastWakeAt = hostSeconds()
      let b = bare
      Task { try? await b.wake() }
    }
  }

  private func publish() { onStatus(status) }
}
