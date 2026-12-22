import Foundation

/// A crash-safe first-in, first-out queue on disk, like the desktop uploader's.
/// Every entry is appended to `journal.jsonl` and flushed before `append`
/// returns, so a time is never lost once queued. `cursor.json` records how many
/// entries have been delivered.
///
/// If the app dies between delivering a batch and saving the cursor, that batch
/// is sent again next time. That's safe: each impulse carries its own id and the
/// ledger stores an id only once.
public actor DiskQueue<T: Codable & Sendable> {
  private let dir: URL
  private var journal: FileHandle
  private var pending: [T] = []
  private var total = 0
  private var acked = 0
  private let compactAfter: Int

  private var journalURL: URL { dir.appending(path: "journal.jsonl") }
  private var cursorURL: URL { dir.appending(path: "cursor.json") }

  private struct Cursor: Codable { var acked: Int }

  public init(dir: URL, compactAfter: Int = 2000) throws {
    self.dir = dir
    self.compactAfter = compactAfter
    let fm = FileManager.default
    try fm.createDirectory(at: dir, withIntermediateDirectories: true)
    let jp = dir.appending(path: "journal.jsonl")
    var text = (try? String(contentsOf: jp, encoding: .utf8)) ?? ""
    if !text.isEmpty && !text.hasSuffix("\n") {
      // A half-written last line from a crash: it was never acknowledged as queued.
      text = text.lastIndex(of: "\n").map { String(text[...$0]) } ?? ""
      try text.write(to: jp, atomically: true, encoding: .utf8)
    }
    if !fm.fileExists(atPath: jp.path(percentEncoded: false)) { fm.createFile(atPath: jp.path(percentEncoded: false), contents: nil) }
    let decoder = JSONDecoder()
    let entries = text.split(separator: "\n").compactMap { try? decoder.decode(T.self, from: Data($0.utf8)) }
    var acked = 0
    if let data = try? Data(contentsOf: dir.appending(path: "cursor.json")),
       let c = try? decoder.decode(Cursor.self, from: data) { acked = c.acked }
    acked = min(max(0, acked), entries.count)
    journal = try FileHandle(forWritingTo: jp)
    try journal.seekToEnd()
    total = entries.count
    self.acked = acked
    pending = Array(entries[acked...])
  }

  public var count: Int { pending.count }
  public var delivered: Int { acked }

  public func append(_ entry: T) throws {
    var line = try JSONEncoder().encode(entry)
    line.append(0x0A)
    try journal.write(contentsOf: line)
    try journal.synchronize()
    pending.append(entry)
    total += 1
  }

  /// The oldest entries, without removing them.
  public func peek(_ max: Int) -> [T] { Array(pending.prefix(max)) }

  /// The oldest `n` entries were delivered.
  public func ack(_ n: Int) throws {
    let n = min(n, pending.count)
    guard n > 0 else { return }
    pending.removeFirst(n)
    acked += n
    try JSONEncoder().encode(Cursor(acked: acked)).write(to: cursorURL, options: .atomic)
    if acked >= compactAfter && pending.isEmpty { try compact() }
  }

  /// Start a fresh journal once everything in it has been delivered.
  private func compact() throws {
    try journal.close()
    try Data().write(to: journalURL, options: .atomic)
    try JSONEncoder().encode(Cursor(acked: 0)).write(to: cursorURL, options: .atomic)
    journal = try FileHandle(forWritingTo: journalURL)
    total = 0
    acked = 0
  }
}
