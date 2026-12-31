import AVFoundation
import CameraKit
import CoreImage
import os

/// Runs the camera and the detection.
///
/// Every frame goes through the motion check on the capture queue. While
/// something is moving near the line, frames are copied (at most about 40 a
/// second) and handed to Vision on its own queue, one at a time; its heads come
/// back to the capture queue for the detector. Each frame keeps the timestamp
/// the camera gave it, so however long Vision takes, the times are exact.
///
/// The interface is landscape, either way up. Landscape-right is the back camera's
/// own orientation; in the other one its frames are upside down. They aren't turned
/// over (at 120 a second that costs time): the motion check reads them with the line
/// turned over instead, and Vision is told which way up they are. Everything that
/// comes out is as seen on the screen, like the preview and the overlay.
final class CameraController: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
  struct Stats: Equatable {
    var fps: Double = 0
    /// The picture's width and height in pixels.
    var width = 0
    var height = 0
    var visionMs: Double = 0
    var awake = false
    /// Whether the phone finds heads often enough to time with its camera; nil while checking.
    var speed: HeadSpeed.Verdict?
    /// The usual time between looks for heads.
    var betweenLooksMs: Double?
  }

  let session = AVCaptureSession()
  private(set) var device: AVCaptureDevice?
  private let output = AVCaptureVideoDataOutput()
  private let captureQueue = DispatchQueue(label: "camera.capture", qos: .userInteractive)
  private let visionQueue = DispatchQueue(label: "camera.vision", qos: .userInitiated)
  private let configQueue = DispatchQueue(label: "camera.config")

  // Capture queue only.
  private let gate = MotionGate()
  private let detector = CrossingDetector()
  private let heads = HeadDetector()
  private let copier = PixelBufferCopier()
  private var recent: [(time: Double, buffer: CVPixelBuffer)] = []
  private var lastCopyAt = -Double.infinity
  private var frameTimes: [Double] = []
  private var lastStatsAt = 0.0
  private var visionBusy = false
  private var visionMs = 0.0
  private var speed = HeadSpeed()
  private static let copyEvery = 1.0 / 40

  private let shared = OSAllocatedUnfairLock(initialState: LineSetup())
  private let turned = OSAllocatedUnfairLock(initialState: false)

  override init() {
    super.init()
    // Heads are usually found within a few frames of the line; don't wait longer
    // than the copies of recent frames last.
    detector.headWait = 0.5
  }

  /// Called on the main queue.
  var onCrossing: ((DetectedCrossing, [(offsetMs: Double, buffer: CVPixelBuffer)]) -> Void)?
  /// Someone lost near the line, with no time.
  var onLost: ((LostHead, [(offsetMs: Double, buffer: CVPixelBuffer)]) -> Void)?
  var onHeads: (([HeadPoint]) -> Void)?
  var onStats: ((Stats) -> Void)?

  var isRunning: Bool { session.isRunning }

  /// Where to look. Safe from any thread.
  var setup: LineSetup {
    get { shared.withLock { $0 } }
    set { shared.withLock { $0 = newValue } }
  }

  /// The phone is in the landscape where the camera's frames are upside down. Safe from any thread.
  var upsideDown: Bool {
    get { turned.withLock { $0 } }
    set {
      let changed = turned.withLock { old in defer { old = newValue }; return old != newValue }
      if changed { captureQueue.async { self.recent.removeAll(); self.gate.reset(); self.detector.reset() } }
    }
  }

  // MARK: - Starting

  static func requestAccess() async -> Bool {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: return true
    case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video)
    default: return false
    }
  }

  /// Set up the back camera at `frameRate` (or the nearest it can do). Returns the rate it got.
  func configure(frameRate: Int) async -> Int {
    await withCheckedContinuation { cont in
      configQueue.async { cont.resume(returning: self.configureNow(frameRate: frameRate)) }
    }
  }

  private func configureNow(frameRate: Int) -> Int {
    guard let device = device ?? AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else { return 0 }
    self.device = device
    session.beginConfiguration()
    defer { session.commitConfiguration() }
    session.sessionPreset = .inputPriority
    if session.inputs.isEmpty, let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) {
      session.addInput(input)
    }
    if session.outputs.isEmpty, session.canAddOutput(output) {
      output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange]
      output.alwaysDiscardsLateVideoFrames = true
      output.setSampleBufferDelegate(self, queue: captureQueue)
      session.addOutput(output)
    }
    if let c = output.connection(with: .video), c.isVideoRotationAngleSupported(0) { c.videoRotationAngle = 0 }

    let (format, rate) = Self.bestFormat(device, frameRate: Double(frameRate))
    guard let format else { return 0 }
    do {
      try device.lockForConfiguration()
      device.activeFormat = format
      let d = CMTime(value: 1, timescale: CMTimeScale(rate))
      device.activeVideoMinFrameDuration = d
      device.activeVideoMaxFrameDuration = d
      if device.isSmoothAutoFocusSupported { device.isSmoothAutoFocusEnabled = false }
      device.unlockForConfiguration()
    } catch {
      return 0
    }
    captureQueue.async { self.gate.reset(); self.detector.reset(); self.speed.reset() }
    return Int(rate)
  }

  /// Measure how often the phone finds heads, from the start.
  func checkSpeed() { captureQueue.async { self.speed.reset() } }

  /// The smallest picture at least 1280 wide that films at the rate asked for, else the fastest there is.
  static func bestFormat(_ device: AVCaptureDevice, frameRate: Double) -> (AVCaptureDevice.Format?, Double) {
    let usable = device.formats.filter {
      CMFormatDescriptionGetMediaSubType($0.formatDescription) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        && CMVideoFormatDescriptionGetDimensions($0.formatDescription).width >= 1280
        && CMVideoFormatDescriptionGetDimensions($0.formatDescription).width <= 1920
    }
    func maxRate(_ f: AVCaptureDevice.Format) -> Double { f.videoSupportedFrameRateRanges.map(\.maxFrameRate).max() ?? 0 }
    func width(_ f: AVCaptureDevice.Format) -> Int32 { CMVideoFormatDescriptionGetDimensions(f.formatDescription).width }
    if let f = usable.filter({ maxRate($0) >= frameRate }).min(by: { width($0) < width($1) }) { return (f, frameRate) }
    guard let fastest = usable.max(by: { maxRate($0) < maxRate($1) }) else { return (nil, 0) }
    return (fastest, min(frameRate, maxRate(fastest)))
  }

  /// Frame rates this camera can do, of 60, 120 and 240.
  func supportedRates() -> [Int] {
    guard let device = device ?? AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else { return [60] }
    return [60, 120, 240].filter { Self.bestFormat(device, frameRate: Double($0)).1 >= Double($0) }
  }

  func start() { configQueue.async { if !self.session.isRunning { self.session.startRunning() } } }
  func stop() { configQueue.async { if self.session.isRunning { self.session.stopRunning() } } }

  // MARK: - Locking

  /// Focus on the line, fix exposure with a fast shutter, fix white balance. Then the picture stays the same while timing.
  func lock() {
    configQueue.async {
      guard let d = self.device, (try? d.lockForConfiguration()) != nil else { return }
      let s = self.setup
      // Points of interest are in the camera's own coordinates.
      let seen = self.upsideDown ? s.upsideDown : s
      let point = CGPoint(x: seen.lineX, y: (seen.zoneTop + seen.zoneBottom) / 2)
      if d.isFocusPointOfInterestSupported, d.isFocusModeSupported(.autoFocus) {
        d.focusPointOfInterest = point
        d.focusMode = .autoFocus
      }
      if d.isExposurePointOfInterestSupported, d.isExposureModeSupported(.autoExpose) {
        d.exposurePointOfInterest = point
        d.exposureMode = .autoExpose
      }
      d.unlockForConfiguration()
      // Give focus and exposure a moment to settle on the line, then hold them.
      self.configQueue.asyncAfter(deadline: .now() + 0.8) { self.holdSettings() }
    }
  }

  private func holdSettings() {
    guard let d = device, (try? d.lockForConfiguration()) != nil else { return }
    defer { d.unlockForConfiguration() }
    if d.isFocusModeSupported(.locked) { d.focusMode = .locked }
    if d.isWhiteBalanceModeSupported(.locked) { d.whiteBalanceMode = .locked }
    if d.isExposureModeSupported(.custom) {
      // 1/1000 s (or as short as the format allows), with ISO raised to keep the same brightness.
      let f = d.activeFormat
      let now = d.exposureDuration.seconds
      var target = max(1.0 / 1000, f.minExposureDuration.seconds)
      target = min(target, now)
      let iso = min(max(d.iso * Float(now / target), f.minISO), f.maxISO)
      d.setExposureModeCustom(duration: CMTime(seconds: target, preferredTimescale: 1_000_000), iso: iso, completionHandler: nil)
    }
    captureQueue.async { self.gate.reset(); self.detector.reset() }
  }

  /// Back to automatic focus and exposure, for lining up.
  func unlock() {
    configQueue.async {
      guard let d = self.device, (try? d.lockForConfiguration()) != nil else { return }
      if d.isFocusModeSupported(.continuousAutoFocus) { d.focusMode = .continuousAutoFocus }
      if d.isExposureModeSupported(.continuousAutoExposure) { d.exposureMode = .continuousAutoExposure }
      if d.isWhiteBalanceModeSupported(.continuousAutoWhiteBalance) { d.whiteBalanceMode = .continuousAutoWhiteBalance }
      d.unlockForConfiguration()
    }
  }

  // MARK: - Frames

  func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
    guard let pb = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
    let host = CMClockGetHostTimeClock()
    let t = CMSyncConvertTime(pts, from: session.synchronizationClock ?? host, to: host).seconds
    let setup = self.setup, upsideDown = self.upsideDown
    if detector.setup != setup { detector.setup = setup }

    CVPixelBufferLockBaseAddress(pb, .readOnly)
    var m: MotionSample? = CVPixelBufferGetBaseAddressOfPlane(pb, 0).map { base in
      gate.process(
        time: t, luma: base.assumingMemoryBound(to: UInt8.self),
        width: CVPixelBufferGetWidthOfPlane(pb, 0), height: CVPixelBufferGetHeightOfPlane(pb, 0),
        bytesPerRow: CVPixelBufferGetBytesPerRowOfPlane(pb, 0), setup: upsideDown ? setup.upsideDown : setup)
    }
    CVPixelBufferUnlockBaseAddress(pb, .readOnly)
    if upsideDown, let y = m?.lineY { m?.lineY = 1 - y }
    if let m { deliver(detector.feedMotion(m)) }

    if setup.mode.usesHeads { speed.frame(t) }
    // While the phone's speed is being checked, look all the time, whether or not anything moves.
    let awake = detector.isAwake(at: t) || (setup.mode.usesHeads && speed.checking)
    if awake, t - lastCopyAt >= Self.copyEvery, let copy = copier.copy(pb) {
      lastCopyAt = t
      recent.append((t, copy))
      keepRecent(t)
      if setup.mode.usesHeads && !visionBusy { look(at: copy, time: t, setup: setup, upsideDown: upsideDown) }
    }
    stats(t, pb, awake: awake)
  }

  /// Copies from the last 1.4 s, for the pictures either side of a crossing: an estimated one is
  /// reported up to about 1.2 s late. Only every other one after 0.7 s, to save memory.
  private func keepRecent(_ t: Double) {
    var kept = -Double.infinity
    recent.removeAll { f in
      if t - f.time > 1.4 { return true }
      if t - f.time > 0.7, f.time - kept < 0.045 { return true }
      kept = f.time
      return false
    }
  }

  private func look(at buffer: CVPixelBuffer, time: Double, setup: LineSetup, upsideDown: Bool) {
    visionBusy = true
    let started = hostSeconds()
    visionQueue.async {
      let (found, wasted) = self.heads.detect(in: buffer, setup: setup, upsideDown: upsideDown)
      self.captureQueue.async {
        self.visionBusy = false
        let busy = hostSeconds() - started - wasted
        self.visionMs = busy * 1000
        // The next look starts with the next copied frame.
        self.speed.look(busy: busy, wait: max(Self.copyEvery, 1 / Double(max(1, self.frameTimes.count))))
        guard upsideDown == self.upsideDown else { return }  // turned over since
        self.deliver(self.detector.feedHeads(time: time, heads: found))
      }
      DispatchQueue.main.async { self.onHeads?(found) }
    }
  }

  private func deliver(_ crossings: [DetectedCrossing]) {
    for c in crossings {
      let frames = pictures(around: c.time)
      DispatchQueue.main.async { self.onCrossing?(c, frames) }
    }
    for l in detector.takeLost() {
      let frames = pictures(around: l.time)
      DispatchQueue.main.async { self.onLost?(l, frames) }
    }
  }

  /// The copied frames nearest before and after a moment.
  private func pictures(around t: Double) -> [(offsetMs: Double, buffer: CVPixelBuffer)] {
    [recent.last { $0.time <= t }, recent.first { $0.time > t }].compactMap { $0 }.map { (offsetMs: ($0.time - t) * 1000, buffer: $0.buffer) }
  }

  private func stats(_ t: Double, _ pb: CVPixelBuffer, awake: Bool) {
    frameTimes.append(t)
    frameTimes.removeAll { t - $0 > 1 }
    guard t - lastStatsAt > 0.5 else { return }
    lastStatsAt = t
    if !awake { onHeadsClear() }
    let s = Stats(
      fps: Double(frameTimes.count),
      width: CVPixelBufferGetWidth(pb), height: CVPixelBufferGetHeight(pb),
      visionMs: visionMs, awake: awake,
      speed: speed.verdict, betweenLooksMs: speed.betweenLooks.map { $0 * 1000 })
    DispatchQueue.main.async { self.onStats?(s) }
  }

  private func onHeadsClear() { DispatchQueue.main.async { self.onHeads?([]) } }
}

/// Copies camera frames into buffers of our own, so the camera's small pool of
/// buffers is never held up while Vision works or pictures are saved.
final class PixelBufferCopier {
  private var pool: CVPixelBufferPool?
  private var poolKey = ""

  func copy(_ src: CVPixelBuffer) -> CVPixelBuffer? {
    let w = CVPixelBufferGetWidth(src), h = CVPixelBufferGetHeight(src)
    let fmt = CVPixelBufferGetPixelFormatType(src)
    let key = "\(w)x\(h)/\(fmt)"
    if key != poolKey {
      poolKey = key
      let attrs: [String: Any] = [
        kCVPixelBufferPixelFormatTypeKey as String: fmt,
        kCVPixelBufferWidthKey as String: w,
        kCVPixelBufferHeightKey as String: h,
        kCVPixelBufferIOSurfacePropertiesKey as String: [:],
      ]
      CVPixelBufferPoolCreate(nil, [kCVPixelBufferPoolMinimumBufferCountKey as String: 8] as CFDictionary, attrs as CFDictionary, &pool)
    }
    guard let pool else { return nil }
    var out: CVPixelBuffer?
    guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &out) == kCVReturnSuccess, let dst = out else { return nil }
    CVPixelBufferLockBaseAddress(src, .readOnly)
    CVPixelBufferLockBaseAddress(dst, [])
    defer {
      CVPixelBufferUnlockBaseAddress(dst, [])
      CVPixelBufferUnlockBaseAddress(src, .readOnly)
    }
    for plane in 0..<CVPixelBufferGetPlaneCount(src) {
      guard let s = CVPixelBufferGetBaseAddressOfPlane(src, plane), let d = CVPixelBufferGetBaseAddressOfPlane(dst, plane) else { return nil }
      let sRow = CVPixelBufferGetBytesPerRowOfPlane(src, plane), dRow = CVPixelBufferGetBytesPerRowOfPlane(dst, plane)
      let rows = CVPixelBufferGetHeightOfPlane(src, plane)
      if sRow == dRow {
        memcpy(d, s, sRow * rows)
      } else {
        for r in 0..<rows { memcpy(d + r * dRow, s + r * sRow, min(sRow, dRow)) }
      }
    }
    CVBufferPropagateAttachments(src, dst)
    return dst
  }
}

/// Saves crossing pictures as small JPEGs, off the main thread.
enum FrameWriter {
  private static let context = CIContext()
  private static let queue = DispatchQueue(label: "camera.frames", qos: .utility)

  static func save(_ frames: [(offsetMs: Double, buffer: CVPixelBuffer)], id: String, upsideDown: Bool, done: @escaping ([CrossingRecord.Frame]) -> Void) {
    queue.async {
      var out: [CrossingRecord.Frame] = []
      for (i, f) in frames.enumerated() {
        let image = CIImage(cvPixelBuffer: f.buffer).oriented(upsideDown ? .down : .up).transformed(by: CGAffineTransform(scaleX: 0.5, y: 0.5))
        let name = "\(id)-\(i + 1).jpg"
        guard let data = context.jpegRepresentation(
          of: image, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
          options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.7]) else { continue }
        do {
          try data.write(to: LocalFiles.frames.appending(path: name))
          out.append(CrossingRecord.Frame(file: name, offsetMs: f.offsetMs))
        } catch { continue }
      }
      DispatchQueue.main.async { done(out) }
    }
  }
}
