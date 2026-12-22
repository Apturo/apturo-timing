import SwiftUI

@main
struct ApturoCameraApp: App {
  @State private var model = AppModel()

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(model)
        .preferredColorScheme(.dark)
        .tint(.accentColor)
    }
  }
}

struct RootView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.scenePhase) private var phase

  var body: some View {
    Group {
      if model.settings.connected {
        CameraScreen()
      } else {
        SetupView()
      }
    }
    .onChange(of: phase, initial: true) { _, p in
      // The camera only runs while the app is open: iOS doesn't allow otherwise.
      if p == .active && model.settings.connected {
        Task { await model.startCamera() }
      } else if p == .background {
        model.stopCamera()
      }
    }
    .onChange(of: model.settings.connected) { _, on in
      if on { Task { await model.startCamera() } } else { model.stopCamera() }
    }
  }
}
