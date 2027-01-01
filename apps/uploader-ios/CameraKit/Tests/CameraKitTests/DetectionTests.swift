import Foundation
import Testing
@testable import CameraKit

/// A small repeatable random generator, so tests with noise always behave the same.
struct SeededRandom: RandomNumberGenerator {
  var state: UInt64
  mutating func next() -> UInt64 {
    state = state &* 6364136223846793005 &+ 1442695040888963407
    return state
  }
}

@Suite struct CrossingSolverTests {
  @Test func findsTheTimeBetweenFrames() throws {
    // A head moving 0.8 picture widths a second from x = 0.3, filmed at 120 fps:
    // it reaches the line at 0.5 after exactly 0.25 s, which falls between frames.
    let samples = (0..<60).map { k -> (time: Double, x: Double) in
      let t = Double(k) / 120 + 0.003
      return (t, 0.3 + 0.8 * t)
    }
    let s = try #require(CrossingSolver.solve(samples, line: 0.5, direction: .leftToRight))
    #expect(abs(s.time - 0.25) < 1e-9)
    #expect(abs(s.speed - 0.8) < 1e-9)
    #expect(s.used == 6)
  }

  @Test func rightToLeft() throws {
    let samples = (0..<30).map { k -> (time: Double, x: Double) in
      let t = Double(k) / 30
      return (t, 0.9 - 0.5 * t)
    }
    let s = try #require(CrossingSolver.solve(samples, line: 0.5, direction: .rightToLeft))
    #expect(abs(s.time - 0.8) < 1e-9)
    #expect(CrossingSolver.solve(samples, line: 0.5, direction: .leftToRight) == nil)
  }

  @Test func noisyPositionsStillGiveAGoodTime() throws {
    var rng = SeededRandom(state: 7)
    // Head positions wobble by up to ±0.004 of the width (about 8 px at 1080p).
    let samples = (0..<40).map { k -> (time: Double, x: Double) in
      let t = Double(k) / 60
      return (t, 0.2 + 0.6 * t + Double.random(in: -0.004...0.004, using: &rng))
    }
    let s = try #require(CrossingSolver.solve(samples, line: 0.5, direction: .leftToRight))
    #expect(abs(s.time - 0.5) < 0.01)
  }

  @Test func aGapInTheFramesIsNotACrossing() {
    // Nothing seen for half a second either side of the line: too big a gap to trust.
    let samples: [(time: Double, x: Double)] = [(0, 0.3), (0.1, 0.4), (0.7, 0.6), (0.8, 0.7)]
    #expect(CrossingSolver.solve(samples, line: 0.5, direction: .leftToRight) == nil)
  }
}

@Suite struct HeadTrackerTests {
  func run(_ tracker: HeadTracker, setup: LineSetup, frames: Int, fps: Double, heads: (Double) -> [HeadPoint]) -> [DetectedCrossing] {
    var out: [DetectedCrossing] = []
    for k in 0..<frames {
      let t = Double(k) / fps
      out += tracker.add(time: t, heads: heads(t), setup: setup)
    }
    out += tracker.tick(now: Double(frames) / fps + 5, setup: setup)
    return out
  }

  @Test func oneCrossingForOneHead() throws {
    let found = run(HeadTracker(), setup: LineSetup(), frames: 60, fps: 30) { t in
      [HeadPoint(x: 0.1 + 0.5 * t, y: 0.5, size: 0.04, confidence: 0.9)]
    }
    #expect(found.count == 1)
    let c = try #require(found.first)
    #expect(abs(c.time - 0.8) < 1e-6)
    #expect(c.method == .head)
    #expect(abs(c.confidence - 0.9) < 1e-9)
  }

  @Test func ignoresAPersonStandingOnTheLine() {
    var rng = SeededRandom(state: 3)
    let found = run(HeadTracker(), setup: LineSetup(), frames: 90, fps: 30) { _ in
      [HeadPoint(x: 0.5 + Double.random(in: -0.003...0.003, using: &rng), y: 0.5, size: 0.04, confidence: 0.8)]
    }
    #expect(found.isEmpty)
  }

  @Test func ignoresTheWrongDirectionAndOutsideTheZone() {
    let back = run(HeadTracker(), setup: LineSetup(), frames: 60, fps: 30) { t in
      [HeadPoint(x: 0.9 - 0.5 * t, y: 0.5, size: 0.04, confidence: 0.9)]
    }
    #expect(back.isEmpty)
    let onTheBank = run(HeadTracker(), setup: LineSetup(), frames: 60, fps: 30) { t in
      [HeadPoint(x: 0.1 + 0.5 * t, y: 0.05, size: 0.04, confidence: 0.9)]
    }
    #expect(onTheBank.isEmpty)
  }

  @Test func twoCompetitorsTogether() {
    // One in front of the other, both crossing: two crossings, in order.
    let found = run(HeadTracker(), setup: LineSetup(), frames: 90, fps: 30) { t in
      [HeadPoint(x: 0.1 + 0.5 * t, y: 0.4, size: 0.04, confidence: 0.9),
       HeadPoint(x: 0.0 + 0.5 * t, y: 0.7, size: 0.05, confidence: 0.9)]
    }
    #expect(found.count == 2)
    #expect(abs(found[0].time - 0.8) < 1e-6)
    #expect(abs(found[1].time - 1.0) < 1e-6)
  }
}

/// Draws frames of an even grey scene with a little noise, and optionally a dark block.
struct SyntheticScene {
  let width = 320, height = 180
  var rng = SeededRandom(state: 11)

  /// A block `blockWidth` wide whose front edge is at `front` (pixels), moving in `direction`.
  mutating func frame(front: Double?, direction: Direction = .leftToRight, blockWidth: Double = 40) -> [UInt8] {
    var px = [UInt8](repeating: 0, count: width * height)
    for y in 0..<height {
      for x in 0..<width {
        var v = 120 + Int.random(in: -6...6, using: &rng)
        if let front, y > 60 && y < 130 {
          let fx = Double(x) + 0.5
          let inside = direction == .leftToRight ? (fx <= front && fx > front - blockWidth) : (fx >= front && fx < front + blockWidth)
          if inside { v = 40 }
        }
        px[y * width + x] = UInt8(v)
      }
    }
    return px
  }
}

@Suite struct UpsideDownTests {
  @Test func turnedOverTwiceIsTheSame() {
    var s = LineSetup()
    s.lineX = 0.3
    s.zoneTop = 0.25
    let there = s.upsideDown
    #expect(there.lineX == 0.7 && there.zoneBottom == 0.75 && there.direction == .rightToLeft)
    #expect(abs(there.upsideDown.lineX - s.lineX) < 1e-12 && there.upsideDown.direction == s.direction)
  }

  /// The camera's frames don't turn with the phone, so the motion check reads them upside down.
  @Test func motionReadsTheSameEitherWayUp() throws {
    var scene = SyntheticScene()
    var setup = LineSetup()
    setup.lineX = 0.4
    let up = MotionGate(), over = MotionGate()
    var seen: [Int] = [], turnedSeen: [Int] = []
    for k in 0..<120 {
      let px = scene.frame(front: k < 40 ? nil : Double(k - 40) * 4)
      let turned = [UInt8](px.reversed())
      let t = Double(k) / 60
      let a = px.withUnsafeBufferPointer { up.process(time: t, luma: $0.baseAddress!, width: scene.width, height: scene.height, bytesPerRow: scene.width, setup: setup) }
      let b = turned.withUnsafeBufferPointer { over.process(time: t, luma: $0.baseAddress!, width: scene.width, height: scene.height, bytesPerRow: scene.width, setup: setup.upsideDown) }
      if a.line > 0.3 { seen.append(k) }
      if b.line > 0.3 { turnedSeen.append(k) }
    }
    // Pixels don't fall quite the same turned over, so the edges can be a frame out.
    let first = try #require(seen.first), last = try #require(seen.last)
    let turnedFirst = try #require(turnedSeen.first), turnedLast = try #require(turnedSeen.last)
    #expect(abs(first - turnedFirst) <= 1 && abs(last - turnedLast) <= 1)
    #expect(abs(seen.count - turnedSeen.count) <= 2)
  }
}

@Suite struct MotionTests {
  func run(setup: LineSetup, frames: Int, fps: Double, front: (Double) -> Double?, direction: Direction = .leftToRight) -> [DetectedCrossing] {
    var scene = SyntheticScene()
    let gate = MotionGate()
    let detector = CrossingDetector(setup: setup)
    var out: [DetectedCrossing] = []
    for k in 0..<frames {
      let t = Double(k) / fps
      let px = scene.frame(front: front(t), direction: direction)
      let m = px.withUnsafeBufferPointer { p in
        gate.process(time: t, luma: p.baseAddress!, width: scene.width, height: scene.height, bytesPerRow: scene.width, setup: setup)
      }
      out += detector.feedMotion(m)
    }
    return out
  }

  @Test func aBlockBreakingTheLineLikeABeam() throws {
    var setup = LineSetup()
    setup.mode = .motion
    // From 1 s in, the block's front edge moves 300 px a second from x = 0; the
    // line is at x = 160, so it gets there at about 1.53 s.
    let found = run(setup: setup, frames: 300, fps: 120) { t in t < 1 ? nil : (t - 1) * 300 }
    #expect(found.count == 1)
    let c = try #require(found.first)
    #expect(c.method == .motion)
    // The line is a few pixels wide: within a frame (8 ms) of the front edge reaching it.
    #expect(abs(c.time - (1 + 160.0 / 300)) < 0.01)
    #expect(c.y > 0.33 && c.y < 0.73)
  }

  @Test func theWrongWayIsIgnored() {
    var setup = LineSetup()
    setup.mode = .motion
    let found = run(setup: setup, frames: 300, fps: 120, front: { t in t < 1 ? nil : 320 - (t - 1) * 300 }, direction: .rightToLeft)
    #expect(found.isEmpty)
  }

  @Test func wakesForHeadsWhenSomethingComes() {
    var scene = SyntheticScene()
    let setup = LineSetup()
    let gate = MotionGate()
    let detector = CrossingDetector(setup: setup)
    var wokeAt: Double?
    for k in 0..<240 {
      let t = Double(k) / 120
      let px = scene.frame(front: t < 1 ? nil : (t - 1) * 300)
      let m = px.withUnsafeBufferPointer { p in
        gate.process(time: t, luma: p.baseAddress!, width: scene.width, height: scene.height, bytesPerRow: scene.width, setup: setup)
      }
      _ = detector.feedMotion(m)
      if wokeAt == nil, detector.isAwake(at: t) { wokeAt = t }
    }
    // The band starts 0.18 of the width before the line: well before the block reaches it.
    let w = try? #require(wokeAt)
    #expect(w != nil && w! > 1 && w! < 1 + 160.0 / 300 - 0.1)
  }

  @Test func headOrMotionPrefersTheHead() {
    var setup = LineSetup()
    setup.mode = .headOrMotion
    let d = CrossingDetector(setup: setup)
    // Motion first (the bow), the head's crossing found a little later.
    var out: [DetectedCrossing] = []
    out += d.feedMotion(MotionSample(time: 0, band: 0, line: 0, upstream: 0, downstream: 0))
    out += d.feedMotion(MotionSample(time: 0.5, band: 0.5, line: 0, upstream: 0.5, downstream: 0))
    out += d.feedMotion(MotionSample(time: 1.0, band: 0.5, line: 0.5, upstream: 0.5, downstream: 0))
    for k in 0..<20 {
      let t = 1.0 + Double(k) / 30
      out += d.feedHeads(time: t, heads: [HeadPoint(x: 0.4 + 0.5 * (t - 1), y: 0.5, size: 0.04, confidence: 0.9)])
    }
    out += d.feedMotion(MotionSample(time: 3, band: 0, line: 0, upstream: 0, downstream: 0))
    #expect(out.count == 1)
    #expect(out.first?.method == .head)
    #expect(abs((out.first?.time ?? 0) - 1.2) < 1e-6)
  }

  @Test func headOrMotionFallsBackToMotion() {
    var setup = LineSetup()
    setup.mode = .headOrMotion
    let d = CrossingDetector(setup: setup)
    var out: [DetectedCrossing] = []
    out += d.feedMotion(MotionSample(time: 0, band: 0, line: 0, upstream: 0, downstream: 0))
    out += d.feedMotion(MotionSample(time: 0.5, band: 0.5, line: 0, upstream: 0.5, downstream: 0))
    out += d.feedMotion(MotionSample(time: 1.0, band: 0.5, line: 0.5, upstream: 0.5, downstream: 0))
    #expect(out.isEmpty)
    out += d.feedMotion(MotionSample(time: 2.5, band: 0, line: 0, upstream: 0, downstream: 0))
    #expect(out.count == 1)
    #expect(out.first?.method == .motion)
  }

  @Test func refractoryStopsDoubleCounts() {
    var setup = LineSetup()
    setup.mode = .head
    let d = CrossingDetector(setup: setup)
    var out: [DetectedCrossing] = []
    // Two heads 0.3 s apart (a paddler and their reflection, say): one crossing.
    for k in 0..<60 {
      let t = Double(k) / 30
      out += d.feedHeads(time: t, heads: [
        HeadPoint(x: 0.1 + 0.5 * t, y: 0.4, size: 0.04, confidence: 0.9),
        HeadPoint(x: 0.1 + 0.5 * (t - 0.3), y: 0.8, size: 0.04, confidence: 0.9),
      ])
    }
    #expect(out.count == 1)
  }
}

/// Heads that drop out of sight, often right at the line.
@Suite struct LostHeadTests {
  /// Looks at a head `every` seconds from t = 0, going from 0.2 at `speed`, hidden while `hidden` says so.
  func run(
    speed: Double = 0.5, every: Double = 1.0 / 20, until: Double = 3, setup: LineSetup = LineSetup(), crossed: Bool = true,
    x: ((Double) -> Double)? = nil, hidden: (Double) -> Bool
  ) -> (found: [DetectedCrossing], lost: [LostHead]) {
    let tr = HeadTracker()
    var out: [DetectedCrossing] = []
    for k in 0..<Int(until / every) {
      let t = Double(k) * every
      let at = x?(t) ?? 0.2 + speed * t
      let seen = !hidden(t) && at < 0.8
      out += tr.add(time: t, heads: seen ? [HeadPoint(x: at, y: 0.5, size: 0.03, confidence: 0.9)] : [], setup: setup, crossed: { _ in crossed })
    }
    out += tr.tick(now: until + 5, setup: setup, crossed: { _ in crossed })
    return (out, tr.takeLost())
  }

  // At 0.5 widths a second from 0.2, the line at 0.5 is reached at 0.6 s.

  @Test func aShortDropoutAtTheLineIsAnOrdinaryTime() throws {
    let c = try #require(run { $0 > 0.52 && $0 < 0.68 }.found.first)
    #expect(abs(c.time - 0.6) < 1e-6)
    #expect(c.estimate == nil)
  }

  @Test func aLongerDropoutIsJoinedUpAndMarked() throws {
    let r = run { $0 > 0.42 && $0 < 0.78 }
    #expect(r.found.count == 1)
    let c = try #require(r.found.first)
    #expect(abs(c.time - 0.6) < 1e-6)
    guard case .across(let gap)? = c.estimate else { Issue.record("not marked as estimated"); return }
    #expect(abs(gap - 0.4) < 1e-6)
    #expect(c.raw.hasSuffix("est=across 0.40s"))
  }

  @Test func lostBeforeTheLineForGood() throws {
    let r = run { $0 > 0.42 }
    #expect(r.found.count == 1)
    let c = try #require(r.found.first)
    #expect(abs(c.time - 0.6) < 1e-6)
    guard case .ahead(let gap)? = c.estimate else { Issue.record("not marked as estimated"); return }
    #expect(abs(gap - 0.2) < 1e-6)
    #expect(r.lost.isEmpty)
  }

  @Test func lostThenSeenAgainLongAfterTheLineIsTimedOnce() throws {
    let r = run { $0 > 0.42 && $0 < 1.1 }
    #expect(r.found.count == 1)
    #expect(abs(try #require(r.found.first).time - 0.6) < 1e-6)
  }

  @Test func noEstimateUnlessSomethingWentThroughTheLine() {
    let r = run(crossed: false) { $0 > 0.42 }
    #expect(r.found.isEmpty)
    #expect(r.lost.map(\.reason) == [.nothingCrossed])
    #expect(abs(r.lost[0].distance - 0.1) < 1e-6)
  }

  @Test func someoneWhoStopsShortIsNotTimed() {
    // Slows to a stop at 0.46 and is then lost.
    let r = run(x: { t in t < 0.4 ? 0.2 + 0.6 * t : min(0.46, 0.44 + 0.1 * (t - 0.4)) }) { $0 > 0.8 }
    #expect(r.found.isEmpty)
    #expect(r.lost.map(\.reason) == [.notSteady])
  }

  @Test func someoneWhoTurnsBackIsNotTimed() {
    let r = run(x: { t in t < 0.5 ? 0.2 + 0.5 * t : 0.45 - 0.5 * (t - 0.5) }) { $0 > 0.7 }
    #expect(r.found.isEmpty)
  }

  @Test func lostTooEarlyOrBarelySeenIsNotTimed() {
    let early = run { $0 > 0.12 }
    #expect(early.found.isEmpty)
    #expect(early.lost.isEmpty) // far from the line: nothing to say
    let once = run { !($0 > 0.47 && $0 < 0.52) }
    #expect(once.found.isEmpty)
    #expect(once.lost.map(\.reason) == [.tooFewLooks])
  }

  @Test func fastHeadsOnASlowPhoneStayJoinedUp() throws {
    // Eight looks a second at someone crossing the picture in under a second: 0.15 between looks,
    // more than a head's reach from where it was last seen.
    let c = try #require(run(speed: 1.2, every: 0.125) { _ in false }.found.first)
    #expect(abs(c.time - 0.25) < 1e-6)
  }

  @Test func aSlowPhoneIsGivenTimeToCatchUp() {
    // The picture has moved on by a second, but nothing after the head's last sighting has been looked at yet.
    let tr = HeadTracker()
    for k in 0..<9 { _ = tr.add(time: Double(k) * 0.05, heads: [HeadPoint(x: 0.2 + 0.025 * Double(k), y: 0.5, size: 0.03, confidence: 0.9)], setup: LineSetup()) }
    #expect(tr.tick(now: 1.1, setup: LineSetup()).isEmpty)
    // Then it's found past the line after all: an ordinary time.
    var out: [DetectedCrossing] = []
    for k in 9..<16 { out += tr.add(time: Double(k) * 0.05, heads: [HeadPoint(x: 0.2 + 0.025 * Double(k), y: 0.5, size: 0.03, confidence: 0.9)], setup: LineSetup()) }
    #expect(out.count == 1 && out[0].estimate == nil)
  }

  @Test func goodCrossingsSayHowFarOutAnEstimateWouldHaveBeen() throws {
    let c = try #require(run { _ in false }.found.first)
    #expect(abs(try #require(c.check)) < 1e-6)
    #expect(c.raw.contains("chk="))
  }

  @Test func theDetectorOnlyEstimatesWhenThePictureShowsSomethingCrossing() {
    for through in [true, false] {
      let d = CrossingDetector(setup: LineSetup())
      var out: [DetectedCrossing] = []
      for k in 0..<240 {
        let t = Double(k) / 60
        let on = through && t > 0.5 && t < 0.9
        out += d.feedMotion(MotionSample(time: t, band: t < 1.5 ? 0.4 : 0, line: on ? 0.5 : 0, upstream: t < 0.8 ? 0.4 : 0, downstream: on ? 0.5 : 0))
        if k % 3 == 0 { out += d.feedHeads(time: t, heads: t < 0.45 ? [HeadPoint(x: 0.2 + 0.5 * t, y: 0.5, size: 0.03, confidence: 0.9)] : []) }
      }
      #expect(out.count == (through ? 1 : 0))
      #expect(d.takeLost().count == (through ? 0 : 1))
    }
  }

  /// How good estimates are on heads that bob and surge, seen 12 times a second.
  @Test func estimatesAreCloseOnUnevenMovement() {
    var rng = SeededRandom(state: 21)
    var errors: [Double] = [], missed = 0
    for _ in 0..<300 {
      let v = Double.random(in: 0.25...0.9, using: &rng), phase = Double.random(in: 0...6.28, using: &rng)
      let start = Double.random(in: 0.15...0.25, using: &rng)
      // Speed surges about 10% either way with each stroke, 1.2 strokes a second.
      let x = { (t: Double) in start + v * t + v * 0.1 / 7.5 * sin(7.5 * t + phase) }
      var truth = 0.0
      while x(truth) < 0.5 { truth += 0.0005 }
      let blind = Double.random(in: 0.05...0.25, using: &rng)
      let r = run(every: 1.0 / 12, x: { x($0) + Double.random(in: -0.003...0.003, using: &rng) }) { $0 > truth - blind }
      if let c = r.found.first { errors.append(abs(c.time - truth)) } else { missed += 1 }
    }
    errors.sort()
    let mid = errors[errors.count / 2], p95 = errors[errors.count * 95 / 100]
    print("estimates: \(errors.count) of 300, half within \(mid) s, 95% within \(p95) s, none for \(missed)")
    #expect(mid < 0.03)
    #expect(p95 < 0.08)
    #expect(missed < 60)
  }
}
