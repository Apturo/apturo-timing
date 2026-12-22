// swift-tools-version: 6.0
import PackageDescription

// Everything in Apturo Uploader for iPhone that isn't the camera or the screens: the crossing
// maths, the motion check, clock sync, the disk queue and the ledger client.
// Tested on a Mac with `swift test`.
let package = Package(
  name: "CameraKit",
  platforms: [.iOS(.v18), .macOS(.v15)],
  products: [.library(name: "CameraKit", targets: ["CameraKit"])],
  targets: [
    .target(name: "CameraKit"),
    .testTarget(name: "CameraKitTests", dependencies: ["CameraKit"]),
  ]
)
