import CameraKit
import CoreVideo
import Vision

/// Finds heads with Apple's on-device Vision: body pose first (nose, eyes and
/// ears give the head's centre), then upper-body boxes when no pose is found.
/// Only a band around the line, inside the zone, is searched: it's faster, and
/// Vision sees the people there at a higher resolution.
final class HeadDetector {
  /// How far either side of the line to search, as a fraction of the picture's width.
  var searchHalfWidth = 0.3

  /// The heads, and the seconds spent looking a second way that found nobody. An empty scene always
  /// costs that, but a competitor in view usually doesn't, so it isn't counted in the phone's speed.
  func detect(in buffer: CVPixelBuffer, setup: LineSetup, upsideDown: Bool = false) -> (heads: [HeadPoint], wasted: Double) {
    // Vision turns the frame the right way up itself, so everything here is as seen on the screen.
    // Vision's coordinates start at the bottom left; ours at the top left.
    let x0 = max(0, setup.lineX - searchHalfWidth), x1 = min(1, setup.lineX + searchHalfWidth)
    let top = max(0, setup.zoneTop - 0.1), bottom = min(1, setup.zoneBottom + 0.05)
    let roi = CGRect(x: x0, y: 1 - bottom, width: x1 - x0, height: bottom - top)
    guard roi.width > 0.05, roi.height > 0.05 else { return ([], 0) }

    let handler = VNImageRequestHandler(cvPixelBuffer: buffer, orientation: upsideDown ? .down : .up)
    let pose = VNDetectHumanBodyPoseRequest()
    pose.regionOfInterest = roi
    try? handler.perform([pose])
    var found = (pose.results ?? []).compactMap { head(from: $0, roi: roi) }
    var wasted = 0.0
    if found.isEmpty {
      let started = hostSeconds()
      let bodies = VNDetectHumanRectanglesRequest()
      bodies.upperBodyOnly = true
      bodies.regionOfInterest = roi
      try? handler.perform([bodies])
      found = (bodies.results ?? []).map { head(from: $0, roi: roi) }
      if found.isEmpty { wasted = hostSeconds() - started }
    }
    return (found, wasted)
  }

  /// A point in the region of interest's coordinates, to the whole picture's (top-left origin).
  private func toPicture(_ p: CGPoint, _ roi: CGRect) -> (x: Double, y: Double) {
    (roi.minX + p.x * roi.width, 1 - (roi.minY + p.y * roi.height))
  }

  private func head(from obs: VNHumanBodyPoseObservation, roi: CGRect) -> HeadPoint? {
    guard let pts = try? obs.recognizedPoints(.all) else { return nil }
    func p(_ j: VNHumanBodyPoseObservation.JointName) -> VNRecognizedPoint? {
      guard let r = pts[j], r.confidence > 0.2 else { return nil }
      return r
    }
    let headJoints = [p(.nose), p(.leftEye), p(.rightEye), p(.leftEar), p(.rightEar)].compactMap { $0 }
    let ls = p(.leftShoulder), rs = p(.rightShoulder)
    let shoulderWidth: Double? = (ls != nil && rs != nil)
      ? Double(hypot(ls!.location.x - rs!.location.x, ls!.location.y - rs!.location.y)) * roi.width : nil
    var centre: (x: Double, y: Double)
    var conf: Double
    if !headJoints.isEmpty {
      let mx = headJoints.map { Double($0.location.x) }.reduce(0, +) / Double(headJoints.count)
      let my = headJoints.map { Double($0.location.y) }.reduce(0, +) / Double(headJoints.count)
      centre = toPicture(CGPoint(x: mx, y: my), roi)
      conf = headJoints.map { Double($0.confidence) }.reduce(0, +) / Double(headJoints.count)
    } else if let neck = p(.neck) {
      // No face points (a helmet from the side, spray): the head sits above the neck.
      let n = toPicture(neck.location, roi)
      centre = (n.x, n.y - (shoulderWidth ?? 0.04) * 0.5 * (16.0 / 9.0))
      conf = Double(neck.confidence) * 0.7
    } else {
      return nil
    }
    // A head is about half as wide as the shoulders.
    var size = (shoulderWidth ?? 0) * 0.5
    if size <= 0, let le = p(.leftEar), let re = p(.rightEar) {
      size = Double(hypot(le.location.x - re.location.x, le.location.y - re.location.y)) * roi.width
    }
    if size <= 0 { size = 0.03 }
    return HeadPoint(x: centre.x, y: centre.y, size: size, confidence: conf)
  }

  private func head(from obs: VNHumanObservation, roi: CGRect) -> HeadPoint {
    // The head is near the top of an upper-body box.
    let b = obs.boundingBox
    let top = toPicture(CGPoint(x: b.midX, y: b.maxY), roi)
    let w = b.width * roi.width
    let h = b.height * roi.height
    return HeadPoint(x: top.x, y: top.y + h * 0.15, size: w * 0.4, confidence: Double(obs.confidence) * 0.6)
  }
}
