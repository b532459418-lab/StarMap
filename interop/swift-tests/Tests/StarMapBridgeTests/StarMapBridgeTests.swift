import XCTest
@testable import StarMapBridge

/// Phase 1 (F1) minimal Swift interop contract test.
/// On Windows, this package is marked "generated, unverified" until compiled and executed on macOS.
final class StarMapBridgeTests: XCTestCase {
    func testVersionHandshakeAndRoundTrip() throws {
        XCTAssertEqual(StarMapBridge.bridgeVersion(), 1)

        let bad = StarMapBridge.openLibrary(reqJson: #"{"libraryId":"lib-swift-bad","hostBridgeVersion":999,"distribution":"community"}"#)
        XCTAssertTrue(bad.contains("VERSION_MISMATCH"))

        let opened = StarMapBridge.openLibrary(reqJson: #"{"libraryId":"lib-swift-f1","hostBridgeVersion":1,"distribution":"community"}"#)
        XCTAssertTrue(opened.contains("\"ok\":true"))
        let data = try XCTUnwrap(opened.data(using: .utf8))
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let payload = try XCTUnwrap(obj["data"] as? [String: Any])
        let handle = try XCTUnwrap((payload["handle"] as? NSNumber)?.uint64Value)

        let createLayer = StarMapBridge.invoke(
            handle: handle,
            cmdJson: #"{"op":"create_layer","layer":{"layerId":"custom:architecture","name":{"zh-Hans":"建筑观察","en":"Architecture"},"definitionRevision":1,"spatialMapping":{"mode":"direct_or_binding","primaryGeometryField":"f_point","fallbackRelation":null,"allowUnplaced":true},"fields":[]}}"#
        )
        XCTAssertTrue(createLayer.contains("\"ok\":true"))

        let saved = StarMapBridge.invoke(
            handle: handle,
            cmdJson: #"{"op":"save_entry","req":{"requestId":"sw-req-1","layerId":"custom:architecture","entryId":"rec-nb","entityId":"ent-nb","expectedRevision":null,"patch":{"f_title":"北岸旧仓 · 河灣圖書館","f_point":null},"taskId":null}}"#
        )
        XCTAssertTrue(saved.contains("\"positionStatus\":\"unplaced\""))

        let placed = StarMapBridge.invoke(
            handle: handle,
            cmdJson: #"{"op":"save_entry","req":{"requestId":"sw-req-2","layerId":"custom:architecture","entryId":"rec-nb","entityId":null,"expectedRevision":1,"patch":{"f_point":{"lat":35.681236,"lon":139.767125,"precision":"exact"}},"taskId":null}}"#
        )
        XCTAssertTrue(placed.contains("\"positionStatus\":\"placed\""))

        let undone = StarMapBridge.invoke(handle: handle, cmdJson: #"{"op":"undo"}"#)
        XCTAssertTrue(undone.contains("\"undone\":true"))

        let pos = StarMapBridge.invoke(handle: handle, cmdJson: #"{"op":"resolve_entry_position","entry_id":"rec-nb"}"#)
        XCTAssertTrue(pos.contains("\"status\":\"unplaced\""))

        let closed = StarMapBridge.closeLibrary(handle: handle)
        XCTAssertTrue(closed.contains("\"closed\":true"))

        let afterClose = StarMapBridge.invoke(handle: handle, cmdJson: #"{"op":"undo"}"#)
        XCTAssertTrue(afterClose.contains("LIBRARY_CLOSED"))
    }
}
