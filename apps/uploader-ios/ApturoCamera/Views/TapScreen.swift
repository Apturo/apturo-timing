import CameraKit
import SwiftUI
import UIKit

/// Tap only: no camera, just a big button tapped as each competitor crosses, like a push button.
/// Portrait, one-handed. Each tap goes to the ledger on channel C1, as a manual time.
struct TapScreen: View {
  @Environment(AppModel.self) private var model
  @State private var showTimes = false
  @State private var showSettings = false
  @State private var pairingHidden = false

  var body: some View {
    GeometryReader { geo in
      ZStack {
        VStack(spacing: 14) {
          header
          StatusBar().frame(maxWidth: .infinity, alignment: .leading)
          Spacer(minLength: 8)
          lastTime
          Spacer(minLength: 8)
          TapButton(size: min(geo.size.width - 40, geo.size.height * 0.48), enabled: true)
          Text("Tap the moment each competitor crosses the line. Times go to the ledger on channel \(CameraChannel.tap) as manual times.")
            .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
            .padding(.horizontal, 12)
          recent
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 8)
        if let code = model.status.pairingCode, !pairingHidden {
          Color.black.opacity(0.5).ignoresSafeArea()
          PairingCard(code: code) { pairingHidden = true }
            .padding(16)
        }
      }
    }
    .sheet(isPresented: $showTimes) { CrossingsView() }
    .sheet(isPresented: $showSettings) { SettingsView() }
    .onChange(of: model.status.pairingCode) { _, c in if c != nil { pairingHidden = false } }
  }

  private var header: some View {
    HStack(spacing: 10) {
      Label("Tap only", systemImage: "hand.tap.fill")
        .font(.headline)
      Spacer()
      Button { showTimes = true } label: {
        Label("\(model.crossings.count)", systemImage: "list.bullet").font(.callout.monospacedDigit())
      }
      .buttonStyle(.bordered)
      .accessibilityLabel("Times")
      Button { showSettings = true } label: {
        Image(systemName: "gearshape.fill").font(.title3)
      }
      .buttonStyle(.bordered)
      .accessibilityLabel("Settings")
    }
  }

  private var lastTime: some View {
    VStack(spacing: 2) {
      if let last = model.crossings.first {
        Text(last.deviceTime)
          .font(.system(size: 44, weight: .semibold, design: .monospaced))
          .minimumScaleFactor(0.6).lineLimit(1)
        Text(last.headline + (model.isDelivered(last) ? " · ledger has it ✓" : " · waiting to send"))
          .font(.subheadline).foregroundStyle(.secondary)
      } else {
        Text("--:--:--.---")
          .font(.system(size: 44, weight: .semibold, design: .monospaced))
          .foregroundStyle(.tertiary)
        Text("No times yet").font(.subheadline).foregroundStyle(.secondary)
      }
    }
    .accessibilityElement(children: .combine)
  }

  /// The few times before the last, so a missed or double tap is easy to spot.
  private var recent: some View {
    let earlier = Array(model.crossings.dropFirst().prefix(3))
    return VStack(spacing: 4) {
      ForEach(earlier) { r in
        HStack {
          Text(r.deviceTime).font(.callout.monospaced())
          Spacer()
          Text(r.headline).font(.caption).foregroundStyle(.secondary)
          Image(systemName: model.isDelivered(r) ? "checkmark" : "clock")
            .font(.caption).foregroundStyle(model.isDelivered(r) ? .green : .secondary)
        }
      }
    }
    .frame(minHeight: 70, alignment: .top)
  }
}

/// The Tap button. The time is taken when the finger touches it, not when it lifts, using the
/// touch's own timestamp: a press can last a tenth of a second or more.
struct TapButton: View {
  @Environment(AppModel.self) private var model
  var size: CGFloat
  var enabled: Bool
  @State private var pressing = false

  var body: some View {
    let flash = model.flashing && enabled
    ZStack {
      Circle()
        .fill(enabled ? Color.purple : Color.gray.opacity(0.35))
        .shadow(color: .purple.opacity(enabled ? 0.45 : 0), radius: size * 0.06)
      Circle()
        .stroke(.white.opacity(flash || pressing ? 0.95 : 0.25), lineWidth: flash ? max(6, size * 0.03) : 2)
      Text("Tap")
        .font(.system(size: size * 0.22, weight: .bold, design: .rounded))
        .foregroundStyle(enabled ? .white : .secondary)
    }
    .frame(width: size, height: size)
    .scaleEffect(pressing ? 0.96 : 1)
    .brightness(pressing ? 0.12 : 0)
    .animation(.easeOut(duration: 0.08), value: pressing)
    .animation(.easeOut(duration: 0.3), value: flash)
    .overlay {
      TouchDownArea(enabled: enabled) { host in
        model.tap(at: host)
      } onPressing: { pressing = $0 }
    }
    .accessibilityElement()
    .accessibilityLabel("Tap")
    .accessibilityAddTraits(.isButton)
    .accessibilityHint(enabled ? "Records a time" : "Records a time while recording")
    .accessibilityAction { if enabled { model.tap() } }
  }
}

/// A round area that reports each finger as it touches down, with the touch's timestamp on the host clock.
struct TouchDownArea: UIViewRepresentable {
  var enabled: Bool
  var onPress: (Double) -> Void
  var onPressing: (Bool) -> Void

  final class Pad: UIView {
    var enabled = true
    var onPress: ((Double) -> Void)?
    var onPressing: ((Bool) -> Void)?
    private var down = 0

    override init(frame: CGRect) {
      super.init(frame: frame)
      backgroundColor = .clear
      isMultipleTouchEnabled = true
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// Only the circle counts, not the corners of its square.
    override func point(inside p: CGPoint, with event: UIEvent?) -> Bool {
      let r = min(bounds.width, bounds.height) / 2
      return hypot(p.x - bounds.midX, p.y - bounds.midY) <= r
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
      down += touches.count
      onPressing?(enabled)
      guard enabled else { return }
      for t in touches { onPress?(pressTime(touchTimestamp: t.timestamp)) }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { lift(touches) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { lift(touches) }

    private func lift(_ touches: Set<UITouch>) {
      down = max(0, down - touches.count)
      if down == 0 { onPressing?(false) }
    }
  }

  func makeUIView(context: Context) -> Pad {
    let p = Pad()
    update(p)
    return p
  }

  func updateUIView(_ p: Pad, context: Context) { update(p) }

  private func update(_ p: Pad) {
    p.enabled = enabled
    p.onPress = onPress
    p.onPressing = onPressing
  }
}

extension CrossingRecord {
  /// What made this time, in a few words.
  var headline: String {
    switch kind {
    case .head: estimated == true ? "Head crossed, estimated" : "Head crossed"
    case .motion: "Something crossed"
    case .tap: "Tapped"
    case .test: "Test impulse"
    case .simulated: "Simulated \(channel ?? "")"
    case .lost: "Lost near the line"
    }
  }
}
