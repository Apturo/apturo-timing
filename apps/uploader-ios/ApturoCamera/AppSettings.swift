import CameraKit
import Foundation
import Security

/// Everything the phone remembers between launches (apart from the key and the queue).
struct AppSettings: Codable, Equatable {
  static let apturoLedger = "https://ledger.apturo.app"

  var ledgerURL = AppSettings.apturoLedger
  /// What the ledger calls this phone when it pairs. People can rename it in the console.
  var name = "Finish phone"
  /// Set-up is done: open straight onto the camera.
  var connected = false
  var setup = LineSetup()
  /// Frames a second: 60, 120 or 240.
  var frameRate = 120
  /// Draw the heads the phone sees, to help line it up.
  var showDetections = true
  /// A click and a buzz for every time.
  var feedback = true
  /// The mode chosen last time, marked on the opening screen; nil in settings saved by older versions.
  var lastMode: TimingMode?
  /// The camera check failed last time, said on the opening screen; nil until it has run.
  var cameraTooSlow: Bool?
  /// The simulator's buttons; nil until changed (and in settings saved by older versions).
  var simulator: [SimButton]?

  var simButtons: [SimButton] {
    get { simulator ?? SimButton.defaults }
    set { simulator = newValue }
  }

  private static let key = "settings.v1"

  static func load() -> AppSettings {
    guard let data = UserDefaults.standard.data(forKey: key),
          var s = try? JSONDecoder().decode(AppSettings.self, from: data) else { return AppSettings() }
    // Heads only: times from "anything moving" just filled the list. Older settings may still ask for it.
    s.setup.mode = .head
    return s
  }

  func save() {
    if let data = try? JSONEncoder().encode(self) { UserDefaults.standard.set(data, forKey: Self.key) }
  }

  /// Ledger addresses as people type them: add https:// (or http:// for a local address) and drop a trailing slash.
  static func normalise(_ s: String) -> String? {
    var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !t.isEmpty else { return nil }
    if !t.contains("://") {
      let local = t.hasPrefix("192.168.") || t.hasPrefix("10.") || t.hasPrefix("172.") || t.contains(".local") || t.hasPrefix("localhost")
      t = (local ? "http://" : "https://") + t
    }
    while t.hasSuffix("/") { t.removeLast() }
    guard let u = URL(string: t), u.host() != nil, ["http", "https"].contains(u.scheme ?? "") else { return nil }
    return t
  }
}

/// The ledger key, in the Keychain, one per ledger address.
struct KeychainKeyStore: KeyStore {
  let ledger: String
  private var query: [String: Any] {
    [kSecClass as String: kSecClassGenericPassword,
     kSecAttrService as String: "app.apturo.camera.ledger-key",
     kSecAttrAccount as String: ledger]
  }

  func load() -> String? {
    var q = query
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  func save(_ key: String) {
    SecItemDelete(query as CFDictionary)
    var q = query
    q[kSecValueData as String] = Data(key.utf8)
    q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(q as CFDictionary, nil)
  }

  func clear() { SecItemDelete(query as CFDictionary) }
}

/// One time recorded on this phone, for the list.
struct CrossingRecord: Codable, Identifiable, Equatable {
  /// `motion` is only in lists kept from older versions.
  /// `lost` has no time to send: someone lost from sight near the line (kept in a list of their own).
  enum Kind: String, Codable { case head, motion, tap, test, simulated, lost }

  var id: String
  var kind: Kind
  var deviceTime: String
  var recordedAt: Date
  var raw: String?
  var synced: Bool
  /// The channel, for simulated times (the others' channels follow from their kind).
  var channel: String?
  /// The head was out of sight at the line, so the time is worked out from how it was moving.
  var estimated: Bool?
  /// Pictures from either side of the crossing, kept on the phone only.
  var frames: [Frame] = []
  /// Where the line was, to draw it on the pictures.
  var lineX: Double?
  /// The ledger has it.
  var delivered: Bool?

  struct Frame: Codable, Equatable {
    var file: String
    /// Milliseconds from the crossing (negative = before).
    var offsetMs: Double
  }
}

/// The phone's own files: the list of times and the pictures, kept for a day.
enum LocalFiles {
  static var support: URL {
    let u = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
    return u
  }

  static var frames: URL {
    let u = support.appending(path: "frames")
    try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
    return u
  }

  /// One queue per ledger, so changing ledgers never sends times to the wrong one.
  static func queue(for ledger: String) -> URL {
    let safe = ledger.replacingOccurrences(of: "://", with: "_").map { $0.isLetter || $0.isNumber || $0 == "." || $0 == "_" ? $0 : "-" }
    return support.appending(path: "queues/" + String(safe))
  }

  static var crossingsFile: URL { support.appending(path: "crossings.json") }

  /// People lost near the line, with no time.
  static var lostFile: URL { support.appending(path: "lost.json") }

  static func loadCrossings(_ file: URL = crossingsFile) -> [CrossingRecord] {
    guard let data = try? Data(contentsOf: file) else { return [] }
    return (try? JSONDecoder().decode([CrossingRecord].self, from: data)) ?? []
  }

  static func saveCrossings(_ list: [CrossingRecord], to file: URL = crossingsFile) {
    if let data = try? JSONEncoder().encode(list) { try? data.write(to: file, options: .atomic) }
  }

  /// Times and pictures older than a day go.
  static func pruned(_ list: [CrossingRecord], now: Date = Date()) -> [CrossingRecord] {
    list.filter { now.timeIntervalSince($0.recordedAt) < 24 * 3600 }
  }

  /// Delete the pictures none of these use.
  static func deletePictures(notIn keep: [CrossingRecord]) {
    let files = Set(keep.flatMap { $0.frames.map(\.file) })
    for f in (try? FileManager.default.contentsOfDirectory(atPath: frames.path(percentEncoded: false))) ?? [] where !files.contains(f) {
      try? FileManager.default.removeItem(at: frames.appending(path: f))
    }
  }

  static func deleteAllFrames(_ list: [CrossingRecord]) -> [CrossingRecord] {
    try? FileManager.default.removeItem(at: frames)
    return list.map { var r = $0; r.frames = []; return r }
  }
}

/// e.g. "iPhone11,8" for an iPhone XR.
func deviceModel() -> String {
  var info = utsname()
  uname(&info)
  return withUnsafeBytes(of: &info.machine) { raw in
    String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
  }
}
