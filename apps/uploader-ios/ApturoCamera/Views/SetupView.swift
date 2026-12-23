import SwiftUI

/// First run: choose the ledger and name the phone. Pairing happens on the camera or Tap screen.
struct SetupView: View {
  @Environment(AppModel.self) private var model
  @State private var useApturo = true
  @State private var address = ""
  @State private var name = ""
  @State private var problem: String?

  var body: some View {
    GeometryReader { geo in
      let wide = geo.size.width > geo.size.height
      let layout = wide
        ? AnyLayout(HStackLayout(alignment: .top, spacing: 32))
        : AnyLayout(VStackLayout(alignment: .leading, spacing: 24))
      ScrollView {
        layout {
          intro.frame(maxWidth: wide ? 360 : 520, alignment: .leading)
          form.frame(maxWidth: wide ? 420 : 520)
        }
        .padding(wide ? 32 : 22)
        .frame(maxWidth: .infinity)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .onAppear {
      useApturo = model.settings.ledgerURL == AppSettings.apturoLedger
      address = useApturo ? "" : model.settings.ledgerURL
      name = model.settings.name
    }
  }

  private var tapOnly: Bool { model.mode == .tap }

  private var intro: some View {
    VStack(alignment: .leading, spacing: 14) {
      Button { model.choose(nil) } label: {
        Label(tapOnly ? "Tap only · change" : "Camera + Tap · change", systemImage: "chevron.left")
          .font(.callout)
      }
      Label("Apturo Uploader", systemImage: tapOnly ? "hand.tap.fill" : "camera.metering.center.weighted")
        .font(.largeTitle.bold())
      if tapOnly {
        Text("Time a race with your phone as a push button: tap the big button the moment each competitor crosses the line.")
          .foregroundStyle(.secondary)
        Text("Times go to an Apturo ledger, onto the race sheet and into Excel, like any other device's.")
          .foregroundStyle(.secondary)
      } else {
        Text("Time a race with your phone. Stand it on the start or finish line, looking along the line, and it records a time when a competitor's head crosses.")
          .foregroundStyle(.secondary)
        Text("Times go to an Apturo ledger, onto the race sheet and into Excel, like any other device's. Pictures never leave this phone.")
          .foregroundStyle(.secondary)
      }
    }
  }

  private var form: some View {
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
    model.settings.name = n.isEmpty ? (tapOnly ? "Tap phone" : "Camera phone") : String(n.prefix(100))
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
      Text(model.mode == .tap ? "Taps already record times. They wait on this phone until it's paired." : "The camera already records times. They wait on this phone until it's paired.")
        .font(.footnote).foregroundStyle(.secondary)
    }
    .padding(20)
    .frame(maxWidth: 460)
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
  }
}
