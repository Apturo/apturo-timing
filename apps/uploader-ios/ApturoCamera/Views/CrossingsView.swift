import CameraKit
import SwiftUI

/// Every time this phone has recorded today, newest first, with its pictures.
struct CrossingsView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @State private var confirmClear = false

  var body: some View {
    NavigationStack {
      List {
        if model.crossings.isEmpty {
          Text(model.mode == .tap ? "No times yet. Each tap shows up here." : "No times yet. Press Record, and each crossing shows up here.")
            .foregroundStyle(.secondary)
        }
        ForEach(model.crossings) { r in
          NavigationLink(value: r.id) { CrossingRow(record: r, delivered: model.isDelivered(r)) }
        }
        if !model.lost.isEmpty {
          Section {
            ForEach(model.lost) { r in NavigationLink(value: r.id) { LostRow(record: r) } }
          } header: {
            Text("Lost near the line, no time")
          } footer: {
            Text("The camera saw someone heading for the line, then lost them, and couldn't be sure they crossed. Nothing was sent for these. If one was a competitor, key the time in on the race sheet.")
          }
        }
      }
      .navigationTitle("Times")
      .navigationBarTitleDisplayMode(.inline)
      .navigationDestination(for: String.self) { id in
        if let r = (model.crossings + model.lost).first(where: { $0.id == id }) { CrossingDetail(record: r) }
      }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
        ToolbarItem(placement: .primaryAction) {
          Button("Clear list", role: .destructive) { confirmClear = true }.disabled(model.crossings.isEmpty && model.lost.isEmpty)
        }
      }
      .confirmationDialog("Clear this phone's list and pictures?", isPresented: $confirmClear, titleVisibility: .visible) {
        Button("Clear list", role: .destructive) { model.clearList() }
      } message: {
        Text("Times the ledger already has stay there. Times still waiting are still sent.")
      }
    }
  }
}

struct CrossingRow: View {
  let record: CrossingRecord
  let delivered: Bool

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: icon).frame(width: 26).foregroundStyle(record.kind == .tap ? .purple : .secondary)
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 8) {
          Text(record.deviceTime).font(.title3.monospacedDigit().weight(.semibold))
          if record.estimated == true { EstimatedTag() }
        }
        Text(subtitle).font(.caption).foregroundStyle(record.synced ? Color.secondary : Color.orange)
      }
      Spacer()
      Image(systemName: delivered ? "checkmark.circle.fill" : "clock")
        .foregroundStyle(delivered ? .green : .secondary)
        .accessibilityLabel(delivered ? "The ledger has it" : "Waiting to send")
    }
  }

  private var icon: String {
    switch record.kind {
    case .head: "person.crop.circle"
    case .motion: "waveform.path"
    case .tap: "hand.tap"
    case .test: "testtube.2"
    case .simulated: "square.grid.2x2"
    case .lost: "person.crop.circle.badge.questionmark"
    }
  }

  private var subtitle: String {
    let what = switch record.kind {
    case .head: "Head"
    case .motion: "Motion"
    case .tap: "Tap (C1)"
    case .test: "Test impulse"
    case .simulated: "Simulated (\(record.channel ?? "?"))"
    case .lost: record.lostWhy
    }
    return what + (record.synced ? "" : " · before the clock was synced")
  }
}

/// Beside a time worked out from how the head was moving, as it was out of sight at the line.
struct EstimatedTag: View {
  var body: some View {
    Text("estimated").font(.caption.weight(.medium)).foregroundStyle(.secondary)
      .padding(.horizontal, 7).padding(.vertical, 2)
      .background(.secondary.opacity(0.15), in: Capsule())
  }
}

struct LostRow: View {
  let record: CrossingRecord

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: "person.crop.circle.badge.questionmark").frame(width: 26).foregroundStyle(.secondary)
      VStack(alignment: .leading, spacing: 2) {
        Text("Last seen \(record.deviceTime)").font(.callout.monospacedDigit())
        Text(record.lostWhy).font(.caption).foregroundStyle(.secondary)
      }
    }
  }
}

extension CrossingRecord {
  /// Why there's no time for someone lost near the line, in words.
  var lostWhy: String {
    let reason = (raw ?? "").split(separator: " ").dropFirst().first.flatMap { LostHead.Reason(rawValue: String($0)) }
    return switch reason {
    case .tooFewLooks: "Not seen for long enough to tell how fast they were going"
    case .notSteady: "Slowing, stopping or turning when last seen"
    case .tooFar: "Lost too long before the line"
    case .nothingCrossed: "Nothing went through the line when they should have reached it"
    case nil: "Lost before the line"
    }
  }
}

struct CrossingDetail: View {
  let record: CrossingRecord

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        Text(record.deviceTime).font(.largeTitle.monospacedDigit().bold())
        if record.estimated == true {
          Text("Estimated: the head was out of sight at the line, so this was worked out from how it was moving. Check the pictures, and use a tapped or backup time instead if you have a better one.")
        }
        if record.kind == .lost { Text(record.lostWhy + ". Nothing was sent.") }
        if let raw = record.raw { Text(raw).font(.footnote.monospaced()).foregroundStyle(.secondary) }
        if record.frames.isEmpty {
          Text([.tap, .test, .simulated].contains(record.kind) ? "No pictures: the camera didn't record this time." : "No pictures kept for this time.")
            .foregroundStyle(.secondary)
        }
        HStack(alignment: .top, spacing: 12) {
          ForEach(record.frames, id: \.file) { f in
            VStack(alignment: .leading, spacing: 4) {
              FrameImage(file: f.file, lineX: record.lineX)
              Text(String(format: "%+.0f ms %@", f.offsetMs, f.offsetMs < 0 ? "before" : "after"))
                .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }
          }
        }
        Text("Pictures stay on this phone and are deleted after a day.").font(.footnote).foregroundStyle(.secondary)
      }
      .padding()
    }
  }
}

struct FrameImage: View {
  let file: String
  let lineX: Double?

  var body: some View {
    if let img = UIImage(contentsOfFile: LocalFiles.frames.appending(path: file).path(percentEncoded: false)) {
      Image(uiImage: img)
        .resizable()
        .scaledToFit()
        .overlay {
          GeometryReader { g in
            if let lineX {
              Rectangle().fill(.green).frame(width: 2).position(x: g.size.width * lineX, y: g.size.height / 2)
                .frame(height: g.size.height)
            }
          }
        }
        .clipShape(RoundedRectangle(cornerRadius: 8))
    } else {
      Text("Picture missing").foregroundStyle(.secondary)
    }
  }
}
