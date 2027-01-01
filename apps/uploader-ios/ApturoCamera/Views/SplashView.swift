import CameraKit
import SwiftUI

/// The opening screen, every time the app starts: Apturo's mark and line, then how this phone
/// times. Either way up.
struct SplashView: View {
  @Environment(AppModel.self) private var model

  /// apturo.app, tagged with where the link was (no trackers: the link only carries these tags).
  static let apturoLink = URL(string: "https://apturo.app/?utm_source=apturo-timing&utm_medium=uploader&utm_content=ios-opening")!

  /// The website: how the phones, the ledger and the race fit together.
  static let howItWorks = URL(string: "https://slalom.apturo.app/timing.html")!

  var body: some View {
    GeometryReader { geo in
      let wide = geo.size.width > geo.size.height
      let layout = wide
        ? AnyLayout(HStackLayout(alignment: .center, spacing: 44))
        : AnyLayout(VStackLayout(alignment: .center, spacing: 36))
      ScrollView {
        layout {
          brand(wide: wide)
          choices
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 20)
        .frame(maxWidth: .infinity, minHeight: geo.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
  }

  private func brand(wide: Bool) -> some View {
    VStack(alignment: wide ? .leading : .center, spacing: 14) {
      HStack(spacing: 14) {
        ApturoMark().fill(.white).frame(width: 58, height: 58)
        Text("Apturo").font(.system(size: 50, weight: .bold, design: .rounded))
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("Apturo")
      Text("Uploader").font(.title.weight(.semibold))
      Link(destination: Self.apturoLink) {
        Text("Free timing from Apturo, the coaching marketplace for every sport \(Image(systemName: "arrow.up.right"))")
          .font(.callout)
          .multilineTextAlignment(wide ? .leading : .center)
      }
      .foregroundStyle(.secondary)
      Link(destination: Self.howItWorks) {
        Text("How it works \(Image(systemName: "arrow.up.right"))").font(.callout.weight(.semibold))
          .padding(.vertical, 8)
          .contentShape(Rectangle())
      }
    }
    .frame(maxWidth: 380, alignment: wide ? .leading : .center)
  }

  private var choices: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("How will this phone time?").font(.headline)
      ModeCard(
        mode: .camera, icon: "camera.viewfinder", title: "Camera + Tap",
        text: "Stand the phone on the start or finish line. It records a time when a head crosses, and you tap for any it misses. Landscape.")
      ModeCard(
        mode: .tap, icon: "hand.tap.fill", title: "Tap only",
        text: "A big button to tap as each competitor crosses, like a push button. Good as a backup, or with nowhere to stand the phone. Portrait.")
    }
    .frame(maxWidth: 440)
  }
}

/// One of the two choices: a big button.
struct ModeCard: View {
  @Environment(AppModel.self) private var model
  let mode: TimingMode
  let icon: String
  let title: String
  let text: String

  /// The camera check failed last time. It can still be opened, which checks again.
  private var tooSlow: Bool { mode == .camera && model.settings.cameraTooSlow == true }

  var body: some View {
    Button { model.choose(mode) } label: {
      HStack(alignment: .center, spacing: 16) {
        Image(systemName: icon)
          .font(.system(size: 30, weight: .semibold))
          .frame(width: 60, height: 60)
          .background(Color.accentColor.opacity(0.16), in: RoundedRectangle(cornerRadius: 14))
          .foregroundStyle(Color.accentColor)
        VStack(alignment: .leading, spacing: 4) {
          if tooSlow {
            Text("TOO SLOW ON THIS PHONE").font(.caption2.weight(.bold)).foregroundStyle(.yellow)
          } else if model.settings.lastMode == mode {
            Text("LAST TIME").font(.caption2.weight(.bold)).foregroundStyle(Color.accentColor)
          }
          Text(title).font(.title3.bold()).foregroundStyle(.primary)
          Text(tooSlow ? "It couldn't find heads often enough when it was last checked. Open it to check again, or use Tap only." : text).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 0)
        Image(systemName: "chevron.right").foregroundStyle(.tertiary)
      }
      .padding(16)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 18))
      .overlay(RoundedRectangle(cornerRadius: 18).stroke(.white.opacity(model.settings.lastMode == mode ? 0.35 : 0.12)))
      .contentShape(RoundedRectangle(cornerRadius: 18))
    }
    .buttonStyle(.plain)
  }
}

/// Apturo's mark (from apturo.app/logo): six blades round a dot, in one colour.
struct ApturoMark: Shape {
  func path(in rect: CGRect) -> Path {
    // Drawn on the logo's own 220-unit square, centred: blades from radius 100 in to 38, a dot of 15.
    let s = min(rect.width, rect.height) / 220
    let c = CGPoint(x: rect.midX, y: rect.midY)
    func at(_ deg: Double, _ r: Double) -> CGPoint {
      CGPoint(x: c.x + cos(deg * .pi / 180) * r * s, y: c.y + sin(deg * .pi / 180) * r * s)
    }
    var p = Path()
    for k in 0..<6 {
      let a = -90 + Double(k) * 60
      p.move(to: at(a, 100))
      for i in 1...24 { p.addLine(to: at(a + 60 * Double(i) / 24, 100)) }
      p.addLine(to: at(a + 60, 38))
      p.closeSubpath()
    }
    p.addEllipse(in: CGRect(x: c.x - 15 * s, y: c.y - 15 * s, width: 30 * s, height: 30 * s))
    return p
  }
}
