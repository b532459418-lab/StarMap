// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "StarMapInteropTests",
    platforms: [.macOS(.v13)],
    products: [
        .library(name: "StarMapBridge", targets: ["StarMapBridge"]),
    ],
    targets: [
        .systemLibrary(
            name: "CStarMapBridge",
            path: "Sources/CStarMapBridge"
        ),
        .target(
            name: "StarMapBridge",
            dependencies: ["CStarMapBridge"],
            path: "Sources/StarMapBridge"
        ),
        .testTarget(
            name: "StarMapBridgeTests",
            dependencies: ["StarMapBridge"],
            path: "Tests/StarMapBridgeTests"
        ),
    ]
)
