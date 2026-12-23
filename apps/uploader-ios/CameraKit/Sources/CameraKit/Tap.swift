import Foundation

/// How the phone times, chosen on the opening screen each time the app starts.
public enum TimingMode: String, Codable, Sendable, CaseIterable {
  /// The camera records a time when a head crosses the line; Tap covers any it misses.
  case camera
  /// No camera: a big button, tapped as each competitor crosses (like a push button).
  case tap
}

/// The moment a finger touched the Tap button, on the host clock.
///
/// iOS stamps each touch on the same steady clock as `hostSeconds()`, so the touch's own
/// timestamp is used rather than when the app got round to handling it. If the stamp is
/// missing or far from now (it never should be), now is used instead.
public func pressTime(touchTimestamp: Double?, now: Double = hostSeconds()) -> Double {
  guard let t = touchTimestamp, t > 0, abs(now - t) < 1 else { return now }
  return t
}

/// Ignores a second touch straight after one: a palm and a finger, or a bounce, would
/// otherwise make two times for one competitor. No two competitors cross this close.
public struct TapGuard: Sendable {
  /// Seconds after a tap during which another is ignored.
  public static let gap = 0.2

  private var last: Double?

  public init() {}

  /// True if a tap at `host` (host-clock seconds) counts.
  public mutating func accept(_ host: Double) -> Bool {
    if let last, host - last >= 0, host - last < Self.gap { return false }
    last = host
    return true
  }
}
