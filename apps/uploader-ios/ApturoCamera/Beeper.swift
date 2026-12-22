import AVFoundation

/// A loud, short beep for each time, heard over wind and water.
///
/// It plays as media, so the phone's volume buttons set how loud it is and the
/// silent switch doesn't mute it. It mixes with other audio rather than stopping it.
@MainActor
final class Beeper {
  private var player: AVAudioPlayer?

  init() {
    try? AVAudioSession.sharedInstance().setCategory(.playback, options: [.mixWithOthers])
    player = try? AVAudioPlayer(data: Self.tone(hz: 2000, seconds: 0.15))
    player?.volume = 1
    player?.prepareToPlay()
  }

  func beep() {
    guard let player else { return }
    try? AVAudioSession.sharedInstance().setActive(true)
    player.currentTime = 0
    player.play()
  }

  /// A sine tone as a 16-bit mono WAV, near full scale, with short fades so it doesn't click.
  private static func tone(hz: Double, seconds: Double) -> Data {
    let rate = 44_100
    let n = Int(Double(rate) * seconds)
    let fade = rate / 200 // 5 ms
    var samples = [Int16](repeating: 0, count: n)
    for i in 0..<n {
      let edge = min(1, Double(min(i, n - 1 - i)) / Double(fade))
      samples[i] = Int16(sin(2 * .pi * hz * Double(i) / Double(rate)) * edge * 0.95 * Double(Int16.max))
    }
    var d = Data()
    func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
    func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
    let bytes = UInt32(n * 2)
    d.append(contentsOf: Array("RIFF".utf8)); u32(36 + bytes)
    d.append(contentsOf: Array("WAVE".utf8))
    d.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(1); u32(UInt32(rate)); u32(UInt32(rate * 2)); u16(2); u16(16)
    d.append(contentsOf: Array("data".utf8)); u32(bytes)
    samples.withUnsafeBytes { d.append(contentsOf: $0) }
    return d
  }
}
