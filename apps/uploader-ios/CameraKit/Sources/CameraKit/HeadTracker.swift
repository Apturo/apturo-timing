import Foundation

/// A head found in one frame, in the picture's 0…1 coordinates.
public struct HeadPoint: Sendable, Equatable {
  public var x: Double
  public var y: Double
  /// About how wide the head is, as a fraction of the picture's width.
  public var size: Double
  /// 0…1.
  public var confidence: Double

  public init(x: Double, y: Double, size: Double, confidence: Double) {
    self.x = x
    self.y = y
    self.size = size
    self.confidence = confidence
  }
}

/// A head at a moment on the host clock.
public struct HeadSample: Sendable, Equatable {
  public var time: Double
  public var head: HeadPoint
  public init(time: Double, head: HeadPoint) {
    self.time = time
    self.head = head
  }
}

/// Works out when a moving point reached the line, between frames.
public enum CrossingSolver {
  public struct Solution: Sendable, Equatable {
    public var time: Double
    /// Picture widths per second in the direction of travel.
    public var speed: Double
    /// Samples the fit used.
    public var used: Int
    /// The bracketing samples: the last before the line and the first after.
    public var before: Int
    public var after: Int
  }

  /// `samples` in time order. Finds the first pair either side of the line in
  /// the direction of travel, fits a straight line through up to `perSide`
  /// samples on each side and returns where it meets the line. Falls back to
  /// straight interpolation between the two bracketing samples if the fit
  /// lands outside them.
  public static func solve(
    _ samples: [(time: Double, x: Double)], line: Double, direction: Direction,
    perSide: Int = 3, maxGap: Double = 0.2
  ) -> Solution? {
    guard samples.count >= 2 else { return nil }
    let u: [Double] = samples.map { direction.past($0.x, line: line) }
    var found: Int?
    for k in 0..<(samples.count - 1) {
      let gap: Double = samples[k + 1].time - samples[k].time
      if u[k] < 0 && u[k + 1] >= 0 && gap <= maxGap {
        found = k
        break
      }
    }
    guard let i = found else { return nil }
    let lo = max(0, i - perSide + 1)
    let hi = min(samples.count - 1, i + perSide)
    // Only use samples on the right side of the line for their half, so a head
    // that wavers back doesn't bend the fit.
    var idx: [Int] = []
    for k in lo...i where u[k] < 0 { idx.append(k) }
    for k in (i + 1)...hi where u[k] >= 0 { idx.append(k) }
    let t0 = samples[i].time
    let ts = idx.map { samples[$0].time - t0 }
    let us = idx.map { u[$0] }
    let n = Double(idx.count)
    let mt = ts.reduce(0, +) / n
    let mu = us.reduce(0, +) / n
    var sxy = 0.0, sxx = 0.0
    for k in 0..<idx.count {
      sxy += (ts[k] - mt) * (us[k] - mu)
      sxx += (ts[k] - mt) * (ts[k] - mt)
    }
    let ta = samples[i].time, tb = samples[i + 1].time
    let lerp = ta + (tb - ta) * (-u[i]) / (u[i + 1] - u[i])
    let lerpSpeed = (u[i + 1] - u[i]) / max(tb - ta, 1e-6)
    guard sxx > 0 else { return Solution(time: lerp, speed: lerpSpeed, used: 2, before: i, after: i + 1) }
    let slope = sxy / sxx
    guard slope > 0 else { return Solution(time: lerp, speed: lerpSpeed, used: 2, before: i, after: i + 1) }
    let t = t0 + mt - mu / slope
    if t < ta || t > tb { return Solution(time: lerp, speed: lerpSpeed, used: 2, before: i, after: i + 1) }
    return Solution(time: t, speed: slope, used: idx.count, before: i, after: i + 1)
  }
}

/// Follows heads from frame to frame and reports each one that crosses the line.
public final class HeadTracker {
  public struct Settings: Sendable {
    /// Heads smaller or larger than this (fraction of the picture's width) are ignored.
    public var minSize = 0.008
    public var maxSize = 0.35
    /// Slower than this (picture widths a second) isn't a competitor: someone standing on the line.
    public var minSpeed = 0.03
    /// A head must be seen at least this far before the line (fraction of the width), so
    /// someone standing on it and swaying isn't a crossing.
    public var minApproach = 0.015
    /// A track with nothing new for this long is finished.
    public var staleAfter = 0.35
    public init() {}
  }

  final class Track {
    var samples: [HeadSample] = []
    var reported = false
    var last: HeadSample { samples[samples.count - 1] }
    init(_ s: HeadSample) { samples = [s] }
  }

  public var settings = Settings()
  private(set) var tracks: [Track] = []

  public init() {}

  /// Heads found in one frame. Returns crossings now certain.
  public func add(time: Double, heads: [HeadPoint], setup: LineSetup) -> [DetectedCrossing] {
    var free = heads.filter { $0.size >= settings.minSize && $0.size <= settings.maxSize }
    // Each live track takes its nearest head, closest pairs first.
    var pairs: [(track: Int, head: Int, d: Double)] = []
    for (ti, tr) in tracks.enumerated() where time - tr.last.time <= settings.staleAfter && time > tr.last.time {
      for (hi, h) in free.enumerated() {
        let dx = h.x - tr.last.head.x, dy = h.y - tr.last.head.y
        let d = (dx * dx + dy * dy).squareRoot()
        if d <= max(0.06, 3 * tr.last.head.size) { pairs.append((ti, hi, d)) }
      }
    }
    pairs.sort { $0.d < $1.d }
    var usedTracks = Set<Int>(), usedHeads = Set<Int>()
    for p in pairs where !usedTracks.contains(p.track) && !usedHeads.contains(p.head) {
      tracks[p.track].samples.append(HeadSample(time: time, head: free[p.head]))
      usedTracks.insert(p.track)
      usedHeads.insert(p.head)
    }
    for hi in free.indices.reversed() where usedHeads.contains(hi) { free.remove(at: hi) }
    for h in free { tracks.append(Track(HeadSample(time: time, head: h))) }
    return collect(now: time, setup: setup)
  }

  /// Time passes with no frames looked at (nothing moving): finish stale tracks.
  public func tick(now: Double, setup: LineSetup) -> [DetectedCrossing] { collect(now: now, setup: setup) }

  private func collect(now: Double, setup: LineSetup) -> [DetectedCrossing] {
    var out: [DetectedCrossing] = []
    for tr in tracks where !tr.reported {
      let stale = now - tr.last.time > settings.staleAfter
      let past = tr.samples.filter { setup.direction.past($0.head.x, line: setup.lineX) >= 0 }.count
      // Two samples past the line, or one and nothing more coming.
      guard past >= 2 || (past >= 1 && stale) else { continue }
      guard let s = CrossingSolver.solve(tr.samples.map { ($0.time, $0.head.x) }, line: setup.lineX, direction: setup.direction)
      else { continue }
      tr.reported = true
      let earliest = tr.samples.map { setup.direction.past($0.head.x, line: setup.lineX) }.min() ?? 0
      guard earliest <= -settings.minApproach else { continue }
      let a = tr.samples[s.before].head, b = tr.samples[s.after].head
      let y = (a.y + b.y) / 2
      guard s.speed >= settings.minSpeed, setup.inZone(y: y) else { continue }
      let conf = tr.samples[max(0, s.before - 2)...min(tr.samples.count - 1, s.after + 2)].map(\.head.confidence)
      out.append(DetectedCrossing(
        time: s.time, method: .head, samples: s.used,
        confidence: conf.reduce(0, +) / Double(conf.count), speed: s.speed, y: y))
    }
    tracks.removeAll { now - $0.last.time > settings.staleAfter * 3 }
    return out
  }
}
