package app.starmap.interop

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class StarMapInteropTest {
    @Test
    fun deterministicRoundTripAndVersionGuard() {
        val bridge = StarMapBridge()
        assertEquals(1, bridge.bridgeVersion())

        val bad = bridge.openLibrary("""{"libraryId":"lib-kt-bad","hostBridgeVersion":999,"distribution":"community"}""")
        assertTrue(bad.contains("VERSION_MISMATCH"))

        val opened = bridge.openLibrary("""{"libraryId":"lib-kt-f1","hostBridgeVersion":1,"distribution":"community"}""")
        assertTrue(opened.contains("\"ok\":true"))
        val handle = Regex("\"handle\":(\\d+)").find(opened)!!.groupValues[1].toLong()

        val createLayer = bridge.invoke(
            handle,
            """{"op":"create_layer","layer":{"layerId":"custom:architecture","name":{"zh-Hans":"建筑观察","en":"Architecture"},"definitionRevision":1,"spatialMapping":{"mode":"direct_or_binding","primaryGeometryField":"f_point","fallbackRelation":null,"allowUnplaced":true},"fields":[]}}"""
        )
        assertTrue(createLayer.contains("\"ok\":true"))

        val savedUnplaced = bridge.invoke(
            handle,
            """{"op":"save_entry","req":{"requestId":"kt-req-1","layerId":"custom:architecture","entryId":"rec-nb","entityId":"ent-nb","expectedRevision":null,"patch":{"f_title":"北岸旧仓 · リバーベンド","f_point":null},"taskId":null}}"""
        )
        assertTrue(savedUnplaced.contains("\"positionStatus\":\"unplaced\""))

        val placed = bridge.invoke(
            handle,
            """{"op":"save_entry","req":{"requestId":"kt-req-2","layerId":"custom:architecture","entryId":"rec-nb","entityId":null,"expectedRevision":1,"patch":{"f_point":{"lat":35.681236,"lon":139.767125,"precision":"exact"}},"taskId":null}}"""
        )
        assertTrue(placed.contains("\"positionStatus\":\"placed\""))

        val undone = bridge.invoke(handle, """{"op":"undo"}""")
        assertTrue(undone.contains("\"undone\":true"))

        val pos = bridge.invoke(handle, """{"op":"resolve_entry_position","entry_id":"rec-nb"}""")
        assertTrue(pos.contains("\"status\":\"unplaced\""))

        val closed = bridge.closeLibrary(handle)
        assertTrue(closed.contains("\"closed\":true"))

        val afterClose = bridge.invoke(handle, """{"op":"undo"}""")
        assertTrue(afterClose.contains("LIBRARY_CLOSED"))
    }
}
