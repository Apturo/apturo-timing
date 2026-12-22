import SwiftUI

/// First run: choose the ledger and name the phone. Pairing happens on the camera screen.
struct SetupView: View {
  @Environment(AppModel.self) private var model
  @State private var useApturo = true
  @State private var address = ""
  @State private var name = ""
  @State private var problem: String?

  var body: some View {
    HStack(alignment: .top, spacing: 32) {
      VStack(alignment: .leading, spacing: 14) {
        Label("Apturo Uploader", systemImage: "camera.metering.center.weighted")
          .font(.largeTitle.bold())
        Text("Time a race with your phone. Stand it on the start or finish line, looking along the line, and it records a time when a competitor's head crosses.")
          .foregroundStyle(.secondary)
        Text("Times go to an Apturo ledger, onto the race sheet and into Excel, the same as a Timy's. Pictures never leave this phone.")
          .foregroundStyle(.secondary)
        Spacer()
      }
      .frame(maxWidth: 360, alignment: .leading)

      VStack(alignment: .leading, spacing: 16) {
        Text("Ledger").font(.headline)
        Picker("Ledger", selection: $useApturo) {
          Text("Apturo").tag(true)
          Text("Another ledger").tag(false)
        }
        .pickerStyle(.segmented)
        if useApturo {
          Text("ledger.apturo.app: free, hosted by Apturo.").font(.footnote).foregroundStyle(.secondary)
        } else {
          TextField("Address, e.g. 192.168.1.20:3100", text: $address)
            .textContentType(.URL)
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .textFieldStyle(.roundedBorder)
        }

        Text("This phone").font(.headline).padding(.top, 6)
        TextField("e.g. Finish phone", text: $name)
          .textFieldStyle(.roundedBorder)
        Text("What the console calls it. People can rename it there.").font(.footnote).foregroundStyle(.secondary)

        if let problem { Text(problem).foregroundStyle(.red).font(.callout) }

        Button(action: connect) {
          Text("Connect").font(.title3.bold()).frame(maxWidth: .infinity).padding(.vertical, 6)
        }
        .buttonStyle(.borderedProminent)
        .padding(.top, 6)
        Spacer()
      }
      .frame(maxWidth: 420)
    }
    .padding(32)
    .onAppear {
      useApturo = model.settings.ledgerURL == AppSettings.apturoLedger
      address = useApturo ? "" : model.settings.ledgerURL
      name = model.settings.name
    }
  }

  private func connect() {
    let ledger = useApturo ? AppSettings.apturoLedger : AppSettings.normalise(address)
    guard let ledger else {
      problem = "That doesn't look like a ledger address."
      return
    }
    let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
    model.settings.ledgerURL = ledger
    model.settings.name = n.isEmpty ? "Camera phone" : String(n.prefix(100))
    model.settings.connected = true
    model.connect()
  }
}

/// Shown over the camera until someone types the pairing code into the console (network mode).
struct PairingCard: View {
  @Environment(AppModel.self) private var model
  let code: String
  var onHide: () -> Void

  private var host: String { URL(string: model.settings.ledgerURL)?.host() ?? model.settings.ledgerURL }
  private var link: URL? { URL(string: model.settings.ledgerURL + "/#/pair/" + code) }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Pair this phone").font(.title2.bold())
      Text("On a computer or another phone, sign in at \(host), open Uploaders and type in this code:")
        .foregroundStyle(.secondary)
      Text(code)
        .font(.system(size: 54, weight: .bold, design: .monospaced))
        .textSelection(.enabled)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 4)
      HStack {
        Button("Copy code", systemImage: "doc.on.doc") { UIPasteboard.general.string = code }
        if let link { ShareLink("Send link", item: link) }
        Spacer()
        Button("Hide", action: onHide)
      }
      .buttonStyle(.bordered)
      Text("The camera already records times. They wait on this phone until it's paired.")
        .font(.footnote).foregroundStyle(.secondary)
    }
    .padding(20)
    .frame(maxWidth: 460)
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
  }
}
