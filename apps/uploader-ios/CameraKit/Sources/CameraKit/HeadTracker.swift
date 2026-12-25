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
    perSide: Int = 3, maxGap: Double = HeadTracker.Settings().joinWithin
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

/// A straight line through where something was, over time.
struct Motion {
  /// Picture widths a second.
  var speed: Double
  /// Where it was at `at`.
  var position: Double
  var at: Double
  /// How far the points typically sit from the line.
  var wobble: Double

  func position(at t: Double) -> Double { position + speed * (t - at) }

  init?(_ points: [(time: Double, u: Double)]) {
    guard points.count >= 2 else { return nil }
    let n = Double(points.count)
    let mt = points.map(\.time).reduce(0, +) / n, mu = points.map(\.u).reduce(0, +) / n
    var sxy = 0.0, sxx = 0.0
    for p in points {
      sxy += (p.time - mt) * (p.u - mu)
      sxx += (p.time - mt) * (p.time - mt)
    }
    guard sxx > 0 else { return nil }
    let slope = sxy / sxx
    speed = slope
    position = mu
    at = mt
    wobble = (points.map { p in
      let e = p.u - (mu + slope * (p.time - mt))
      return e * e
    }.reduce(0, +) / n).squareRoot()
  }
}

/// Follows heads from frame to frame and reports each one that crosses the line. Heads drop out
/// of sight for a moment (a paddle, spray, a turned face), often right at the line, so it expects
/// each head to carry on as it was going, and can estimate when one it lost reached the line.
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
    /// A head out of sight for longer than this isn't joined up with one seen later.
    public var joinWithin = 0.5
    /// Out of sight at the line for longer than this, and the time is an estimate.
    public var solidGap = 0.2
    /// A head seen only once may move this fast (picture widths a second) to the next look.
    public var maxFirstSpeed = 1.0

    /// Lost before the line: how long to wait for it to come back before estimating.
    public var lostAfter = 0.6
    /// Only estimate if it should have reached the line within this long of being lost.
    public var maxAhead = 0.4
    /// Looks at the head needed to tell its speed, over at least this long.
    public var minLooks = 3
    public var minLookTime = 0.08
    /// Slower than this, small errors in position make an estimate too rough.
    public var minEstimateSpeed = 0.06
    /// Lost no further than this before the line, it's worth saying someone was missed.
    public var nearLine = 0.15
    public init() {}
  }

  final class Track {
    var samples: [HeadSample] = []
    /// Nothing more to work out: it crossed, or was given up on.
    var done = false
    var last: HeadSample { samples[samples.count - 1] }
    init(_ s: HeadSample) { samples = [s] }

    /// The samples from the last `within` seconds.
    func recent(_ within: Double) -> [HeadSample] {
      let from = last.time - within
      return Array(samples.drop { $0.time < from })
    }
  }

  public var settings = Settings()
  private(set) var tracks: [Track] = []
  /// The newest frame heads were looked for in.
  private var lookedAt = -Double.infinity
  /// People lost near the line since this was last read.
  private var lost: [LostHead] = []

  public init() {}

  public func reset() {
    tracks = []
    lost = []
    lookedAt = -.infinity
  }

  /// People lost near the line with no time, since this was last asked.
  public func takeLost() -> [LostHead] {
    defer { lost = [] }
    return lost
  }

  /// Heads found in one frame. Returns crossings now certain. `crossed` says whether something
  /// went through the line at about a time (see `CrossingDetector`).
  public func add(time: Double, heads: [HeadPoint], setup: LineSetup, crossed: (Double) -> Bool = { _ in true }) -> [DetectedCrossing] {
    lookedAt = max(lookedAt, time)
    var free = heads.filter { $0.size >= settings.minSize && $0.size <= settings.maxSize }
    // Each live track takes its nearest head, closest pairs first.
    var pairs: [(track: Int, head: Int, d: Double)] = []
    for (ti, tr) in tracks.enumerated() where time - tr.last.time <= settings.joinWithin && time > tr.last.time {
      for (hi, h) in free.enumerated() {
        if let d = distance(from: tr, to: h, at: time, setup: setup) { pairs.append((ti, hi, d)) }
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
    return collect(now: time, setup: setup, crossed: crossed)
  }

  /// Time passes with no frames looked at (nothing moving): finish stale tracks.
  public func tick(now: Double, setup: LineSetup, crossed: (Double) -> Bool = { _ in true }) -> [DetectedCrossing] {
    collect(now: now, setup: setup, crossed: crossed)
  }

  /// How far a head is from where a track's head was, or should be by now. Nil if it can't be the same one.
  private func distance(from tr: Track, to h: HeadPoint, at time: Double, setup: LineSetup) -> Double? {
    let last = tr.last, reach = max(0.06, 3 * last.head.size)
    let dy = h.y - last.head.y
    var d = hypot(h.x - last.head.x, dy)
    if let m = Motion(tr.recent(0.4).map { ($0.time, $0.head.x) }) {
      d = min(d, hypot(h.x - (last.head.x + m.speed * (time - last.time)), dy))
    } else {
      // Seen once, so its speed isn't known: it may have come a fair way, but only forwards.
      let ahead = setup.direction.past(h.x, line: last.head.x)
      if d > reach, ahead > 0, ahead <= reach + settings.maxFirstSpeed * (time - last.time), abs(dy) <= reach { return d }
    }
    return d <= reach ? d : nil
  }

  private func collect(now: Double, setup: LineSetup, crossed: (Double) -> Bool) -> [DetectedCrossing] {
    var out: [DetectedCrossing] = []
    for tr in tracks where !tr.done {
      let u = tr.samples.map { setup.direction.past($0.head.x, line: setup.lineX) }
      let past = u.filter { $0 >= 0 }.count
      if past == 0 {
        if let c = estimate(tr, now: now, setup: setup, crossed: crossed) { out.append(c) }
        continue
      }
      // Two samples past the line, or one and nothing more coming.
      guard past >= 2 || now - tr.last.time > settings.joinWithin else { continue }
      guard let s = CrossingSolver.solve(
        tr.samples.map { ($0.time, $0.head.x) }, line: setup.lineX, direction: setup.direction, maxGap: settings.joinWithin)
      else { continue }
      tr.done = true
      guard (u.min() ?? 0) <= -settings.minApproach else { continue }
      let a = tr.samples[s.before], b = tr.samples[s.after]
      let y = (a.head.y + b.head.y) / 2
      guard s.speed >= settings.minSpeed, setup.inZone(y: y) else { continue }
      let conf = tr.samples[max(0, s.before - 2)...min(tr.samples.count - 1, s.after + 2)].map(\.head.confidence)
      let gap = b.time - a.time
      let long = gap > settings.solidGap + 0.001
      out.append(DetectedCrossing(
        time: s.time, method: .head, samples: s.used,
        confidence: conf.reduce(0, +) / Double(conf.count), speed: s.speed, y: y,
        estimate: long ? .across(gap) : nil,
        check: long ? nil : check(tr, crossedAt: s.time, setup: setup)))
    }
    tracks.removeAll { now - $0.last.time > max(settings.joinWithin, settings.lostAfter) * 3 }
    return out
  }

  // MARK: - Lost before the line

  private enum Guess {
    case at(Double, Motion)
    case no(LostHead.Reason)
  }

  /// When a head last seen before the line should have reached it, from its last half second.
  private func guess(_ samples: [HeadSample], setup: LineSetup) -> Guess {
    guard let last = samples.last else { return .no(.tooFewLooks) }
    let use = samples.filter { last.time - $0.time <= 0.5 }.map { (time: $0.time, u: setup.direction.past($0.head.x, line: setup.lineX)) }
    guard use.count >= settings.minLooks, last.time - use[0].time >= settings.minLookTime, let m = Motion(use) else { return .no(.tooFewLooks) }
    // Steady means: fast enough, close to a straight line, and not slowing at the end.
    guard m.speed >= settings.minEstimateSpeed, m.wobble <= max(0.008, last.head.size * 0.25) else { return .no(.notSteady) }
    let late = Array(use.suffix(max(2, use.count / 2)))
    guard let end = Motion(late), end.speed >= m.speed * 0.5 else { return .no(.notSteady) }
    // Never before it was last seen, still short of the line.
    let t = max(m.at - m.position / m.speed, last.time)
    guard t - last.time <= settings.maxAhead else { return .no(.tooFar) }
    return .at(t, m)
  }

  private func estimate(_ tr: Track, now: Double, setup: LineSetup, crossed: (Double) -> Bool) -> DetectedCrossing? {
    let last = tr.last
    let gone = now - last.time
    // Wait for it to come back, and until frames since then have been looked at (a slow phone runs behind).
    guard gone > settings.lostAfter, lookedAt - last.time > settings.lostAfter / 2 || gone > settings.lostAfter * 2 else { return nil }
    tr.done = true
    let u = tr.samples.map { setup.direction.past($0.head.x, line: setup.lineX) }
    let here = u[u.count - 1]
    guard (u.min() ?? 0) <= -settings.minApproach, setup.inZone(y: last.head.y) else { return nil }
    // Found again as another head, no further back: that one is timed instead.
    let again = tracks.contains { o in
      guard o !== tr, let first = o.samples.first, first.time > last.time else { return false }
      let at = setup.direction.past(first.head.x, line: setup.lineX)
      return at < 0 && at >= here - 0.02 && abs(first.head.y - last.head.y) <= max(0.06, 3 * last.head.size)
    }
    if again { return nil }
    let why: LostHead.Reason
    switch guess(tr.samples, setup: setup) {
    case .at(let t, let m):
      if crossed(t) {
        let conf = tr.samples.suffix(4).map(\.head.confidence)
        return DetectedCrossing(
          time: t, method: .head, samples: tr.samples.count, confidence: conf.reduce(0, +) / Double(conf.count),
          speed: m.speed, y: last.head.y, estimate: .ahead(t - last.time))
      }
      why = .nothingCrossed
    case .no(let r): why = r
    }
    // Worth telling someone about only if it was nearly there and going the right way.
    if -here <= settings.nearLine, here > u[0] || u.count == 1 {
      lost.append(LostHead(time: last.time, reason: why, distance: -here, y: last.head.y, samples: tr.samples.count))
    }
    return nil
  }

  /// Hide the last 0.15 s before a crossing that was seen properly, estimate it, and compare.
  private func check(_ tr: Track, crossedAt t: Double, setup: LineSetup) -> Double? {
    let before = tr.samples.filter { $0.time < t - 0.15 }
    guard case .at(let g, _) = guess(before, setup: setup) else { return nil }
    return g - t
  }
}
