import AVFoundation
import CameraKit
import SwiftUI

/// The camera with its line. Stopped: line it up. Recording: it times.
struct CameraScreen: View {
  @Environment(AppModel.self) private var model
  @State private var showTimes = false
  @State private var showSettings = false
  @State private var pairingHidden = false

  private var aspect: CGFloat {
    let s = model.stats
    guard s.width > 0, s.height > 0 else { return 16 / 9 }
    return CGFloat(s.width) / CGFloat(s.height)
  }

  var body: some View {
    GeometryReader { geo in
      let rect = fitted(aspect: aspect, in: geo.size)
      ZStack(alignment: .topLeading) {
        Color.black.ignoresSafeArea()
        PreviewView(session: model.camera.session) { model.camera.upsideDown = $0 }
          .frame(width: rect.width, height: rect.height)
          .position(x: rect.midX, y: rect.midY)
        LineOverlay(rect: rect)
        if model.dimmed {
          Color.black.opacity(0.85)
            .ignoresSafeArea()
            .onTapGesture { model.undim() }
          Text("Timing. Tap anywhere to see the camera.")
            .font(.headline).foregroundStyle(.secondary)
            .position(x: geo.size.width / 2, y: geo.size.height / 2)
            .allowsHitTesting(false)
        }
        StatusBar()
          .padding(.leading, 12)
          .padding(.top, 8)
          .padding(.trailing, Self.controlsWidth + 12)
        controls
          .frame(width: Self.controlsWidth)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
          .padding(.trailing, 12)
        lastTime
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
          .padding(.leading, 14)
          .padding(.bottom, 10)
        if !model.recording {
          hint
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .padding(.top, 48)
            .padding(.leading, 12)
            .padding(.trailing, Self.controlsWidth + 24)
        }
        if let code = model.status.pairingCode, !pairingHidden {
          PairingCard(code: code) { pairingHidden = true }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        if model.tooSlow && !model.recording { tooSlow }
        if model.cameraAllowed == false { noCamera }
      }
    }
    .ignoresSafeArea(edges: .vertical)
    .persistentSystemOverlays(.hidden)
    .statusBarHidden()
    .sheet(isPresented: $showTimes) { CrossingsView() }
    .sheet(isPresented: $showSettings) { SettingsView() }
    .onChange(of: model.status.pairingCode) { _, c in if c != nil { pairingHidden = false } }
  }

  // MARK: - Pieces

  /// The column of buttons on the right; the status bar and hint stop short of it.
  private static let controlsWidth: CGFloat = 130

  private var controls: some View {
    VStack(spacing: 14) {
      HStack(spacing: 10) {
        Button { showSettings = true } label: {
          Image(systemName: "gearshape.fill").font(.title3).frame(width: 40, height: 40)
        }
        .buttonStyle(.bordered).clipShape(Circle())
        .accessibilityLabel("Settings")

        Button { showTimes = true } label: {
          VStack(spacing: 0) {
            Image(systemName: "list.bullet").font(.callout)
            Text("\(model.crossings.count)").font(.caption2.monospacedDigit())
          }
          .frame(width: 40, height: 40)
        }
        .buttonStyle(.bordered).clipShape(Circle())
        .accessibilityLabel("Times")
      }

      TapButton(size: 96, enabled: model.recording)

      Button { model.setRecording(!model.recording) } label: {
        Label(model.recording ? "Stop" : "Record", systemImage: model.recording ? "stop.fill" : "record.circle")
          .font(.headline).frame(width: 110, height: 40)
      }
      .buttonStyle(.borderedProminent)
      .tint(model.recording ? .gray : .red)
      .disabled(!model.recording && (model.tooSlow || model.checkingSpeed))

      if model.recording && !model.dimmed {
        Button("Dim screen", systemImage: "moon.fill") { model.dim() }
          .font(.footnote).buttonStyle(.bordered)
      }
    }
  }

  private var lastTime: some View {
    Group {
      if let last = model.crossings.first {
        VStack(alignment: .leading, spacing: 0) {
          Text(last.deviceTime).font(.system(size: 34, weight: .semibold, design: .monospaced))
          Text(last.headline + (model.isDelivered(last) ? " · ledger has it ✓" : " · waiting to send"))
            .font(.caption).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(.black.opacity(0.55), in: RoundedRectangle(cornerRadius: 10))
      }
    }
    .allowsHitTesting(false) // The zone handles can sit underneath.
  }

  private var hintText: String {
    if model.checkingSpeed { return "Checking that this phone is fast enough to time with its camera…" }
    if model.stats.speed == .borderline {
      return "This phone is only just fast enough. It can miss people or only estimate their times, so have someone tap for each one too."
    }
    return "Drag the green line onto the finish line, and the dashed lines to the top and bottom of where competitors pass. Then Record."
  }

  private var hint: some View {
    Text(hintText)
      .font(.callout)
      .multilineTextAlignment(.center)
      .frame(maxWidth: 460)
      .padding(10)
      .background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 10))
      .allowsHitTesting(false)
  }

  /// Below the minimum: say so plainly, and offer what does work.
  private var tooSlow: some View {
    VStack(spacing: 12) {
      Text("This phone is too slow for camera timing").font(.title2.bold())
      Text("It would miss people, and only estimate the times of others. "
        + (model.stats.betweenLooksMs.map { String(format: "It looks for heads every %.0f ms, and needs to manage %.0f ms or less. ", $0, HeadSpeed.minimum * 1000) } ?? "")
        + "Tap only works well on any phone.")
        .foregroundStyle(.secondary)
      Button("Use Tap only") { model.choose(.tap) }
        .buttonStyle(.borderedProminent)
      HStack(spacing: 24) {
        Button("Check again") { model.checkSpeed() }
        Button("Back") { model.choose(nil) }
      }
      Text("If it's hot, let it cool. If it's in Low Power Mode, turn that off. Then check again.")
        .font(.footnote).foregroundStyle(.secondary)
    }
    .multilineTextAlignment(.center)
    .frame(maxWidth: 440)
    .padding(24)
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(.black.opacity(0.6))
  }

  private var noCamera: some View {
    VStack(spacing: 12) {
      Text("Apturo Uploader needs the camera").font(.title2.bold())
      Text("Allow it in Settings › Apturo Uploader › Camera.").foregroundStyle(.secondary)
      Button("Open Settings") {
        if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
      }
      .buttonStyle(.borderedProminent)
    }
    .padding(24)
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

/// The largest rectangle of `aspect` that fits in `size`, centred: where the camera picture is drawn.
func fitted(aspect: CGFloat, in size: CGSize) -> CGRect {
  guard size.width > 0, size.height > 0 else { return .zero }
  var w = size.width, h = size.width / aspect
  if h > size.height { h = size.height; w = h * aspect }
  return CGRect(x: (size.width - w) / 2, y: (size.height - h) / 2, width: w, height: h)
}

/// The camera picture, as the sensor sees it in landscape: no cropping, so the overlay lines up exactly.
struct PreviewView: UIViewRepresentable {
  let session: AVCaptureSession
  /// Whether the screen is in the landscape where the camera's frames are upside down.
  let onTurn: (Bool) -> Void

  final class LayerView: UIView {
    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
    var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    private var observer: NSObjectProtocol?
    private var turning: NSKeyValueObservation?
    var onTurn: ((Bool) -> Void)?
    private var angle: CGFloat = 0

    /// Turning the phone over to the other landscape changes no sizes, so nothing is laid out
    /// again: watch the scene itself.
    override func didMoveToWindow() {
      super.didMoveToWindow()
      turning = window?.windowScene?.observe(\.effectiveGeometry, options: [.initial]) { [weak self] scene, _ in
        MainActor.assumeIsolated { self?.turned(scene.effectiveGeometry.interfaceOrientation) }
      }
    }

    private func turned(_ o: UIInterfaceOrientation) {
      guard o.isLandscape else { return }  // still on its way round from portrait
      angle = o == .landscapeLeft ? 180 : 0
      keepLandscape()
      onTurn?(o == .landscapeLeft)
    }

    /// The preview shows the sensor's landscape picture, turned over when the screen is, so it's
    /// upright and the overlay lines up. The layer's connection only exists once
    /// the session has its camera, so this is applied again whenever the session starts
    /// and on every layout, not just when the view is made.
    func keepLandscape() {
      if let c = preview.connection, c.isVideoRotationAngleSupported(angle), c.videoRotationAngle != angle {
        c.videoRotationAngle = angle
      }
    }

    func watch(_ session: AVCaptureSession) {
      observer = NotificationCenter.default.addObserver(
        forName: AVCaptureSession.didStartRunningNotification, object: session, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.keepLandscape() }
      }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      keepLandscape()
    }

    deinit { if let observer { NotificationCenter.default.removeObserver(observer) } }
  }

  func makeUIView(context: Context) -> LayerView {
    let v = LayerView()
    v.onTurn = onTurn
    v.preview.session = session
    v.preview.videoGravity = .resizeAspect
    v.backgroundColor = .black
    v.watch(session)
    v.keepLandscape()
    return v
  }

  func updateUIView(_ v: LayerView, context: Context) {
    v.keepLandscape()
  }
}

/// The line, the zone, the direction of travel and the heads the phone sees.
struct LineOverlay: View {
  @Environment(AppModel.self) private var model
  let rect: CGRect

  var body: some View {
    let s = model.settings.setup
    let x = rect.minX + s.lineX * rect.width
    let top = rect.minY + s.zoneTop * rect.height
    let bottom = rect.minY + s.zoneBottom * rect.height
    let flashing = model.flashing
    ZStack {
      // Outside the zone is shaded: nothing there counts.
      Rectangle().fill(.black.opacity(0.45))
        .frame(width: rect.width, height: max(0, top - rect.minY))
        .position(x: rect.midX, y: (rect.minY + top) / 2)
      Rectangle().fill(.black.opacity(0.45))
        .frame(width: rect.width, height: max(0, rect.maxY - bottom))
        .position(x: rect.midX, y: (bottom + rect.maxY) / 2)
      zoneEdge(y: top, isTop: true)
      zoneEdge(y: bottom, isTop: false)

      // The line.
      Rectangle()
        .fill(flashing ? Color.white : Color.green)
        .frame(width: flashing ? 6 : 3, height: rect.height)
        .position(x: x, y: rect.midY)
        .shadow(color: .black.opacity(0.6), radius: 2)
        .animation(.easeOut(duration: 0.3), value: flashing)
      Rectangle().fill(.clear).contentShape(Rectangle())
        .frame(width: 60, height: rect.height)
        .position(x: x, y: rect.midY)
        .gesture(DragGesture(minimumDistance: 0).onChanged { g in
          guard !model.recording else { return }
          model.settings.setup.lineX = min(0.95, max(0.05, (g.location.x - rect.minX) / rect.width))
        })
        .allowsHitTesting(!model.recording)

      // Direction of travel.
      Button {
        model.settings.setup.direction = s.direction == .leftToRight ? .rightToLeft : .leftToRight
      } label: {
        Image(systemName: s.direction == .leftToRight ? "arrow.right" : "arrow.left")
          .font(.title2.bold())
          .padding(10)
          .background(.black.opacity(0.6), in: Capsule())
      }
      .disabled(model.recording)
      // Below the zone: the status bar and the hint use the top.
      .position(x: x, y: min(rect.maxY - 30, bottom + 28))

      // Heads, while lining up (or always, if asked).
      if model.settings.showDetections {
        ForEach(Array(model.heads.enumerated()), id: \.offset) { _, h in
          Circle()
            .stroke(Color.yellow, lineWidth: 2)
            .frame(width: max(14, h.size * rect.width), height: max(14, h.size * rect.width))
            .position(x: rect.minX + h.x * rect.width, y: rect.minY + h.y * rect.height)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func zoneEdge(y: CGFloat, isTop: Bool) -> some View {
    ZStack {
      Path { p in
        p.move(to: CGPoint(x: rect.minX, y: y))
        p.addLine(to: CGPoint(x: rect.maxX, y: y))
      }
      .stroke(.white.opacity(0.8), style: StrokeStyle(lineWidth: 1.5, dash: [8, 6]))
      if !model.recording {
        Capsule().fill(.white.opacity(0.9))
          .frame(width: 44, height: 8)
          .position(x: rect.minX + 40, y: y)
      }
      Rectangle().fill(.clear).contentShape(Rectangle())
        .frame(width: rect.width, height: 36)
        .position(x: rect.midX, y: y)
        .gesture(DragGesture(minimumDistance: 0).onChanged { g in
          guard !model.recording else { return }
          let v = (g.location.y - rect.minY) / rect.height
          if isTop {
            model.settings.setup.zoneTop = min(model.settings.setup.zoneBottom - 0.1, max(0, v))
          } else {
            model.settings.setup.zoneBottom = max(model.settings.setup.zoneTop + 0.1, min(1, v))
          }
        })
        .allowsHitTesting(!model.recording)
    }
  }
}
