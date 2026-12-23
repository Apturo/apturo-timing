import Foundation

/// One button on the simulator screen: pressing it sends a real impulse on `channel`, timed now,
/// as if the device had fired it (flag `simulated`). It goes on race sheets like any other time.
public struct SimButton: Codable, Equatable, Sendable, Identifiable {
  public var id = UUID()
  /// What the ledger calls the channel, e.g. C0.
  public var channel: String
  /// What the button says, e.g. Start; blank shows the channel.
  public var label: String

  public init(channel: String, label: String = "") {
    self.channel = channel
    self.label = label
  }

  /// C0 to C3, until someone changes them.
  public static var defaults: [SimButton] { ["C0", "C1", "C2", "C3"].map { SimButton(channel: $0) } }

  /// A channel the ledger takes: 1 to 16 letters, digits, - or _, and not TEST (test impulses).
  public static func isChannel(_ c: String) -> Bool {
    guard (1...16).contains(c.count), c != CameraChannel.test else { return false }
    return c.unicodeScalars.allSatisfy { ($0.isASCII && CharacterSet.alphanumerics.contains($0)) || $0 == "-" || $0 == "_" }
  }

  /// The next channel not used yet by these buttons: C0, C1…
  public static func nextChannel(after buttons: [SimButton]) -> String {
    let used = Set(buttons.map(\.channel))
    var n = 0
    while used.contains("C\(n)") { n += 1 }
    return "C\(n)"
  }
}
