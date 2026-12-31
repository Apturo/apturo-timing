import Testing
@testable import CameraKit

@Suite struct HeadSpeedTests {
  /// How many of 40 crossings the real tracker records when it looks every `every` seconds, timed
  /// properly and estimated. The looks fall at a different moment each time.
  func recorded(every: Double, speed: Double, size: Double) -> (seen: Int, estimated: Int) {
    var seen = 0, estimated = 0
    for n in 0..<40 {
      let tracker = HeadTracker(), setup = LineSetup()
      var out: [DetectedCrossing] = []
      var t = every * Double(n) / 40
      while speed * t < 1 {
        // As on the phone, only 0.3 of the picture either side of the line is searched.
        let x = speed * t
        out += tracker.add(time: t, heads: (0.2...0.8).contains(x) ? [HeadPoint(x: x, y: 0.5, size: size, confidence: 0.9)] : [], setup: setup)
        t += every
      }
      out += tracker.tick(now: t + 5, setup: setup)
      if out.count == 1 { if out[0].estimate == nil { seen += 1 } else { estimated += 1 } }
    }
    return (seen, estimated)
  }

  @Test(arguments: [(0.3, 0.02), (0.5, 0.02), (0.8, 0.03), (1.2, 0.04)])
  func atTheMinimumEveryoneIsTimedProperly(speed: Double, size: Double) {
    #expect(recorded(every: HeadSpeed.good, speed: speed, size: size).seen == 40)
    #expect(recorded(every: HeadSpeed.minimum, speed: speed, size: size).seen == 40)
  }

  @Test func pastTheMinimumEveryTimeIsAnEstimateAndFastOnesAreMissed() {
    #expect(recorded(every: 0.3, speed: 0.5, size: 0.04) == (0, 40))
    let fast = recorded(every: 0.3, speed: 1.2, size: 0.04)
    #expect(fast.seen == 0 && fast.estimated < 40)
    #expect(HeadSpeed.verdict(0.3) == .tooSlow)
  }

  func measured(busy: Double, wait: Double) -> HeadSpeed {
    var s = HeadSpeed()
    for _ in 0..<HeadSpeed.warmUp { s.look(busy: 3, wait: wait) }  // loading the model doesn't count
    for _ in 0..<HeadSpeed.enough { s.look(busy: busy, wait: wait) }
    return s
  }

  @Test func verdicts() {
    #expect(measured(busy: 0.05, wait: 0.025).verdict == .good)
    #expect(measured(busy: 0.13, wait: 0.025).verdict == .borderline)
    #expect(measured(busy: 0.25, wait: 0.025).verdict == .tooSlow)
  }

  @Test func checksUntilItHasEnough() {
    var s = HeadSpeed()
    s.frame(0)
    for _ in 0..<(HeadSpeed.warmUp + HeadSpeed.enough - 1) { s.look(busy: 0.05, wait: 0.025) }
    #expect(s.checking && s.verdict == nil)
    s.look(busy: 0.05, wait: 0.025)
    #expect(s.verdict == .good)
    s.reset()
    #expect(s.checking && s.betweenLooks == nil)
  }

  @Test func aPhoneThatHardlyLooksIsTooSlow() {
    var s = HeadSpeed()
    s.frame(100)
    s.look(busy: 4, wait: 0.025)
    s.frame(104.9)
    #expect(s.verdict == nil)
    s.frame(105)
    #expect(s.verdict == .tooSlow)
  }

  @Test func oneSlowLookDoesNotChangeTheVerdictButManyDo() {
    var s = measured(busy: 0.05, wait: 0.025)
    s.look(busy: 0.9, wait: 0.025)
    #expect(s.verdict == .good)
    for _ in 0..<15 { s.look(busy: 0.3, wait: 0.025) }
    #expect(s.verdict == .tooSlow)
  }
}
