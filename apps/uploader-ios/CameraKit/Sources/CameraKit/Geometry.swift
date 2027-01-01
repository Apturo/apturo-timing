import Foundation

/// Which way competitors cross the line, as seen on the screen.
public enum Direction: String, Codable, Sendable, CaseIterable {
  case leftToRight, rightToLeft

  /// How far past the line `x` is, in the direction of travel (negative = not there yet).
  public func past(_ x: Double, line: Double) -> Double {
    self == .leftToRight ? x - line : line - x
  }
}

/// How crossings are found.
public enum DetectionMode: String, Codable, Sendable, CaseIterable {
  /// The centre of a head reaching the line.
  case head
  /// A head, or when none is found, the front of anything that moves through the line.
  case headOrMotion
  /// The front of anything moving through the line, like a beam being broken.
  case motion

  public var usesHeads: Bool { self != .motion }
  public var usesMotion: Bool { self != .head }
}

/// Where to look, in the camera picture's own coordinates: 0…1 across and down.
public struct LineSetup: Codable, Sendable, Equatable {
  /// The line, across the picture (0 = left edge).
  public var lineX: Double = 0.5
  public var direction: Direction = .leftToRight
  /// The band competitors pass through: top and bottom, 0 = top edge.
  public var zoneTop: Double = 0.15
  public var zoneBottom: Double = 0.85
  public var mode: DetectionMode = .head
  /// Seconds after a crossing before another can count.
  public var refractory: Double = 1.0

  public init() {}

  /// The same place in frames that are the other way up: the phone turned over to its other landscape.
  public var upsideDown: LineSetup {
    var s = self
    s.lineX = 1 - lineX
    s.zoneTop = 1 - zoneBottom
    s.zoneBottom = 1 - zoneTop
    s.direction = direction == .leftToRight ? .rightToLeft : .leftToRight
    return s
  }

  public func inZone(y: Double) -> Bool { y >= zoneTop && y <= zoneBottom }
}

/// How a crossing was found.
public enum CrossingMethod: String, Codable, Sendable {
  case head, motion
}

/// A crossing the camera saw.
public struct DetectedCrossing: Sendable, Equatable {
  /// On the host clock (the camera frames' clock), seconds.
  public var time: Double
  public var method: CrossingMethod
  /// Detection samples used to work out the time.
  public var samples: Int
  /// 0…1.
  public var confidence: Double
  /// Picture widths per second, in the direction of travel.
  public var speed: Double
  /// Where on the line it crossed, 0 = top.
  public var y: Double
  /// Set when the head wasn't in sight at the line, so the time is an estimate.
  public var estimate: Estimate?
  /// How far out an estimate would have been, had this head been lost before the line (seconds,
  /// positive = late). Worked out on crossings seen properly, to show how good estimates are.
  public var check: Double?

  /// How an estimated time was worked out, with how long the head was out of sight (seconds).
  public enum Estimate: Sendable, Equatable {
    /// Seen before and after the line, with a long gap between.
    case across(Double)
    /// Last seen this long before the line, and carried on at the same speed.
    case ahead(Double)
  }

  public init(
    time: Double, method: CrossingMethod, samples: Int, confidence: Double, speed: Double, y: Double,
    estimate: Estimate? = nil, check: Double? = nil
  ) {
    self.time = time
    self.method = method
    self.samples = samples
    self.confidence = confidence
    self.speed = speed
    self.y = y
    self.estimate = estimate
    self.check = check
  }

  /// For the impulse's raw line, e.g. `head n=6 conf=0.82 v=0.91/s y=0.48`, then `est=ahead 0.12s`
  /// for an estimate or `chk=+0.013s` for how far out one would have been.
  public var raw: String {
    let base = String(format: "%@ n=%d conf=%.2f v=%.2f/s y=%.2f", method.rawValue, samples, confidence, speed, y)
    switch estimate {
    case .across(let gap): return base + String(format: " est=across %.2fs", gap)
    case .ahead(let gap): return base + String(format: " est=ahead %.2fs", gap)
    case nil: return check.map { base + String(format: " chk=%+.3fs", $0) } ?? base
    }
  }
}

/// Someone who was heading for the line and lost from sight near it, with no time recorded.
public struct LostHead: Sendable, Equatable {
  public enum Reason: String, Codable, Sendable {
    /// Too few looks at the head to tell its speed.
    case tooFewLooks
    /// Slowing, stopping or turning: it may never have reached the line.
    case notSteady
    /// Lost too long before the line to say when it got there.
    case tooFar
    /// Nothing moved through the line when it should have.
    case nothingCrossed
  }
  /// When it was last seen, on the host clock.
  public var time: Double
  public var reason: Reason
  /// How far before the line, as a fraction of the picture's width.
  public var distance: Double
  public var y: Double
  /// Looks at it.
  public var samples: Int
}
