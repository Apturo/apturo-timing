import Foundation

/// The usual level of a noisy measurement (water, leaves, light), learnt while
/// nothing is happening, so a threshold can sit just above it.
struct Baseline {
  var mean = 0.0
  var dev = 0.01
  var seeded = false
  let minRise: Double
  let k: Double

  init(minRise: Double, k: Double) {
    self.minRise = minRise
    self.k = k
  }

  var threshold: Double { mean + max(minRise, k * dev) }

  mutating func learn(_ x: Double) {
    if !seeded {
      mean = x
      seeded = true
      return
    }
    // Learn only from quiet frames, so a passing competitor doesn't raise the bar.
    guard x < threshold else { return }
    mean += (x - mean) * 0.02
    dev += (abs(x - mean) - dev) * 0.02
  }
}

/// Turns motion samples and heads into crossings, one at a time, in the order
/// the frames were taken. Not thread-safe: use it from one queue.
public final class CrossingDetector {
  public var setup: LineSetup {
    didSet { if oldValue != setup { reset() } }
  }
  public let tracker = HeadTracker()
  /// How long after the band last moved to keep looking for heads, seconds.
  public var wakeFor = 0.7
  /// In `headOrMotion`, how long to wait for a head before using the motion time.
  public var headWait = 1.0

  private var band = Baseline(minRise: 0.015, k: 4)
  private var line = Baseline(minRise: 0.06, k: 5)
  private var up = Baseline(minRise: 0.04, k: 4)
  private var down = Baseline(minRise: 0.04, k: 4)
  private var last: MotionSample?
  private var lineArmed = true
  private var quietFrames = 0
  private var upRiseAt: Double?
  private var downRiseAt: Double?
  private var wakeUntil = -Double.infinity
  private var lastEmitted = -Double.infinity
  private var pending: DetectedCrossing?
  private var headTimes: [Double] = []
  /// When something was on the line, and just past it, over the last few seconds.
  private var onLine: [Double] = []
  private var pastLine: [Double] = []

  public init(setup: LineSetup = LineSetup()) {
    self.setup = setup
  }

  public func reset() {
    band = Baseline(minRise: 0.015, k: 4)
    line = Baseline(minRise: 0.06, k: 5)
    up = Baseline(minRise: 0.04, k: 4)
    down = Baseline(minRise: 0.04, k: 4)
    last = nil
    lineArmed = true
    quietFrames = 0
    upRiseAt = nil
    downRiseAt = nil
    wakeUntil = -.infinity
    pending = nil
    headTimes = []
    onLine = []
    pastLine = []
    tracker.reset()
  }

  /// People lost near the line with no time, since this was last asked.
  public func takeLost() -> [LostHead] { tracker.takeLost() }

  /// Whether something is moving near the line, so heads are worth looking for at `time`.
  public func isAwake(at time: Double) -> Bool { time <= wakeUntil }

  /// The motion check's result for one frame.
  public func feedMotion(_ m: MotionSample) -> [DetectedCrossing] {
    var out: [DetectedCrossing] = []
    if m.band > band.threshold { wakeUntil = m.time + wakeFor }
    if m.upstream > up.threshold, upRiseAt.map({ m.time - $0 > 1.5 }) ?? true { upRiseAt = m.time }
    if m.downstream > down.threshold, downRiseAt.map({ m.time - $0 > 1.5 }) ?? true { downRiseAt = m.time }

    let thr = line.threshold
    if m.line > thr { onLine.append(m.time) }
    if m.downstream > down.threshold { pastLine.append(m.time) }
    onLine.removeAll { m.time - $0 > 4 }
    pastLine.removeAll { m.time - $0 > 4 }
    if let prev = last, lineArmed, m.line > thr, prev.line <= thr {
      let frac = (thr - prev.line) / max(m.line - prev.line, 1e-9)
      let t = prev.time + (m.time - prev.time) * frac
      lineArmed = false
      quietFrames = 0
      if rightWay(at: t), setup.mode.usesMotion {
        let c = DetectedCrossing(
          time: t, method: .motion, samples: 2, confidence: min(1, (m.line - line.mean) / max(0.3, thr)),
          speed: 0, y: m.lineY ?? (setup.zoneTop + setup.zoneBottom) / 2)
        if setup.mode == .motion { out += emit(c) } else if pending == nil { pending = c }
      }
    }
    if !lineArmed {
      quietFrames = m.line < line.mean + (thr - line.mean) / 2 ? quietFrames + 1 : 0
      if quietFrames >= 3 { lineArmed = true }
    }
    band.learn(m.band)
    line.learn(m.line)
    up.learn(m.upstream)
    down.learn(m.downstream)
    last = m
    out += tracker.tick(now: m.time, setup: setup, crossed: wentThrough).flatMap(headCrossing)
    out += flush(now: m.time)
    return out
  }

  /// Heads found in the frame taken at `time`.
  public func feedHeads(time: Double, heads: [HeadPoint]) -> [DetectedCrossing] {
    guard setup.mode.usesHeads else { return [] }
    return tracker.add(time: time, heads: heads, setup: setup, crossed: wentThrough).flatMap(headCrossing) + flush(now: time)
  }

  /// Something moved through the line in the direction of travel: the area just before it changed first.
  private func rightWay(at t: Double) -> Bool {
    guard let u = upRiseAt, t - u <= 1.5, u <= t + 0.05 else { return false }
    if let d = downRiseAt, t - d <= 1.5, d < u - 0.02 { return false }
    return true
  }

  /// Whether the picture shows something on the line at about `t`, and then past it: a head that
  /// was lost can only be given an estimated time if it does.
  private func wentThrough(at t: Double) -> Bool {
    onLine.contains { abs($0 - t) <= 0.2 } && pastLine.contains { $0 >= t - 0.1 && $0 <= t + 0.6 }
  }

  private func headCrossing(_ c: DetectedCrossing) -> [DetectedCrossing] {
    headTimes.append(c.time)
    headTimes.removeAll { c.time - $0 > 10 }
    if let p = pending, abs(p.time - c.time) <= 0.6 { pending = nil }
    return emit(c)
  }

  private func flush(now: Double) -> [DetectedCrossing] {
    guard let p = pending, now - p.time > headWait else { return [] }
    pending = nil
    // A head crossing near it already counted.
    if headTimes.contains(where: { abs($0 - p.time) <= 0.6 }) { return [] }
    return emit(p)
  }

  private func emit(_ c: DetectedCrossing) -> [DetectedCrossing] {
    guard c.time - lastEmitted >= setup.refractory else { return [] }
    lastEmitted = c.time
    return [c]
  }
}
