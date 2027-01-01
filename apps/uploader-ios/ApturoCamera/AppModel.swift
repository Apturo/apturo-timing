import AVFoundation
import CameraKit
import CoreMotion
import Observation
import UIKit
import os

/// The app's state: settings, the camera, the uploader and the list of times.
@MainActor @Observable
final class AppModel {
  static let software = "apturo-camera \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev")"

  var settings = AppSettings.load() {
    didSet {
      guard settings != oldValue else { return }
      settings.save()
      camera.setup = settings.setup
    }
  }
  /// How this phone times, chosen on the opening screen each time the app starts (nil = not yet).
  private(set) var mode: TimingMode?
  var status = UploaderStatus()
  var crossings: [CrossingRecord] = LocalFiles.pruned(LocalFiles.loadCrossings())
  /// People the camera lost near the line today, with no time: worth checking against the race sheet.
  var lost: [CrossingRecord] = LocalFiles.pruned(LocalFiles.loadCrossings(LocalFiles.lostFile))
  /// Ids the ledger has stored.
  var delivered: Set<String> = []
  /// Recording: the line is fixed and crossings (and Tap) record times. Otherwise lining up.
  var recording = false
  var cameraAllowed: Bool?
  var cameraRate = 0
  var supportedRates: [Int] = [60, 120]
  var stats = CameraController.Stats()
  var heads: [HeadPoint] = []
  /// The line flashes for a moment when a time is recorded.
  var flashing = false
  /// Degrees the phone leans left or right (0 = level), when known.
  var tilt: Double?
  var thermal = ProcessInfo.processInfo.thermalState
  var dimmed = false

  let camera = CameraController()
  private var uploader: Uploader?
  private let motion = CMMotionManager()
  private var savedBrightness: CGFloat?
  private var deviceNumber = UserDefaults.standard.integer(forKey: "deviceNumber")
  private let haptic = UIImpactFeedbackGenerator(style: .medium)
  private let beeper = Beeper()
  private var tapGuard = TapGuard()
  /// Tap only: the phone itself is the device, so the ledger hears it's connected without the camera.
  private let tapOnly = OSAllocatedUnfairLock(initialState: false)

  init() {
    camera.setup = settings.setup
    LocalFiles.deletePictures(notIn: crossings + lost)
    camera.onCrossing = { [weak self] c, frames in self?.recordCrossing(c, frames: frames) }
    camera.onLost = { [weak self] l, frames in self?.recordLost(l, frames: frames) }
    camera.onHeads = { [weak self] h in
      guard let self, self.settings.showDetections else { return }
      self.heads = h
    }
    camera.onStats = { [weak self] s in
      guard let self else { return }
      self.stats = s
      // Remembered for the opening screen. Not while recording: a phone that got hot may be fine next time.
      if let v = s.speed, !self.recording, self.settings.cameraTooSlow != (v == .tooSlow) { self.settings.cameraTooSlow = v == .tooSlow }
    }
    NotificationCenter.default.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { self?.thermalChanged() }
    }
    if settings.connected { connect() }
  }

  // MARK: - Mode

  /// Camera + Tap or Tap only, from the opening screen. nil goes back to it.
  func choose(_ m: TimingMode?) {
    if m != .camera {
      setRecording(false)
      stopCamera()
    }
    mode = m
    if let m { settings.lastMode = m }
    tapOnly.withLock { $0 = m == .tap }
    Orientation.allow(Orientation.mask(for: m))
    // Tap only keeps the screen on, like the camera does: a backup timer mustn't find it locked.
    if m == .tap { UIApplication.shared.isIdleTimerDisabled = true }
  }

  // MARK: - Ledger

  /// Start (or restart) the uploader for the ledger in the settings.
  func connect() {
    let old = uploader
    Task { await old?.stop() }
    guard let url = URL(string: settings.ledgerURL) else { return }
    let tapping = (mode ?? settings.lastMode) == .tap
    let s = UploaderSettings(
      ledgerURL: url, name: settings.name, device: (tapping ? "iPhone (" : "iPhone camera (") + deviceModel() + ")", software: Self.software)
    do {
      let up = try Uploader(
        settings: s, queueDir: LocalFiles.queue(for: settings.ledgerURL), keyStore: KeychainKeyStore(ledger: settings.ledgerURL),
        onStatus: { [weak self] st in Task { @MainActor in self?.status = st } },
        onDelivered: { [weak self] r in Task { @MainActor in self?.markDelivered(r) } })
      uploader = up
      let cam = camera
      let tapOnly = tapOnly
      Task {
        await up.setDeviceConnected { tapOnly.withLock { $0 } || cam.isRunning }
        await up.start()
      }
    } catch {
      status.lastError = "Can't open the queue: \(error.localizedDescription)"
    }
  }

  /// Use another ledger: forget this one's key. Times not yet delivered stay in its queue.
  func forgetLedger() {
    KeychainKeyStore(ledger: settings.ledgerURL).clear()
    let old = uploader
    Task { await old?.stop() }
    uploader = nil
    status = UploaderStatus()
    settings.connected = false
  }

  private func markDelivered(_ r: [String: PostStatus]) {
    for (id, s) in r where s != .conflict { delivered.insert(id) }
    var changed = false
    for i in crossings.indices where crossings[i].delivered != true && delivered.contains(crossings[i].id) {
      crossings[i].delivered = true
      changed = true
    }
    if changed { LocalFiles.saveCrossings(crossings) }
  }

  func isDelivered(_ r: CrossingRecord) -> Bool { r.delivered == true || delivered.contains(r.id) }

  // MARK: - Camera

  func startCamera() async {
    if cameraAllowed == nil { cameraAllowed = await CameraController.requestAccess() }
    guard cameraAllowed == true else { return }
    stats.speed = nil
    cameraRate = await camera.configure(frameRate: effectiveRate)
    supportedRates = camera.supportedRates()
    guard mode == .camera else { return }   // changed mode while the camera was getting ready
    camera.start()
    if recording { camera.lock() }
    startLevel()
    UIApplication.shared.isIdleTimerDisabled = true
  }

  func stopCamera() {
    camera.stop()
    motion.stopDeviceMotionUpdates()
    UIApplication.shared.isIdleTimerDisabled = mode == .tap
    undim()
  }

  /// The rate asked for, or 60 while the phone is hot.
  private var effectiveRate: Int {
    thermal == .serious || thermal == .critical ? min(60, settings.frameRate) : settings.frameRate
  }

  func applyFrameRate() {
    Task { cameraRate = await camera.configure(frameRate: effectiveRate) }
  }

  private func thermalChanged() {
    let was = thermal
    thermal = ProcessInfo.processInfo.thermalState
    let hot: (ProcessInfo.ThermalState) -> Bool = { $0 == .serious || $0 == .critical }
    if hot(was) != hot(thermal) { applyFrameRate() }
  }

  /// Below the minimum: this phone can't time with its camera, only by tapping.
  var tooSlow: Bool { stats.speed == .tooSlow }
  /// Still measuring how fast it finds heads (a second or two after the camera starts).
  var checkingSpeed: Bool { stats.fps > 0 && stats.speed == nil }

  /// Measure the phone's speed again, for example once it has cooled down.
  func checkSpeed() {
    stats.speed = nil
    stats.betweenLooksMs = nil
    camera.checkSpeed()
  }

  /// Record, unless the camera couldn't time anyone. Stop always works, and a phone that slows down
  /// while recording carries on: Tap still counts.
  func setRecording(_ on: Bool) {
    if on && (tooSlow || checkingSpeed) { return }
    // The line is only right this way up, so the screen doesn't turn until Stop.
    if on != recording, mode == .camera {
      Orientation.allow(on ? (camera.upsideDown ? .landscapeLeft : .landscapeRight) : Orientation.mask(for: .camera))
    }
    recording = on
    if on { camera.lock() } else { camera.unlock(); undim() }
  }

  private func startLevel() {
    guard motion.isDeviceMotionAvailable, !motion.isDeviceMotionActive else { return }
    motion.deviceMotionUpdateInterval = 0.1
    motion.startDeviceMotionUpdates(to: .main) { [weak self] m, _ in
      guard let g = m?.gravity else { return }
      // Landscape with the camera on the left: level when gravity points along the phone's -x.
      // Turned over, along its +x.
      MainActor.assumeIsolated {
        guard let self else { return }
        let way: Double = self.camera.upsideDown ? -1 : 1
        self.tilt = atan2(way * g.y, -way * g.x) * 180 / .pi
      }
    }
  }

  /// Dim the screen while timing, to save the battery. The camera keeps going.
  func dim() {
    guard !dimmed else { return }
    savedBrightness = UIScreen.main.brightness
    UIScreen.main.brightness = 0.05
    dimmed = true
  }

  func undim() {
    guard dimmed else { return }
    if let b = savedBrightness { UIScreen.main.brightness = b }
    dimmed = false
  }

  // MARK: - Times

  private func recordCrossing(_ c: DetectedCrossing, frames: [(offsetMs: Double, buffer: CVPixelBuffer)]) {
    guard recording else { return }   // lining up: nothing counts yet
    let id = UUID().uuidString.lowercased()
    let upsideDown = camera.upsideDown
    Task {
      await record(
        id: id, host: c.time, channel: CameraChannel.line, 
        flags: [CameraFlag.camera] + (c.estimate == nil ? [] : [CameraFlag.estimated]), raw: c.raw,
        kind: .head, lineX: settings.setup.lineX, estimated: c.estimate != nil)
      if !frames.isEmpty {
        FrameWriter.save(frames, id: id, upsideDown: upsideDown) { saved in
          guard let i = self.crossings.firstIndex(where: { $0.id == id }) else { return }
          self.crossings[i].frames = saved
          LocalFiles.saveCrossings(self.crossings)
        }
      }
    }
  }

  /// Someone was lost from sight near the line and there's no time for them. Nothing is sent.
  private func recordLost(_ l: LostHead, frames: [(offsetMs: Double, buffer: CVPixelBuffer)]) {
    guard recording else { return }
    let id = UUID().uuidString.lowercased(), lineX = settings.setup.lineX
    let upsideDown = camera.upsideDown
    Task {
      let (seconds, synced) = await uploader?.ledgerSeconds(atHost: l.time) ?? (phoneWallSeconds(atHost: l.time), false)
      let raw = String(format: "lost %@ d=%.2f n=%d y=%.2f", l.reason.rawValue, l.distance, l.samples, l.y)
      lost.insert(CrossingRecord(id: id, kind: .lost, deviceTime: timeOfDay(seconds), recordedAt: Date(), raw: raw, synced: synced, lineX: lineX), at: 0)
      lost = Array(lost.prefix(200))
      LocalFiles.saveCrossings(lost, to: LocalFiles.lostFile)
      if !frames.isEmpty {
        FrameWriter.save(frames, id: id, upsideDown: upsideDown) { saved in
          guard let i = self.lost.firstIndex(where: { $0.id == id }) else { return }
          self.lost[i].frames = saved
          LocalFiles.saveCrossings(self.lost, to: LocalFiles.lostFile)
        }
      }
    }
  }

  /// The Tap button, at the moment the finger touched it (host clock). With the camera it's for
  /// a crossing the camera missed, and only counts while recording; in Tap only it always counts.
  func tap(at host: Double = hostSeconds()) {
    guard mode == .tap || recording, tapGuard.accept(host) else { return }
    Task { await record(id: UUID().uuidString.lowercased(), host: host, channel: CameraChannel.tap, flags: [CameraFlag.manual], raw: "tap", kind: .tap) }
  }

  /// Send a test impulse through the queue to the ledger. It never goes on a race sheet.
  func sendTest() {
    let host = hostSeconds()
    Task { await record(id: UUID().uuidString.lowercased(), host: host, channel: CameraChannel.test, flags: [CameraFlag.test], raw: "test", kind: .test) }
  }

  /// The simulator: a real time on `channel`, as if the device had fired it. Works without the
  /// camera or Record, and goes on race sheets like any other time (flag `simulated`).
  func simulate(_ channel: String) {
    guard SimButton.isChannel(channel) else { return }
    let host = hostSeconds()
    Task { await record(id: UUID().uuidString.lowercased(), host: host, channel: channel, flags: [CameraFlag.simulated], raw: "simulator", kind: .simulated) }
  }

  /// The newest simulated time on a channel, to show under its button.
  func lastSimulated(_ channel: String) -> CrossingRecord? {
    crossings.first { $0.kind == .simulated && $0.channel == channel }
  }

  private func record(id: String, host: Double, channel: String, flags: [String], raw: String, kind: CrossingRecord.Kind, lineX: Double? = nil, estimated: Bool = false) async {
    let (seconds, synced) = await uploader?.ledgerSeconds(atHost: host) ?? (phoneWallSeconds(atHost: host), false)
    let time = timeOfDay(seconds)
    var number: Int?
    if kind != .test {
      deviceNumber += 1
      UserDefaults.standard.set(deviceNumber, forKey: "deviceNumber")
      number = deviceNumber
    }
    let impulse = ImpulseInput(
      id: id, channel: channel, deviceTime: time, deviceNumber: number,
      flags: flags + (synced ? [] : [CameraFlag.unsynced]), raw: raw, deviceReceivedAt: isoTime(Date()))
    do {
      try await uploader?.enqueue(impulse)
    } catch {
      status.lastError = "Couldn't save a time: \(error.localizedDescription)"
    }
    crossings.insert(CrossingRecord(id: id, kind: kind, deviceTime: time, recordedAt: Date(), raw: raw, synced: synced, channel: kind == .simulated ? channel : nil, estimated: estimated ? true : nil, lineX: lineX, delivered: delivered.contains(id)), at: 0)
    LocalFiles.saveCrossings(crossings)
    flashing = true
    Task {
      try? await Task.sleep(for: .milliseconds(400))
      flashing = false
    }
    if settings.feedback {
      haptic.impactOccurred()
      beeper.beep()
    }
  }

  func deleteAllPictures() {
    crossings = LocalFiles.deleteAllFrames(crossings)
    lost = LocalFiles.deleteAllFrames(lost)
    LocalFiles.saveCrossings(crossings)
    LocalFiles.saveCrossings(lost, to: LocalFiles.lostFile)
  }

  func clearList() {
    crossings = LocalFiles.deleteAllFrames([])
    lost = []
    LocalFiles.saveCrossings(crossings)
    LocalFiles.saveCrossings(lost, to: LocalFiles.lostFile)
  }
}
