import Foundation

/// How much changed near the line in one frame: fractions (0…1) of pixels that
/// differ from the background.
public struct MotionSample: Sendable, Equatable {
  public var time: Double
  /// The wide band around the line: wakes the head detector.
  public var band: Double
  /// The line itself: a few pixels wide, like a beam.
  public var line: Double
  /// Just before and just after the line, in the direction of travel.
  public var upstream: Double
  public var downstream: Double
  /// Where on the line things changed, 0 = top (nil if nothing did).
  public var lineY: Double?

  public init(time: Double, band: Double, line: Double, upstream: Double, downstream: Double, lineY: Double? = nil) {
    self.time = time
    self.band = band
    self.line = line
    self.upstream = upstream
    self.downstream = downstream
    self.lineY = lineY
  }
}

/// The cheap check run on every frame. It only reads the brightness (luma) of
/// pixels near the line, inside the zone, and compares them with a background
/// it keeps learning, so it costs well under a millisecond a frame.
public final class MotionGate {
  /// Half the width of the band that wakes the head detector, as a fraction of the picture's width.
  public var bandHalfWidth = 0.18
  /// Half the width of the line, as a fraction of the picture's width.
  public var lineHalfWidth = 0.004
  /// How much brighter or darker than the background a pixel must be to count as changed (0…255).
  public var pixelThreshold: Float = 24

  private struct Region {
    var points: [Int] = []   // byte offsets into the plane
    var ys: [Double] = []    // 0…1 down the picture, per point
    var background: [Float] = []
  }

  private var key: String = ""
  private var band = Region(), line = Region(), up = Region(), down = Region()

  public init() {}

  /// Forget the background (after the line or zone moves, or the camera is relocked).
  public func reset() { key = "" }

  /// One frame's luma plane, as the camera gives it (8 bits a pixel, rows `bytesPerRow` apart).
  public func process(
    time: Double, luma: UnsafePointer<UInt8>, width: Int, height: Int, bytesPerRow: Int, setup: LineSetup
  ) -> MotionSample {
    let k = "\(width)x\(height)/\(bytesPerRow)/\(setup.lineX)/\(setup.zoneTop)/\(setup.zoneBottom)/\(setup.direction)"
    let fresh = k != key
    if fresh {
      key = k
      build(width: width, height: height, bytesPerRow: bytesPerRow, setup: setup)
    }
    let b = measure(&band, luma, learn: fresh)
    let l = measure(&line, luma, learn: fresh, wantY: true)
    let u = measure(&up, luma, learn: fresh)
    let d = measure(&down, luma, learn: fresh)
    return MotionSample(time: time, band: b.fraction, line: l.fraction, upstream: u.fraction, downstream: d.fraction, lineY: l.y)
  }

  private func build(width: Int, height: Int, bytesPerRow: Int, setup: LineSetup) {
    let top = max(0, Int(setup.zoneTop * Double(height)))
    let bottom = min(height - 1, Int(setup.zoneBottom * Double(height)))
    let lineCol = setup.lineX * Double(width)
    func region(from x0: Double, to x1: Double, colStep: Int, rowStep: Int) -> Region {
      var r = Region()
      let a = max(0, Int(min(x0, x1).rounded(.down))), b = min(width - 1, Int(max(x0, x1).rounded(.up)))
      guard a <= b, top <= bottom else { return r }
      for y in stride(from: top, through: bottom, by: rowStep) {
        for x in stride(from: a, through: b, by: colStep) {
          r.points.append(y * bytesPerRow + x)
          r.ys.append(Double(y) / Double(height))
        }
      }
      r.background = Array(repeating: 0, count: r.points.count)
      return r
    }
    let w = Double(width)
    // Coarse over the wide band, fine on the line itself.
    let step = max(2, width / 320)
    band = region(from: lineCol - bandHalfWidth * w, to: lineCol + bandHalfWidth * w, colStep: step * 2, rowStep: step * 2)
    line = region(from: lineCol - lineHalfWidth * w, to: lineCol + lineHalfWidth * w, colStep: 1, rowStep: step)
    let sign: Double = setup.direction == .leftToRight ? -1 : 1
    up = region(from: lineCol + sign * 0.02 * w, to: lineCol + sign * 0.05 * w, colStep: step, rowStep: step)
    down = region(from: lineCol - sign * 0.02 * w, to: lineCol - sign * 0.05 * w, colStep: step, rowStep: step)
  }

  private func measure(_ r: inout Region, _ luma: UnsafePointer<UInt8>, learn: Bool, wantY: Bool = false) -> (fraction: Double, y: Double?) {
    let n = r.points.count
    guard n > 0 else { return (0, nil) }
    var changed = 0
    var ySum = 0.0
    let threshold = pixelThreshold
    r.background.withUnsafeMutableBufferPointer { bg in
      r.points.withUnsafeBufferPointer { pts in
        for i in 0..<n {
          let p = Float(luma[pts[i]])
          if learn { bg[i] = p; continue }
          let diff = abs(p - bg[i])
          if diff > threshold {
            changed += 1
            if wantY { ySum += r.ys[i] }
            bg[i] += (p - bg[i]) * 0.01   // something there: learn it only slowly
          } else {
            bg[i] += (p - bg[i]) * 0.08   // follow light changes and ripples
          }
        }
      }
    }
    return (Double(changed) / Double(n), wantY && changed > 0 ? ySum / Double(changed) : nil)
  }
}
