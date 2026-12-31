import Foundation

/// The minimum a phone must manage to time with its camera: how often it can look for heads.
///
/// It's measured on the phone, not taken from a list of models: heat and Low Power Mode matter as
/// much as its age. The Android app does the same, with a lower limit because its tracker can't
/// join up looks as far apart as `HeadTracker` can.
///
/// Not thread-safe: use it from one queue.
public struct HeadSpeed: Sendable {
  public enum Verdict: Sendable, Equatable {
    /// Keeps up, even when a look or two misses the head.
    case good
    /// Keeps up only while every look finds the head: one miss at the line and the time is an estimate.
    case borderline
    /// Below the minimum: every time would be an estimate, and fast competitors would be missed.
    case tooSlow
  }

  /// Seconds between looks, at most, for each verdict. `minimum` is the tracker's `solidGap`.
  public static let good = 0.100
  public static let minimum = HeadTracker.Settings().solidGap
  /// The first looks load Vision's model and are always slow.
  public static let warmUp = 2
  /// Looks the check needs, after warming up.
  public static let enough = 10
  /// The check gives up waiting for more looks after this long, seconds.
  public static let checkFor = 5.0
  private static let keep = 15

  public static func verdict(_ secondsBetweenLooks: Double) -> Verdict {
    secondsBetweenLooks <= good ? .good : secondsBetweenLooks <= minimum ? .borderline : .tooSlow
  }

  private var skipped = 0
  private var recent: [Double] = []
  private var startedAt: Double?

  /// Measuring, so look all the time, whether or not anything is moving.
  public private(set) var checking = true

  public init() {}

  /// Measure again from the start.
  public mutating func reset() { self = HeadSpeed() }

  /// A frame arrived at `now`. Ends the check when it has run long enough.
  public mutating func frame(_ now: Double) {
    let s = startedAt ?? now
    startedAt = s
    if checking, now - s >= Self.checkFor { checking = false }
  }

  /// A look took `busy` seconds, and the next can start up to `wait` seconds after it.
  public mutating func look(busy: Double, wait: Double) {
    guard skipped >= Self.warmUp else { skipped += 1; return }
    recent.append(busy + wait)
    if recent.count > Self.keep { recent.removeFirst() }
    if recent.count >= Self.enough { checking = false }
  }

  /// The usual time between looks lately, seconds. Nil until one has been measured.
  public var betweenLooks: Double? { recent.isEmpty ? nil : recent.sorted()[recent.count / 2] }

  /// Nil while checking. A phone that couldn't finish a single look in the time is too slow.
  public var verdict: Verdict? {
    checking ? nil : betweenLooks.map(Self.verdict) ?? .tooSlow
  }
}
