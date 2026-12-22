import Foundation

/// The phone's steady internal clock in seconds (the one camera frames are
/// timestamped on: mach absolute time, as `CMClockGetHostTimeClock`). It has
/// no time of day and doesn't jump when the phone's clock is set.
public func hostSeconds() -> Double {
  Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1_000_000_000
}

/// The phone's wall clock (seconds since 1970) at a moment on the host clock.
public func phoneWallSeconds(atHost host: Double) -> Double {
  Date().timeIntervalSince1970 - (hostSeconds() - host)
}

/// One round trip to the ledger: host clock when sent and when the answer came back, and the ledger's clock.
public struct ClockSample: Sendable, Equatable {
  public var sentHost: Double
  public var receivedHost: Double
  /// The ledger's clock, seconds since 1970.
  public var ledgerSeconds: Double
  /// The phone's wall clock at the middle of the round trip, seconds since 1970.
  public var phoneWallSeconds: Double

  public init(sentHost: Double, receivedHost: Double, ledgerSeconds: Double, phoneWallSeconds: Double) {
    self.sentHost = sentHost
    self.receivedHost = receivedHost
    self.ledgerSeconds = ledgerSeconds
    self.phoneWallSeconds = phoneWallSeconds
  }

  public var roundTrip: Double { receivedHost - sentHost }
  /// Ledger seconds minus host seconds, assuming the ledger answered halfway through the round trip.
  public var offset: Double { ledgerSeconds - (sentHost + receivedHost) / 2 }
}

/// Keeps "ledger time = host clock + offset" up to date from round trips to the
/// ledger. The quickest recent round trip is the most trustworthy, because the
/// ledger's answer can only have been off by half of it.
public struct ClockSync: Sendable {
  /// Samples older than this are dropped, so the phone clock's slow drift is followed.
  public var window: Double = 300
  public private(set) var samples: [ClockSample] = []

  public init() {}

  public mutating func add(_ s: ClockSample) {
    guard s.roundTrip >= 0 else { return }
    samples.append(s)
    let newest = samples.map(\.receivedHost).max() ?? s.receivedHost
    samples.removeAll { newest - $0.receivedHost > window }
  }

  /// The best sample: the quickest round trip in the window.
  public var best: ClockSample? { samples.min { $0.roundTrip < $1.roundTrip } }
  public var isSynced: Bool { best != nil }
  /// How far off a time could be: half the best round trip, in seconds.
  public var uncertainty: Double? { best.map { $0.roundTrip / 2 } }

  /// A host-clock moment on the ledger's clock (seconds since 1970). Before
  /// the first sync it uses the phone's own wall clock, and says so.
  public func ledgerSeconds(atHost host: Double) -> (seconds: Double, synced: Bool) {
    if let b = best { return (host + b.offset, true) }
    return (phoneWallSeconds(atHost: host), false)
  }

  /// The phone's wall clock minus the ledger's, in ms (`computerOffsetMs` in a check-in).
  public var phoneMinusLedgerMs: Double? {
    // Both are for the middle of the round trip.
    best.map { ($0.phoneWallSeconds - $0.ledgerSeconds) * 1000 }
  }
}

/// Formats a moment as a time of day (`HH:MM:SS.mmm`) in a time zone. Milliseconds are cut, never rounded up.
public func timeOfDay(_ seconds: Double, in zone: TimeZone = .current) -> String {
  let whole = floor(seconds)
  let ms = min(999, Int(((seconds - whole) * 1000).rounded(.down)))
  var cal = Calendar(identifier: .gregorian)
  cal.timeZone = zone
  let c = cal.dateComponents([.hour, .minute, .second], from: Date(timeIntervalSince1970: whole))
  return String(format: "%02d:%02d:%02d.%03d", c.hour ?? 0, c.minute ?? 0, c.second ?? 0, ms)
}
