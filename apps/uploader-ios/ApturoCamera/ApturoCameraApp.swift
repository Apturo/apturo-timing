import CameraKit
import SwiftUI
import UIKit

@main
struct ApturoCameraApp: App {
  @UIApplicationDelegateAdaptor private var delegate: AppDelegate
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

/// Only here to say which way up the screen may be: it depends on the mode.
final class AppDelegate: NSObject, UIApplicationDelegate {
  func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
    Orientation.allowed
  }
}

/// The camera works in landscape only (its picture and line are laid out that way), either way up
/// until it records: then the screen stays put, or a knock could move the line. Tap only is
/// portrait, one-handed; the opening screen and set-up take either.
@MainActor
enum Orientation {
  static var allowed: UIInterfaceOrientationMask = [.portrait, .landscape]

  static func mask(for mode: TimingMode?) -> UIInterfaceOrientationMask {
    switch mode {
    case .camera: .landscape
    case .tap: .portrait
    case nil: [.portrait, .landscape]
    }
  }

  /// Allow these and turn the screen round if it's showing another way up.
  static func allow(_ mask: UIInterfaceOrientationMask) {
    guard mask != allowed else { return }
    allowed = mask
    for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
      scene.windows.first?.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
      scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask))
    }
  }
}

struct RootView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.scenePhase) private var phase

  /// The camera runs only while the app is open (iOS doesn't allow otherwise), set up and in Camera + Tap.
  private var cameraWanted: Bool {
    phase != .background && model.settings.connected && model.mode == .camera
  }

  var body: some View {
    Group {
      if model.mode == nil {
        SplashView()
      } else if !model.settings.connected {
        SetupView()
      } else if model.mode == .tap {
        TapScreen()
      } else {
        CameraScreen()
      }
    }
    .onChange(of: cameraWanted, initial: true) { _, on in
      if on { Task { await model.startCamera() } } else { model.stopCamera() }
    }
  }
}
