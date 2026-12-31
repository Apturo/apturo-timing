import CameraKit
import SwiftUI

/// Small chips along the top: the ledger, the clock and, with the camera, the camera, heat and level.
struct StatusBar: View {
  @Environment(AppModel.self) private var model

  var body: some View {
    HStack(spacing: 8) {
      ledger
      clock
      if model.mode == .camera {
        camera
        if model.thermal == .serious || model.thermal == .critical {
          Chip(text: model.thermal == .critical ? "Too hot" : "Hot: 60 fps", icon: "thermometer.high", tone: .warn)
        }
      }
      if model.mode == .camera {
        switch model.stats.speed {
        case .tooSlow: Chip(text: "Too slow: tap each one", icon: "speedometer", tone: .bad)
        case .borderline: Chip(text: "Only just fast enough: tap too", icon: "speedometer", tone: .warn)
        default: EmptyView()
        }
      }
      if model.mode == .camera, !model.recording, let t = model.tilt {
        let off = abs(t)
        Chip(text: off < 1 ? "Level" : String(format: "Tilted %.0f°", off), icon: "level", tone: off < 1 ? .good : off < 3 ? .plain : .warn)
      }
    }
  }

  private var ledger: some View {
    let s = model.status
    let name = s.uploaderName ?? model.settings.name
    if s.keyRefused { return Chip(text: "Key refused: pair again in Settings", icon: "xmark.octagon", tone: .bad) }
    if s.pairingCode != nil { return Chip(text: "Not paired yet", icon: "link", tone: .warn) }
    if let e = s.lastError, s.queued > 0 || s.lastLedgerContact == nil {
      return Chip(text: "\(s.queued) waiting · \(e)", icon: "icloud.slash", tone: .warn)
    }
    if s.queued > 0 { return Chip(text: "\(name) · sending \(s.queued)", icon: "arrow.up.circle", tone: .plain) }
    if s.lastLedgerContact == nil { return Chip(text: "Connecting…", icon: "icloud", tone: .plain) }
    return Chip(text: name, icon: "checkmark.icloud", tone: .good)
  }

  private var clock: some View {
    let s = model.status
    if s.clockSynced, let u = s.clockUncertaintyMs {
      return Chip(text: String(format: "Clock ±%.0f ms", max(1, u)), icon: "clock", tone: u < 50 ? .good : .warn)
    }
    return Chip(text: "Clock not synced", icon: "clock.badge.exclamationmark", tone: .warn)
  }

  private var camera: some View {
    let fps = Int(model.stats.fps.rounded())
    let tone: Chip.Tone = model.cameraRate > 0 && fps < model.cameraRate / 2 ? .warn : .plain
    return Chip(text: "\(fps) fps" + (model.stats.awake ? " · looking" : ""), icon: "camera", tone: tone)
  }
}

struct Chip: View {
  enum Tone { case plain, good, warn, bad }
  let text: String
  let icon: String
  var tone: Tone = .plain

  var body: some View {
    Label(text, systemImage: icon)
      .font(.caption.weight(.semibold))
      .lineLimit(1)
      .padding(.horizontal, 10)
      .padding(.vertical, 5)
      .foregroundStyle(foreground)
      .background(.black.opacity(0.6), in: Capsule())
  }

  private var foreground: Color {
    switch tone {
    case .plain: .white
    case .good: .green
    case .warn: .yellow
    case .bad: .red
    }
  }
}
