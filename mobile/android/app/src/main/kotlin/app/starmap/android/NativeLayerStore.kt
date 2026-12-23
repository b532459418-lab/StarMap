package app.starmap.android

import java.text.Normalizer
import java.time.LocalDate
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

private fun label(raw: Any?, fallback: String): String = when (raw) {
    is JSONObject -> raw.optString("zh-Hans").ifBlank {
        raw.optString("en").ifBlank { raw.keys().asSequence().firstOrNull()?.let { raw.optString(it) } ?: fallback }
    }
    is String -> raw
    else -> fallback
}

internal class LayerColumn(def: JSONObject) {
    val key = def.getString("key")
    val title = label(def.opt("label"), key)
    val kind = def.optString("type", "text")
    val required = def.optBoolean("required") || key == "f_title"
    val searchable = def.optBoolean("searchable", true)
    val target = def.optString("targetLayerId")
    val choices = linkedMapOf<String, String>()
    val editable get() = kind in setOf("text", "integer", "number", "url", "date", "boolean", "select", "single_select", "relation")

    init {
        val options = def.optJSONArray("options") ?: JSONArray()
        for (i in 0 until options.length()) {
            val opt = options.optJSONObject(i)
            val id = opt?.getString("id") ?: options.getString(i)
            choices[id] = label(opt?.opt("label"), id)
        }
        if (kind == "boolean") choices.putAll(mapOf("true" to "是", "false" to "否"))
        if (key == "f_status" && choices.isEmpty()) {
            choices.putAll(mapOf("visited" to "已打卡", "queued" to "想去收藏", "revisit" to "值得二刷"))
        }
    }

    fun display(values: JSONObject): String {
        if (values.isNull(key)) return ""
        if (key == "f_point") {
            val point = values.optJSONObject(key) ?: return "待定位"
            return point.optString("lat") + ", " + point.optString("lon")
        }
        return displayScalar(values.optString(key))
    }

    fun displayScalar(value: Any?): String {
        if (value == null || value === JSONObject.NULL) return ""
        val raw = value.toString()
        return choices[raw] ?: if (kind == "relation") "关联记录不可用" else raw
    }

    fun parse(text: String): Any {
        require(editable) { "此字段需在完整表格中编辑" }
        val input = if (kind == "text" && key != "f_title") text else text.trim()
        require(!required || input.isNotBlank()) { "请填写必填项" }
        if (input.isEmpty()) return JSONObject.NULL
        if (choices.isNotEmpty() || kind == "relation") require(input in choices) { "请选择有效选项" }
        return when (kind) {
            "integer" -> input.toLongOrNull()?.takeIf { it in -9007199254740991L..9007199254740991L }
                ?: throw IllegalArgumentException("请输入有效整数")
            "number" -> input.toLongOrNull() ?: input.toDoubleOrNull()?.takeIf { it.isFinite() }
                ?: throw IllegalArgumentException("请输入有效数字")
            "date" -> input.also { require(runCatching { LocalDate.parse(it) }.isSuccess) { "请使用 YYYY-MM-DD 格式" } }
            "boolean" -> input.toBooleanStrict()
            "url" -> input.also { require(runCatching { java.net.URI(it).isAbsolute }.getOrDefault(false)) { "请输入完整网址" } }
            else -> input
        }
    }
}

internal class LayerItem(
    val id: String, val entity: String?, val revision: Long, val json: String,
    val title: String, val status: String, val hay: String,
) {
    fun wire(layer: String) = JSONObject().put("entryId", id).put("layerId", layer)
        .put("entityId", entity ?: JSONObject.NULL).put("revision", revision).put("values", JSONObject(json))
}

internal class LayerHits(val positions: IntArray?, val count: Int) {
    fun at(i: Int) = positions?.get(i) ?: i
}

// Confined to the same serial worker as workspace_page and the SQLite writer.
// Retain compact values, not a second graph of 100k JSON objects.
internal class NativeLayerStore(val layer: String, initial: Long, private val tags: JSONObject) {
    var version = initial
        private set
    var name = ""
        private set
    val columns = ArrayList<LayerColumn>()
    val rows = ArrayList<LayerItem>()
    private var state = JSONObject()
    private val cache = LinkedHashMap<Pair<String, String>, LayerHits>(16, 0.75f, true)
    private val indexed = ArrayList<LayerColumn>()
    private val links = ArrayList<LayerColumn>()
    private lateinit var textIndex: LayerTextIndex
    private val changedPositions = linkedSetOf<Int>()

    // Called by the serial worker after posting the receipt. Even callers
    // without a handler always drain pending edits before the next scan.
    fun flushIndex() {
        if (changedPositions.isEmpty()) return
        for (i in changedPositions) textIndex.replace(i, rows[i])
        changedPositions.clear()
    }

    private fun fold(value: String): String =
        Normalizer.normalize(value, Normalizer.Form.NFKC).lowercase(Locale.ROOT)

    private fun schema(raw: JSONObject) {
        name = raw.optString("displayName").ifBlank { label(raw.opt("name"), layer) }
        val defs = raw.getJSONArray("fields")
        for (i in 0 until defs.length()) {
            val field = defs.getJSONObject(i)
            if (field.optBoolean("hidden")) continue
            val col = LayerColumn(field)
            columns.add(col)
            if (col.kind == "relation") links.add(col)
            if (col.searchable) indexed.add(col)
        }
        require(columns.any { it.key == "f_title" })
    }

    private fun item(id: String, entity: String?, revision: Long, values: JSONObject): LayerItem {
        val point = values.optJSONObject("f_point")
        val raw = if (values.isNull("f_status")) "visited" else values.optString("f_status").ifBlank { "visited" }.lowercase(Locale.ROOT)
        val status = when {
            point?.opt("lat") !is Number || point.opt("lon") !is Number -> "unplaced"
            raw in VISITED -> "visited"
            else -> "wishlist"
        }
        val title = if (values.isNull("f_title")) "" else values.optString("f_title")
        val text = buildString {
            append(raw).append('\n').append(when (status) {
                "unplaced" -> "待定位"
                "visited" -> if (raw == "revisit") "值得二刷" else "已打卡"
                else -> "想去收藏"
            })
            for (column in indexed) {
                if (values.isNull(column.key)) continue
                append('\n').append(column.display(values))
                if (column.kind == "boolean") append('\n').append(values.optString(column.key))
                if (column.key == "f_material") append('\n').append(tags.optString(values.optString(column.key)))
            }
        }
        return LayerItem(id, entity, revision, values.toString(), title, status, fold(text))
    }

    // The local workspace is already open. Decode its immutable projection
    // without parsing the values of every record into a second object graph.
    private var expectedRows = -1
    private var building: LayerTextIndex? = null
    private var nextPage = 0
    private var seen: HashSet<String>? = HashSet()

    fun begin(header: JSONObject) {
        check(expectedRows < 0 && header.getLong("version") == version)
        val definition = header.getJSONObject("definition")
        check(definition.getString("layerId") == layer)
        schema(definition)
        state = header.getJSONObject("state")
        expectedRows = header.getInt("count")
        require(expectedRows >= 0)
        rows.ensureCapacity(expectedRows.coerceAtMost(100_000))
    }

    // Each length counts UTF-16 code units, never bytes or Unicode scalars.
    private class Frame(val raw: String) {
        var offset = 1
        fun field(): String {
            var length = 0
            val prefix = offset
            while (offset < raw.length && raw[offset] != ':') {
                val digit = raw[offset++] - '0'
                require(digit in 0..9 && offset - prefix <= 9)
                length = length * 10 + digit
            }
            require(offset > prefix && offset < raw.length)
            val start = ++offset
            require(length <= raw.length - start)
            offset += length
            return raw.substring(start, offset)
        }
    }

    fun append(page: Int, raw: String): Boolean {
        check(expectedRows >= 0 && !::textIndex.isInitialized && page == nextPage)
        require(raw.isNotEmpty() && (raw[0] == '1' || raw[0] == '0' && raw.length > 1))
        val frame = Frame(raw)
        while (frame.offset < raw.length) {
            when (raw[frame.offset++]) {
                'r' -> {
                    val id = frame.field()
                    check(rows.size < expectedRows && id.isNotEmpty() && seen!!.add(id))
                    val entity = frame.field().ifEmpty { null }
                    val rev = frame.field().toLong()
                    val title = frame.field()
                    val status = frame.field()
                    val hay = frame.field()
                    val json = frame.field()
                    require(json.startsWith('{') && json.endsWith('}'))
                    rows.add(LayerItem(id, entity, rev, json, title, status, hay))
                }
                'l' -> {
                    val target = frame.field()
                    val id = frame.field()
                    val title = frame.field()
                    for (column in links) if (column.target == target) column.choices[id] = title
                }
                else -> error("Invalid projection record")
            }
        }
        if (expectedRows in 1024..400_000) {
            val index = building ?: LayerTextIndex(expectedRows).also { building = it }
            index.append(rows)
        }
        nextPage++
        if (raw[0] == '0') return false
        check(rows.size == expectedRows)
        seen = null
        textIndex = building ?: LayerTextIndex(rows)
        building = null
        return true
    }

    fun cachedHits(input: String, filter: String): LayerHits? {
        val term = fold(input.trim())
        return if (term.isEmpty() && filter == "all") LayerHits(null, rows.size) else cache[term to filter]
    }

    fun search(input: String, filter: String, obsolete: () -> Boolean): LayerHits? {
        val term = fold(input.trim())
        if (term.isEmpty() && filter == "all") return LayerHits(null, rows.size)
        val key = term to filter
        cache[key]?.let { return it }
        var base: LayerHits? = null
        for ((prior, hits) in cache) {
            if (prior.second == filter && term.contains(prior.first) && hits.count < (base?.count ?: rows.size)) base = hits
        }
        flushIndex()
        val hits = textIndex.find(term, filter, base) { obsolete() } ?: return null
        if (cache.size == 16) cache.remove(cache.keys.first())
        cache[key] = hits
        return hits
    }

    fun save(position: Int, old: LayerItem, column: LayerColumn, value: Any?, call: (JSONObject) -> String): LayerItem {
        check(rows[position] === old)
        val values = JSONObject(old.json)
        require(values.opt(column.key) !is JSONObject && values.opt(column.key) !is JSONArray)
        val current = values.opt(column.key)
        if (current === value || (value != null && (current == value ||
                (current is Number && value is Number && current.toString() == value.toString())))) return old
        // Kotlin null restores an absent key on undo. JSON null clears a cell.
        values.put(column.key, value)
        val replacement = item(old.id, old.entity, old.revision + 1, values)
        // Local dirty entries hold tombstones. Keep unrelated deletions intact.
        val dirty = state.optJSONObject("dirty")?.optJSONObject("entries")
        val nextState = if (dirty?.has(old.id) == true) JSONObject(state.toString()).apply {
            getJSONObject("dirty").getJSONObject("entries").remove(old.id)
        } else state
        val change = JSONObject().put("layers", JSONArray()).put("entries", JSONArray().put(replacement.wire(layer)))
            .put("expected", version).put("state", nextState)
        val next = invoke(call, JSONObject().put("change", change)).getLong("version")
        check(next == version + 1)
        version = next
        state = nextState
        rows[position] = replacement
        changedPositions.add(position)
        // Preserve prefix results whose membership has not changed.
        cache.keys.removeAll { (term, filter) ->
            fun matches(r: LayerItem) = (filter == "all" || r.status == filter) && r.hay.contains(term)
            matches(old) != matches(replacement)
        }
        return replacement
    }

    private fun invoke(call: (JSONObject) -> String, message: JSONObject): JSONObject {
        val response = JSONObject(call(message.put("scope", "local")))
        check(response.getBoolean("ok"))
        return response.getJSONObject("data")
    }

    companion object {
        private val VISITED = setOf("visited", "reviewed", "revisit")
    }
}
