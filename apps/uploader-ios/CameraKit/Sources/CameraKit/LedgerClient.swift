import Foundation

public struct LedgerError: Error, Sendable, CustomStringConvertible {
  /// The HTTP status, or nil when the ledger couldn't be reached at all.
  public var status: Int?
  public var body: String
  public var message: String?

  public var description: String {
    if let status { return status == 401 ? "the ledger refused this phone's key (401)" : "HTTP \(status)" }
    return message ?? "can't reach the ledger"
  }

  /// No answer, or a proxy saying the ledger isn't there: a hosted ledger may be asleep.
  public var mayBeAsleep: Bool { status == nil || [502, 503, 504].contains(status!) }
}

/// Sends a request and returns the body and status. Swapped out in tests.
public typealias LedgerTransport = @Sendable (URLRequest) async throws -> (Data, Int)

public let urlSessionTransport: LedgerTransport = { req in
  let (data, res) = try await URLSession.shared.data(for: req)
  return (data, (res as? HTTPURLResponse)?.statusCode ?? 0)
}

/// The parts of the ledger's HTTP API an uploader uses.
public struct LedgerClient: Sendable {
  public let baseURL: URL
  public let key: String?
  let transport: LedgerTransport

  public init(baseURL: URL, key: String? = nil, transport: @escaping LedgerTransport = urlSessionTransport) {
    self.baseURL = baseURL
    self.key = key
    self.transport = transport
  }

  public func with(key: String?) -> LedgerClient { LedgerClient(baseURL: baseURL, key: key, transport: transport) }

  private func request<B: Encodable, R: Decodable>(_ method: String, _ path: String, body: B?, as: R.Type) async throws -> R {
    let data = try await send(method, path, body: body)
    do {
      return try JSONDecoder().decode(R.self, from: data)
    } catch {
      throw LedgerError(status: 200, body: String(decoding: data.prefix(500), as: UTF8.self), message: "unexpected answer")
    }
  }

  @discardableResult
  private func send<B: Encodable>(_ method: String, _ path: String, body: B?) async throws -> Data {
    var url = baseURL
    url.append(path: path)
    var req = URLRequest(url: url, timeoutInterval: 15)
    req.httpMethod = method
    if let key { req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
    if let body {
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try JSONEncoder().encode(body)
    }
    let data: Data
    let status: Int
    do {
      (data, status) = try await transport(req)
    } catch {
      throw LedgerError(status: nil, body: "", message: error.localizedDescription)
    }
    guard (200..<300).contains(status) else {
      throw LedgerError(status: status, body: String(decoding: data.prefix(500), as: UTF8.self))
    }
    return data
  }

  private struct Empty: Codable {}

  public func info() async throws -> LedgerInfo {
    try await request("GET", "/v1/info", body: Optional<Empty>.none, as: LedgerInfo.self)
  }

  /// Ask a sleeping hosted ledger to start. Harmless on one that's running.
  public func wake() async throws {
    try await send("POST", "/v1/wake", body: Optional<Empty>.none)
  }

  func startPairing(name: String?, device: String?) async throws -> PairingResponse {
    try await request("POST", "/v1/pairing", body: StartPairingRequest(name: name, device: device), as: PairingResponse.self)
  }

  func pairingStatus() async throws -> PairingResponse {
    try await request("GET", "/v1/pairing", body: Optional<Empty>.none, as: PairingResponse.self)
  }

  func checkIn(_ req: CheckInRequest) async throws -> CheckInResponse {
    try await request("POST", "/v1/checkin", body: req, as: CheckInResponse.self)
  }

  func postImpulses(_ impulses: [ImpulseInput]) async throws -> PostImpulsesResponse {
    try await request("POST", "/v1/impulses", body: PostImpulsesRequest(impulses: impulses), as: PostImpulsesResponse.self)
  }
}
