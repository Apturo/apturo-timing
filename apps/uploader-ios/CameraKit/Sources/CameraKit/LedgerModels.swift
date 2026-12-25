import Foundation

/// Channels a phone sends on. A site configuration maps them to columns.
public enum CameraChannel {
  /// The camera line.
  public static let line = "C0"
  /// The Tap button: a time recorded by hand.
  public static let tap = "C1"
  /// Test impulses (the ledger shows them in the Activity view, never on a race sheet).
  public static let test = "TEST"
}

/// Flags a phone puts on its impulses.
public enum CameraFlag {
  public static let camera = "camera"
  public static let manual = "manual"
  /// The head was out of sight at the line: the time was worked out from how it was moving.
  public static let estimated = "estimated"
  public static let test = "test"
  /// From the simulator screen: a person pressed a channel's button.
  public static let simulated = "simulated"
  /// Sent before the phone's clock had been synced with the ledger.
  public static let unsynced = "unsynced"
}

/// One impulse as an uploader sends it (`POST /v1/impulses`).
public struct ImpulseInput: Codable, Sendable, Equatable, Identifiable {
  public var id: String
  public var channel: String
  /// Time of day, `HH:MM:SS.mmm`.
  public var deviceTime: String
  public var deviceNumber: Int?
  public var flags: [String]
  public var raw: String?
  /// ISO 8601: when the phone recorded it.
  public var deviceReceivedAt: String?
  /// Who crossed, when the phone knows (a bib number). Not yet.
  public var identifier: String?

  public init(
    id: String = UUID().uuidString.lowercased(), channel: String, deviceTime: String, deviceNumber: Int? = nil,
    flags: [String] = [], raw: String? = nil, deviceReceivedAt: String? = nil, identifier: String? = nil
  ) {
    self.id = id
    self.channel = channel
    self.deviceTime = deviceTime
    self.deviceNumber = deviceNumber
    self.flags = flags
    self.raw = raw
    self.deviceReceivedAt = deviceReceivedAt
    self.identifier = identifier
  }
}

struct PostImpulsesRequest: Encodable {
  var impulses: [ImpulseInput]
}

public enum PostStatus: String, Decodable, Sendable {
  case created, duplicate, conflict
}

struct PostImpulsesResponse: Decodable {
  struct Result: Decodable {
    var id: String
    var seq: String?
    var status: PostStatus
  }
  var results: [Result]
}

/// `GET /v1/info`, as much of it as the phone needs.
public struct LedgerInfo: Decodable, Sendable {
  public var mode: String
  public var siteName: String?
  public var serverTime: String
}

struct StartPairingRequest: Encodable {
  var name: String?
  var device: String?
}

public struct PairingUploader: Decodable, Sendable {
  public var id: String
  public var name: String
}

/// `POST /v1/pairing` (with `key`) and `GET /v1/pairing` (without).
struct PairingResponse: Decodable {
  /// waiting, paired or expired.
  var status: String
  var code: String
  var expiresAt: String
  var uploader: PairingUploader?
  var key: String?
}

struct CheckInRequest: Encodable {
  var deviceConnected: Bool?
  var clockOffsetMs: Double?
  var computerOffsetMs: Double?
  var queued: Int?
  var software: String?
}

struct CheckInResponse: Decodable {
  var serverTime: String
  var uploader: PairingUploader
}

/// Reads the ledger's ISO 8601 times (with or without milliseconds).
public func parseISOTime(_ s: String) -> Date? {
  if let d = try? Date(s, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) { return d }
  return try? Date(s, strategy: Date.ISO8601FormatStyle())
}

/// An ISO 8601 time with milliseconds, in UTC.
public func isoTime(_ d: Date) -> String {
  d.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
}
