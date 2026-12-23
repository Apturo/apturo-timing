import CameraKit
import SwiftUI

/// Buttons that send real times on channels, as if this phone had recorded them: for trying out a
/// race sheet without anyone crossing a line. Reached from Settings.
struct SimulatorView: View {
  @Environment(AppModel.self) private var model
  @State private var editing = false

  private let columns = [GridItem(.adaptive(minimum: 140), spacing: 12)]

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        Label {
          Text("**These are real times.** If one of this phone's channels is in a race that's live, a press lands on its race sheet like a crossing would. In the console they're marked “simulated”.")
        } icon: {
          Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        }
        .font(.footnote)
        .padding(12)
        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))

        if model.settings.simButtons.isEmpty {
          Text("No buttons. Add some with Edit.").foregroundStyle(.secondary)
        }
        LazyVGrid(columns: columns, spacing: 12) {
          ForEach(model.settings.simButtons) { b in
            SimButtonView(button: b, last: model.lastSimulated(b.channel), delivered: model.lastSimulated(b.channel).map(model.isDelivered) ?? false) {
              model.simulate(b.channel)
            }
          }
        }
        if let e = model.status.lastError {
          Text(e).font(.footnote).foregroundStyle(.red)
        }
        Text("Each press is timed on the ledger's clock and goes through the same queue as the camera's times. They're also in the list of times.")
          .font(.footnote).foregroundStyle(.secondary)
      }
      .padding()
    }
    .navigationTitle("Simulator")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar { ToolbarItem(placement: .primaryAction) { Button("Edit") { editing = true } } }
    .sheet(isPresented: $editing) { SimButtonsEditor() }
  }
}

private struct SimButtonView: View {
  let button: SimButton
  let last: CrossingRecord?
  let delivered: Bool
  let fire: () -> Void
  @State private var flash = false

  var body: some View {
    Button {
      fire()
      flash = true
      Task {
        try? await Task.sleep(for: .milliseconds(350))
        flash = false
      }
    } label: {
      VStack(spacing: 4) {
        Text(button.label.isEmpty ? button.channel : button.label)
          .font(.system(size: 30, weight: .bold))
          .lineLimit(1).minimumScaleFactor(0.5)
        if !button.label.isEmpty { Text(button.channel).font(.caption).foregroundStyle(.secondary) }
        HStack(spacing: 4) {
          if let last {
            Text(last.deviceTime).monospacedDigit()
            Image(systemName: delivered ? "checkmark.circle.fill" : "clock")
              .foregroundStyle(delivered ? .green : .secondary)
          } else {
            Text(" ")
          }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity, minHeight: 120)
      .background(flash ? Color.green.opacity(0.35) : Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
      .overlay(RoundedRectangle(cornerRadius: 16).stroke(flash ? Color.green : Color(.separator), lineWidth: 2))
      .animation(.easeOut(duration: 0.3), value: flash)
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Send a time on \(button.channel)\(button.label.isEmpty ? "" : ", \(button.label)")")
  }
}

/// Change the buttons: channel and label each, add, remove, reorder.
private struct SimButtonsEditor: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @State private var buttons: [SimButton] = []
  @State private var problem: String?

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ForEach($buttons) { $b in
            HStack {
              TextField("C0", text: $b.channel)
                .font(.body.monospaced())
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .frame(width: 80)
              TextField("Label (optional)", text: $b.label)
            }
          }
          .onDelete { buttons.remove(atOffsets: $0) }
          .onMove { buttons.move(fromOffsets: $0, toOffset: $1) }
          Button("Add a button") { buttons.append(SimButton(channel: SimButton.nextChannel(after: buttons))) }
            .disabled(buttons.count >= 16)
        } header: {
          Text("Channel and label")
        } footer: {
          Text("A channel is what the ledger calls it: C0, C1… The camera line is C0 and Tap is C1. The label, such as Start, is only for this screen.")
        }
        Section {
          Button("Back to C0 to C3") { buttons = SimButton.defaults }
        }
        if let problem {
          Section { Text(problem).foregroundStyle(.red) }
        }
      }
      .environment(\.editMode, .constant(.active))
      .navigationTitle("Buttons")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) { Button("Save") { save() } }
      }
      .onAppear { buttons = model.settings.simButtons }
    }
  }

  private func save() {
    let cleaned = buttons.map {
      SimButton(channel: $0.channel.trimmingCharacters(in: .whitespaces), label: String($0.label.trimmingCharacters(in: .whitespaces).prefix(30)))
    }
    if let bad = cleaned.first(where: { !SimButton.isChannel($0.channel) }) {
      problem = bad.channel.isEmpty ? "Each button needs a channel, such as C0." : "“\(bad.channel)” can't be a channel: use letters and digits, such as C0."
      return
    }
    model.settings.simButtons = cleaned
    dismiss()
  }
}
