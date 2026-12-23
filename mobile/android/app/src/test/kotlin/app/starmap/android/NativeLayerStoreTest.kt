package app.starmap.android

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NativeLayerStoreTest {
    private fun frame(vararg values: String) = values.joinToString("") { it.length.toString() + ":" + it }
    private val header = JSONObject("""{"version":4,"state":{"revision":2},"count":2,
        "definition":{"layerId":"a","fields":[
            {"key":"f_title"},{"key":"height","type":"integer"},
            {"key":"hidden","hidden":true},{"key":"skip","searchable":false},
            {"key":"kind","type":"select","options":[{"id":"m","label":"木材"}]},
            {"key":"ref","type":"relation","targetLayerId":"b"}
        ]}}""")
    private val row = "r" + frame("e", "entity", "5", "Ａbc", "visited", "abc\n0\n木材\n雀鸟",
        """{"f_title":"Ａbc","height":0,"hidden":"secret","skip":"nope","kind":"m","ref":"r","f_point":{"lat":0,"lon":0}}""")
    private fun load(): NativeLayerStore {
        val model = NativeLayerStore("a", 4, JSONObject())
        model.begin(header)
        assertFalse(model.append(0, "0$row"))
        val second = "r" + frame("f", "", "9", "ab", "unplaced", "ab", """{"f_title":"ab"}""")
        assertTrue(model.append(1, "1" + second + "l" + frame("b", "r", "雀鸟")))
        assertEquals("雀鸟", model.columns.last().display(JSONObject(model.rows.first().json)))
        return model
    }

    private fun NativeLayerStore.ids(term: String, filter: String = "all"): List<String> {
        val hits = search(term, filter) { false }!!
        return List(hits.count) { rows[hits.at(it)].id }
    }

    @Test fun visibleFieldsAndRelatedLabelsUseExactUnicodeMatches() {
        val s = load()
        assertEquals(listOf("e", "f"), s.ids("aB"))
        for (q in listOf("ａｂＣ", "木材", "雀鸟", "0")) assertEquals(listOf("e"), s.ids(q))
        assertEquals(listOf("f"), s.ids("", "unplaced"))
        assertEquals(listOf("e"), s.ids("", "visited"))
        assertTrue(s.ids("secret").isEmpty())
        assertTrue(s.ids("nope").isEmpty())
        assertNull(s.search("cancel", "all") { true })
        assertTrue(s.ids("cancel").isEmpty())
    }

    @Test fun onlyCommittedEditsReplaceHitsAndAdvanceTheRevision() {
        val s = load()
        val row = s.rows[0]
        val col = s.columns.first()
        assertTrue(s.ids("river").isEmpty())
        assertEquals(listOf("e"), s.ids("abc"))
        assertThrows(IllegalStateException::class.java) {
            s.save(0, row, col, "river") { """{"ok":false}""" }
        }
        assertSame(row, s.rows[0])
        assertEquals(4, s.version)
        val next = s.save(0, row, col, "river") { msg ->
            val c = msg.getJSONObject("change")
            assertEquals(4, c.getLong("expected"))
            assertEquals(2, c.getJSONObject("state").getInt("revision"))
            val entries = c.getJSONArray("entries")
            assertEquals(1, entries.length())
            val e = entries.getJSONObject(0)
            assertEquals(6, e.getLong("revision"))
            assertEquals("entity", e.getString("entityId"))
            assertEquals("secret", e.getJSONObject("values").getString("hidden"))
            """{"ok":true,"data":{"version":5}}"""
        }
        assertEquals(5, s.version)
        assertTrue(s.ids("abc").isEmpty())
        assertEquals(listOf("e"), s.ids("river"))
        assertSame(next, s.save(0, next, col, "river") { error("redundant write") })
        assertThrows(IllegalStateException::class.java) { s.save(0, row, col, "stale") { error("stale write") } }
    }

    @Test fun invalidDraftsCannotBecomeDatabaseValues() {
        val s = load()
        assertThrows(IllegalArgumentException::class.java) { s.columns.first().parse("  ") }
        val number = s.columns.first { it.key == "height" }
        assertEquals(0L, number.parse("0"))
        assertThrows(IllegalArgumentException::class.java) { number.parse("1.5") }
        val select = s.columns.first { it.key == "kind" }
        assertThrows(IllegalArgumentException::class.java) { select.parse("wood") }
        assertEquals("m", select.parse("m"))
    }

    @Test fun confirmedScalarLabelsMatchBindingAfterScrolling() {
        val model = load()
        fun check(key: String, raw: Any?) {
            val column = model.columns.first { it.key == key }
            val stored = JSONObject(JSONObject().put(key, raw).toString())
            assertEquals(column.display(stored), column.displayScalar(raw))
        }
        check("height", 0L)
        check("height", JSONObject.NULL)
        check("kind", "m")
        check("kind", null)
        check("f_title", "建筑 🗺")
    }

    @Test fun mixedRevisionsFailClosed() {
        val s = NativeLayerStore("a", 4, JSONObject())
        assertThrows(IllegalStateException::class.java) {
            s.begin(JSONObject(header.toString()).put("version", 5))
        }
    }

    @Test fun incompleteDuplicateOrOutOfOrderProjectionsCannotPublish() {
        fun fresh() = NativeLayerStore("a", 4, JSONObject()).apply { begin(header) }
        assertThrows(IllegalStateException::class.java) { fresh().append(0, "1$row") }
        assertThrows(IllegalStateException::class.java) { fresh().append(0, "1$row$row") }
        assertThrows(IllegalStateException::class.java) { fresh().append(1, "1$row") }
        assertThrows(IllegalArgumentException::class.java) { fresh().append(0, "0r99:x") }
        assertThrows(IllegalArgumentException::class.java) { fresh().append(0, "!") }
        assertThrows(IllegalStateException::class.java) { load().append(2, "1") }
        val empty = fresh()
        assertFalse(empty.append(0, "0$row"))
        val title = "岛:🗺\n" + "x".repeat(24000)
        assertTrue(empty.append(1, "1r" + frame("g", "", "1", title, "visited", title, "{}")))
        assertEquals(title, empty.rows[1].title)
    }

    @Test fun postingsMatchExactScanAcrossWordBoundariesAndEdits() {
        fun row(i: Int, text: String) = LayerItem(
            i.toString(), null, 1, "{}", text, if (i % 2 == 0) "visited" else "unplaced", text,
        )
        val rows = MutableList(4201) { i -> row(i, "作品 ${i % 77} / 编号 $i 🗺") }
        val index = LayerTextIndex(rows.size)
        for (end in listOf(1, 64, 117, rows.size)) index.append(rows.subList(0, end))
        fun verify(term: String, bucket: String = "all", prior: LayerHits? = null): LayerHits {
            val hits = index.find(term, bucket, prior) { false }
            val expected = rows.indices.filter { i ->
                val r = rows[i]
                (bucket == "all" || bucket == r.status) && term in r.hay
            }
            assertEquals(expected, List(hits.count) { hits.at(it) })
            return hits
        }
        for (i in listOf(0, 31, 32, 2047, 2048, 4096, 4200)) {
            verify("编号 $i 🗺")
            rows[i] = row(i, "换行\n" + "新".repeat(40) + i)
            index.replace(i, rows[i])
            verify("编号 $i 🗺")
            verify("新".repeat(40) + i)
        }
        verify("作品")
        verify("🗺", "visited")
        val subset = verify("作品 7 ", "unplaced")
        verify("作品 7 / 编号 2", "unplaced", subset)
        verify("换行\n新")
        assertNull(index.find("作品", "all", null) { true })
    }

    @Test fun numericNoOpAndUndoMissingPropertyPreserveOriginalPayload() {
        val s = load()
        val col = s.columns.first { it.key == "height" }
        assertSame(s.rows[0], s.save(0, s.rows[0], col, col.parse("0")) { error("unchanged") })
        val saved = s.save(1, s.rows[1], col, 45L) { """{"ok":true,"data":{"version":5}}""" }
        val restored = s.save(1, saved, col, null) { """{"ok":true,"data":{"version":6}}""" }
        assertFalse(JSONObject(restored.json).has(col.key))
    }

    @Test fun queuedEditsCannotLeakOldPrefixesIntoNewQueries() {
        val s = load()
        val title = s.columns.first()
        assertEquals(listOf("e", "f"), s.ids("ab"))
        val a = s.save(0, s.rows[0], title, "湖畔桥头") { """{"ok":true,"data":{"version":5}}""" }
        assertNull(s.cachedHits("ab", "all"))
        s.save(0, a, title, "公园北门") { """{"ok":true,"data":{"version":6}}""" }
        s.save(1, s.rows[1], title, "公园南门") { """{"ok":true,"data":{"version":7}}""" }
        assertTrue(s.ids("湖畔").isEmpty())
        assertTrue(s.ids("ab").isEmpty())
        assertEquals(listOf("e", "f"), s.ids("公园"))
        assertEquals(listOf("f"), s.ids("公园南"))
        s.flushIndex()
        assertEquals(listOf("e"), s.ids("公园北门"))
    }
}
