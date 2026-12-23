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
      }
      .navigationTitle("Times")
      .navigationBarTitleDisplayMode(.inline)
      .navigationDestination(for: String.self) { id in
        if let r = model.crossings.first(where: { $0.id == id }) { CrossingDetail(record: r) }
      }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
        ToolbarItem(placement: .primaryAction) {
          Button("Clear list", role: .destructive) { confirmClear = true }.disabled(model.crossings.isEmpty)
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
        Text(record.deviceTime).font(.title3.monospacedDigit().weight(.semibold))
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
    }
  }

  private var subtitle: String {
    let what = switch record.kind {
    case .head: "Head"
    case .motion: "Motion"
    case .tap: "Tap (C1)"
    case .test: "Test impulse"
    case .simulated: "Simulated (\(record.channel ?? "?"))"
    }
    return what + (record.synced ? "" : " · before the clock was synced")
  }
}

struct CrossingDetail: View {
  let record: CrossingRecord

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        Text(record.deviceTime).font(.largeTitle.monospacedDigit().bold())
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
