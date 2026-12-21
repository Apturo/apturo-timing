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
  public var mode: DetectionMode = .headOrMotion
  /// Seconds after a crossing before another can count.
  public var refractory: Double = 1.0

  public init() {}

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

  public init(time: Double, method: CrossingMethod, samples: Int, confidence: Double, speed: Double, y: Double) {
    self.time = time
    self.method = method
    self.samples = samples
    self.confidence = confidence
    self.speed = speed
    self.y = y
  }

  /// For the impulse's raw line, e.g. `head n=6 conf=0.82 v=0.91/s y=0.48`.
  public var raw: String {
    String(format: "%@ n=%d conf=%.2f v=%.2f/s y=%.2f", method.rawValue, samples, confidence, speed, y)
  }
}
