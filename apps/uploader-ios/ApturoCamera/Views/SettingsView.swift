import CameraKit
import SwiftUI

struct SettingsView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  @State private var confirmForget = false
  @State private var testSent = false

  var body: some View {
    @Bindable var model = model
    NavigationStack {
      Form {
        Section {
          LabeledContent("Mode", value: model.mode == .tap ? "Tap only" : "Camera + Tap")
          Button("Change mode…") {
            dismiss()
            model.choose(nil)
          }
        } footer: {
          Text("Goes back to the opening screen. Times already recorded are kept and still sent.")
        }

        Section {
          LabeledContent("Ledger", value: model.settings.ledgerURL)
          LabeledContent("This phone", value: model.status.uploaderName ?? model.settings.name)
          LabeledContent("Ledger mode", value: model.status.ledgerMode == "local" ? "Local (no sign-in)" : model.status.ledgerMode == "network" ? "Network (sign-in)" : "Not known yet")
          LabeledContent("Waiting to send", value: "\(model.status.queued)")
          if let e = model.status.lastError { LabeledContent("Last problem", value: e) }
          Button("Send a test impulse") {
            model.sendTest()
            testSent = true
          }
          if testSent {
            Text("Sent on channel TEST. The console shows it in the Activity view and the ready check, never on a race sheet.")
              .font(.footnote).foregroundStyle(.secondary)
          }
          Button("Use another ledger or pair again…", role: .destructive) { confirmForget = true }
        } header: {
          Text("Ledger")
        }

        Section {
          if model.status.clockSynced {
            LabeledContent("Times are on", value: "the ledger's clock")
            if let u = model.status.clockUncertaintyMs { LabeledContent("Within", value: String(format: "±%.0f ms", max(1, u))) }
            if let d = model.status.phoneMinusLedgerMs {
              LabeledContent("Phone's own clock", value: String(format: "%.0f ms %@", abs(d), d >= 0 ? "ahead" : "behind"))
            }
          } else {
            Text("Not synced yet. Times use the phone's own clock until it is, and are marked so.")
          }
        } header: {
          Text("Clock")
        } footer: {
          Text("The start and finish phones each sync with the ledger, so their times agree.")
        }

        if model.mode == .tap {
          Section {
            Toggle("Beep and buzz for each time", isOn: $model.settings.feedback)
          } header: {
            Text("Tap")
          } footer: {
            Text("The beep plays even with the silent switch on: the volume buttons set how loud it is.")
          }
        } else {
          cameraSections
        }

        Section {
          NavigationLink("Simulator") { SimulatorView() }
        } header: {
          Text("Trying it out")
        } footer: {
          Text("Buttons that send real times on channels C0, C1… as if this phone had recorded them, to try out a race sheet.")
        }

        Section {
          LabeledContent("Version", value: AppModel.software)
          Link("How it works", destination: URL(string: "https://github.com/Apturo/apturo-timing/blob/main/apps/uploader-ios/README.md")!)
        }
      }
      .navigationTitle("Settings")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
      .confirmationDialog("Use another ledger?", isPresented: $confirmForget, titleVisibility: .visible) {
        Button("Forget this ledger", role: .destructive) {
          model.forgetLedger()
          dismiss()
        }
      } message: {
        Text("This phone forgets its key for \(model.settings.ledgerURL). Times not yet sent wait here until you connect to it again.")
      }
    }
  }

  /// The camera's own settings, in Camera + Tap only.
  @ViewBuilder private var cameraSections: some View {
    @Bindable var model = model
    Section {
      Picker("Frame rate", selection: $model.settings.frameRate) {
        ForEach(model.supportedRates, id: \.self) { Text("\($0) a second").tag($0) }
      }
      .onChange(of: model.settings.frameRate) { model.applyFrameRate() }
      Stepper(value: $model.settings.setup.refractory, in: 0.3...10, step: 0.1) {
        LabeledContent("Ignore after a time", value: String(format: "%.1f s", model.settings.setup.refractory))
      }
      LabeledContent("Looks for heads", value: model.stats.betweenLooksMs.map { String(format: "every %.0f ms", $0) } ?? "Not measured yet")
      Toggle("Show the heads it sees", isOn: $model.settings.showDetections)
      Toggle("Beep and buzz for each time", isOn: $model.settings.feedback)
    } header: {
      Text("Detection")
    } footer: {
      Text("The time is when the centre of a head reaches the line. The beep plays even with the silent switch on: the volume buttons set how loud it is. The camera films at \(model.cameraRate) frames a second now.")
    }

    Section {
      Button("Delete all pictures", role: .destructive) { model.deleteAllPictures() }
    } header: {
      Text("Pictures")
    } footer: {
      Text("Pictures of each crossing stay on this phone, never go to the ledger, and are deleted after a day.")
    }
  }
}
