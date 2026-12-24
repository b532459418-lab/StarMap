package app.starmap.android

import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.graphics.Color
import android.graphics.Typeface
import android.os.Handler
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import app.starmap.android.work.AttachmentPacing
import org.json.JSONArray
import org.json.JSONObject

/** Native editor for a single local layer. The WebView is idle until this window closes. */
internal class NativeLayerDialog(
    activity: Activity,
    private val request: JSONObject,
    private val disk: Handler,
    private val replies: Handler,
    private val storage: (JSONObject) -> String,
    private val cached: NativeLayerStore?,
    private val pull: (Int, (String) -> Unit) -> Unit,
    private val finish: (NativeLayerStore?, JSONObject) -> Unit,
    private val onReady: () -> Unit = {},
) : Dialog(activity, android.R.style.Theme_Material_NoActionBar) {
    private val light = request.optBoolean("light")
    private val bg = Color.parseColor(if (light) "#F4F7FC" else "#0B1220")
    private val panel = Color.parseColor(if (light) "#FFFFFF" else "#151F31")
    private val ink = Color.parseColor(if (light) "#12213C" else "#F0F5FF")
    private val muted = Color.parseColor(if (light) "#50617A" else "#A1B2CC")
    private val accent = Color.parseColor(if (light) "#0956A9" else "#83BEFF")
    private fun dp(n: Int) = (context.resources.displayMetrics.density * n).toInt()
    private fun line() = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
    private fun LinearLayout.cell(view: View, height: Int, weight: Float = 0f) {
        addView(view, LinearLayout.LayoutParams(if (weight == 0f) -2 else 0, dp(height), weight))
    }
    private fun text(size: Int, color: Int = ink) = TextView(context).apply {
        gravity = Gravity.CENTER_VERTICAL
        setTextColor(color)
        textSize = size.toFloat()
        setSingleLine()
        ellipsize = TextUtils.TruncateAt.END
        setPadding(dp(12), 0, dp(8), 0)
    }
    private fun action(caption: String, click: () -> Unit) =
        Button(context, null, android.R.attr.borderlessButtonStyle).apply {
            text = caption
            textSize = 14f
            isAllCaps = false
            minWidth = dp(48)
            minimumWidth = dp(48)
            setTextColor(accent)
            setPadding(dp(10), 0, dp(10), 0)
            setSingleLine()
            ellipsize = TextUtils.TruncateAt.END
            setOnClickListener { click() }
        }
    private fun input() = EditText(context).apply {
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        setTextColor(ink)
        setHintTextColor(muted)
        textSize = 16f
        setSingleLine()
        setPadding(dp(12), 0, dp(12), 0)
        setBackgroundColor(panel)
    }

    private val header = text(18).apply { typeface = Typeface.DEFAULT_BOLD }
    internal val searchBox = input().apply {
        hint = "搜索记录或字段值"
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_FILTER
        imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
    }
    private val summary = text(13, muted)
    private val notice = text(13, accent)
    private val fieldButton = action("字段") { pickColumn() }
    private val filterButton = action("全部状态") { pickFilter() }
    private val undoButton = action("撤销") { undo() }
    internal val list = ListView(context).apply {
        setBackgroundColor(panel)
        dividerHeight = 1
        isVerticalScrollBarEnabled = true
    }
    // Keep the same input connection and viewport while switching modes.
    private val editor get() = searchBox
    private val cancelButton = action("取消") { endEdit() }
    private var filterText = ""
    private val searchInputType = searchBox.inputType
    private val saveButton = action("保存") { submit() }
    private val editBar = line()
    private var picker: AlertDialog? = null
    private val adapter = Records()
    // Immutable hits are safe to reuse on the UI thread until a write or
    // filter change. Keep only a bounded window of rendered cell values.
    private val recent = android.util.LruCache<String, LayerHits>(12)
    private val labels = android.util.LruCache<LayerItem, String>(128)
    private val edits = LinkedHashMap<String, LayerItem>()
    private var store: NativeLayerStore? = null
    private var filter = request.optString("filter", "all")
    private var field = 0
    private var editing: Draft? = null
    private var lastEdit: Draft? = null
    private var returnToSearch = false
    private var showRequestedUntil = 0L
    private var saving = false
    private var failed = false
    @Volatile private var ticket = 0L
    @Volatile private var disposed = false
    private var pendingFlush: Runnable? = null

    private data class Draft(val index: Int, val row: LayerItem, val column: LayerColumn)
    internal var hits = LayerHits(null, 0)
        private set
    internal var appliedQuery: String? = null
        private set
    internal fun itemAt(i: Int) = store!!.rows[hits.at(i)]

    fun start() {
        val page = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bg)
        }
        val bar = line()
        undoButton.isEnabled = false
        undoButton.alpha = 0.45f
        bar.cell(action("‹ 地图") { leave("map") }, 52)
        bar.cell(header, 52, 1f)
        bar.cell(undoButton, 52)
        bar.cell(action("完整表格") { leave("table") }, 52)
        page.addView(bar)
        editBar.cell(cancelButton, 52)
        editBar.cell(editor, 52, 1f)
        editBar.cell(saveButton, 52)
        cancelButton.visibility = View.GONE
        saveButton.visibility = View.GONE
        page.addView(editBar, -1, dp(52))
        val tools = line()
        tools.cell(filterButton, 46)
        tools.cell(summary, 46, 1f)
        tools.cell(fieldButton, 46, 1.25f)
        page.addView(tools)
        page.addView(list, LinearLayout.LayoutParams(-1, 0, 1f))
        page.addView(notice, -1, dp(38))
        setContentView(page)
        window?.apply {
            setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
            WindowCompat.setDecorFitsSystemWindows(this, false)
            WindowCompat.getInsetsController(this, decorView).apply {
                isAppearanceLightStatusBars = light
                isAppearanceLightNavigationBars = light
            }
            ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
                if (insets.isVisible(WindowInsetsCompat.Type.ime())) showRequestedUntil = 0L
                val edge = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
                view.setPadding(edge.left, edge.top, edge.right, edge.bottom)
                insets
            }
        }
        setCancelable(false)
        setOnKeyListener { _, key, event ->
            if (key != KeyEvent.KEYCODE_BACK) false else {
                if (event.action == KeyEvent.ACTION_UP) {
                    if (editing != null) endEdit() else leave("map")
                }
                true
            }
        }
        list.adapter = adapter
        searchBox.isEnabled = false
        filterText = request.optString("search")
        searchBox.setText(filterText)
        filterButton.text = filters[filter] ?: "全部状态"
        header.text = request.optString("name")
        notice.text = "正在读取本机图层…"
        searchBox.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                if (editing != null) return
                filterText = s.toString()
                refresh(true)
            }
        })
        editor.setOnEditorActionListener { _, action, event ->
            if (editing == null) return@setOnEditorActionListener false
            if (action == EditorInfo.IME_ACTION_DONE || action == EditorInfo.IME_ACTION_SEARCH ||
                (event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN)) {
                submit()
                true
            } else false
        }
        show()
        window?.setLayout(-1, -1)
        disk.post {
            if (cached != null) return@post ready(cached)
            val data = runCatching {
                NativeLayerStore(request.getString("layerId"), request.getLong("version"),
                    request.getJSONObject("tags")).also { it.begin(request.getJSONObject("projection")) }
            }.getOrNull()
            if (data == null) ready(null) else readPage(data, 0)
        }
    }

    private fun readPage(data: NativeLayerStore, page: Int) {
        if (disposed) return
        pull(page) receive@{ raw ->
            if (disposed) return@receive
            val complete = runCatching { data.append(page, raw) }.getOrElse {
                ready(null)
                return@receive
            }
            if (complete) return@receive ready(data)
            if (page == 0 && request.optString("search").isBlank() && filter == "all") {
                val first = data.rows.take(16).map { it.title }
                replies.post {
                    if (!disposed && store == null && !failed) {
                        list.adapter = Preview(first)
                        notice.text = "已显示首批记录，正在建立搜索索引…"
                    }
                }
            }
            readPage(data, page + 1)
        }
    }

    private fun ready(data: NativeLayerStore?) {
        replies.post ready@{
            if (disposed) return@ready
            if (data == null) {
                failed = true
                notice.text = "图层读取失败，请返回重新打开或使用完整表格"
            } else {
                store = data
                header.text = data.name
                list.adapter = adapter
                searchBox.isEnabled = true
                field = data.columns.indexOfFirst { it.key != "f_title" && it.editable }.coerceAtLeast(0)
                showField()
                notice.text = "点按名称或右侧字段编辑 · 点击定位返回地图"
                refresh(true)
                onReady()
            }
        }
    }

    fun release() {
        disposed = true
        disk.post {
            pendingFlush?.let { disk.removeCallbacks(it) }
            pendingFlush = null
        }
        picker?.dismiss()
        dismiss()
    }

    private fun leave(destination: String, id: String? = null) {
        if (disposed || saving) return
        if (editing != null) {
            notice.text = "请先保存或取消当前编辑"
            return
        }
        val data = store
        val result = JSONObject().put("view", destination).put("target", id).put("reload", failed)
            .put("search", searchBox.text.toString()).put("filter", filter)
            .put("version", data?.version ?: request.getLong("version"))
        release()
        if (data == null) return finish(null, result)
        disk.post {
            val changed = JSONArray()
            for (row in edits.values) changed.put(row.wire(data.layer))
            result.put("entries", changed)
            replies.post { finish(if (failed) null else data, result) }
        }
    }

    private fun refresh(reset: Boolean) {
        val data = store ?: return
        val query = filterText
        val bucket = filter
        val generation = ++ticket
        appliedQuery = null
        AttachmentPacing.noteInteraction()
        // Clearing the query is a projection of the existing snapshot.
        // A superseded long search must not hold up this frame.
        if (!saving && query.isEmpty() && bucket == "all") {
            applyHits(LayerHits(null, data.rows.size), query, reset)
            return
        }
        val local = if (!saving) recent.get(query) else null
        if (local != null) {
            // Already on the UI thread. Bind before the input frame is drawn.
            applyHits(local, query, reset)
            return
        }
        disk.post {
            if (generation != ticket || disposed) return@post
            val result = data.search(query, bucket) { generation != ticket || disposed } ?: return@post
            replies.post apply@{
                if (generation != ticket || disposed) return@apply
                applyHits(result, query, reset)
            }
        }
    }

    private fun applyHits(result: LayerHits, query: String, reset: Boolean) {
        val unchanged = hits === result ||
            (hits.positions == null && result.positions == null && hits.count == result.count)
        val previousCount = hits.count
        hits = result
        appliedQuery = query
        if (!saving && query.length <= 256) recent.put(query, result)
        if (previousCount != hits.count || summary.text.isEmpty()) summary.text = "${hits.count} 条"
        if (reset && (list.firstVisiblePosition != 0 || (list.getChildAt(0)?.top ?: 0) < 0)) list.setSelection(0)
        if (!unchanged) {
            adapter.notifyDataSetChanged()
        } else if (!reset) {
            for (i in 0 until list.childCount) {
                val row = list.getChildAt(i) as? Row ?: continue
                val position = list.firstVisiblePosition + i
                if (position < hits.count) row.bind(hits.at(position), itemAt(position))
            }
        }
        if (!saving && editing == null && !failed && edits.isEmpty()) {
            val hint = if (hits.count == 0) "没有匹配的记录，请调整搜索或筛选" else "点按名称或右侧字段编辑 · 点击定位返回地图"
            if (notice.text != hint) notice.text = hint
        }
    }

    private fun choose(title: String, labels: List<String>, select: (Int) -> Unit) {
        picker = AlertDialog.Builder(context).setTitle(title)
            .setItems(labels.toTypedArray()) { _, i -> select(i) }
            .setNegativeButton("取消", null).show()
    }
    private fun pickFilter() {
        if (store == null || editing != null || saving) return
        choose("按状态筛选", filters.values.toList()) { i ->
            recent.evictAll()
            filter = filters.keys.elementAt(i)
            filterButton.text = filters[filter]
            refresh(true)
        }
    }
    private fun pickColumn() {
        val data = store ?: return
        if (editing != null || saving) return
        choose("显示字段", data.columns.map { it.title }) { i ->
            labels.evictAll()
            field = i
            showField()
            adapter.notifyDataSetChanged()
        }
    }
    private fun showField() {
        fieldButton.text = store!!.columns[field].title + "  ▾"
    }

    // Immutable first-page preview. No edit or partial search is possible
    // before the final revision-checked page has been indexed.
    private inner class Preview(val titles: List<String>) : BaseAdapter() {
        override fun getCount() = titles.size
        override fun getItem(position: Int) = titles[position]
        override fun getItemId(position: Int) = position.toLong()
        override fun isEnabled(position: Int) = false
        override fun getView(position: Int, convert: View?, parent: ViewGroup) =
            (convert as? TextView ?: text(16, muted).apply { height = dp(58) }).apply { text = getItem(position) }
    }

    private inner class Records : BaseAdapter() {
        override fun getCount() = hits.count
        override fun getItem(position: Int) = itemAt(position)
        override fun getItemId(position: Int) = hits.at(position).toLong()
        override fun hasStableIds() = true
        override fun getView(position: Int, convert: View?, parent: ViewGroup): View {
            val line = convert as? Row ?: Row()
            line.bind(hits.at(position), getItem(position))
            return line
        }
    }

    private inner class Row : LinearLayout(this@NativeLayerDialog.context) {
        private val titleCell = text(16)
        private val valueCell = text(15, accent)
        private val locate = text(14, accent).apply {
            gravity = Gravity.CENTER
            width = dp(66)
            setOnClickListener { record?.let { leave("map", it.id) } }
        }
        private var record: LayerItem? = null
        private var index = 0
        private var col: LayerColumn? = null
        init {
            cell(titleCell, 58, 1.4f)
            cell(valueCell, 58, 1f)
            cell(locate, 58)
            titleCell.setOnClickListener { edit(store!!.columns.first { it.key == "f_title" }) }
            valueCell.setOnClickListener { col?.let(::edit) }
        }
        private fun edit(column: LayerColumn) {
            val r = record ?: return
            if (store?.rows?.get(index) === r && appliedQuery != null) begin(Draft(index, r, column))
        }
        fun bind(position: Int, item: LayerItem) {
            index = position
            val column = store!!.columns[field]
            if (record === item && col === column) return
            record = item
            col = column
            val title = item.title.ifBlank { "未命名" }
            if (titleCell.text != title) titleCell.text = title
            val value = labels.get(item) ?: column.display(JSONObject(item.json))
                .ifBlank { "—" }.also { labels.put(item, it) }
            if (valueCell.text != value) valueCell.text = value
            if (valueCell.contentDescription != column.title + " " + value) {
                valueCell.contentDescription = column.title + " " + value
            }
            val label = if (item.status == "unplaced") "待定位" else "定位"
            if (locate.text != label) locate.text = label
        }
    }

    // Changing text buffers restarts the keyboard even when the field type
    // stays the same. End composition before reusing the current buffer.
    private fun replaceInput(value: String, select: Boolean) {
        // Send one consistent text/selection update to the IME. In particular
        // do not restart composition between restoring a filter and its caret.
        editor.beginBatchEdit()
        try {
            val text = editor.text
            android.view.inputmethod.BaseInputConnection.removeComposingSpans(text)
            if (!TextUtils.equals(text, value)) text.replace(0, text.length, value)
            if (select) editor.selectAll() else editor.setSelection(text.length)
        } finally {
            editor.endBatchEdit()
        }
    }

    private fun begin(draft: Draft) {
        if (editing != null || saving || failed) return
        val column = draft.column
        val values = JSONObject(draft.row.json)
        if (!column.editable || values.opt(column.key) is JSONObject || values.opt(column.key) is JSONArray) {
            notice.text = "请在完整表格或地图中编辑此字段"
            return
        }
        val previous = if (values.isNull(column.key)) "" else values.optString(column.key)
        if (column.choices.isNotEmpty() || column.kind == "relation") {
            val ids = column.choices.keys.toMutableList()
            val labels = column.choices.values.toMutableList()
            if (!column.required) { ids.add(""); labels.add("清空") }
            choose(column.title, labels) { i -> commit(draft, column.parse(ids[i])) }
            return
        }
        editing = draft
        val visible = ViewCompat.getRootWindowInsets(editor)?.isVisible(WindowInsetsCompat.Type.ime()) == true
        // A filtered edit continues the search session. An IME may take
        // several frames to appear, especially after opening a field picker.
        returnToSearch = searchBox.hasFocus() && (visible || filterText.isNotBlank())
        cancelButton.visibility = View.VISIBLE
        saveButton.visibility = View.VISIBLE
        notice.text = column.title + " · " + draft.row.title
        editor.hint = column.title
        // Do not restart the search keyboard for every filtered cell.
        // A direct tap outside a search still opens a field-specific IME.
        val type = if (returnToSearch) searchInputType else when (column.kind) {
            "integer" -> InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_SIGNED
            "number" -> InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_SIGNED or InputType.TYPE_NUMBER_FLAG_DECIMAL
            "url" -> InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            else -> InputType.TYPE_CLASS_TEXT
        }
        if (editor.inputType != type) editor.inputType = type
        editor.error = null
        replaceInput(previous, select = true)
        editor.requestFocus()
        val now = android.os.SystemClock.uptimeMillis()
        if (!visible && now >= showRequestedUntil) {
            val ime = context.getSystemService(InputMethodManager::class.java)
            if (ime?.showSoftInput(editor, InputMethodManager.SHOW_IMPLICIT) == true) {
                // Bound retries if a hardware keyboard suppresses the request.
                showRequestedUntil = now + 750L
            }
        }
    }
    private fun endEdit() {
        if (saving) return
        restoreSearch()
        notice.text = if (failed) "未确认保存，请返回并重新打开" else "点按字段编辑"
    }
    private fun restoreSearch() {
        editor.error = null
        editor.hint = "搜索记录或字段值"
        if (editor.inputType != searchInputType) editor.inputType = searchInputType
        replaceInput(filterText, select = false)
        cancelButton.visibility = View.GONE
        saveButton.visibility = View.GONE
        editing = null
        if (!returnToSearch) {
            showRequestedUntil = 0L
            editor.post {
                if (!disposed && editing == null && !returnToSearch) {
                    context.getSystemService(InputMethodManager::class.java)
                        ?.hideSoftInputFromWindow(editor.windowToken, 0)
                }
            }
        }
    }
    private fun submit() {
        val draft = editing ?: return
        if (saving || failed) return
        val value = try { draft.column.parse(editor.text.toString()) }
        catch (e: IllegalArgumentException) { editor.error = e.message; return }
        commit(draft, value)
    }
    private fun undo() {
        val previous = lastEdit ?: return
        if (editing != null || saving || failed) return
        val current = store!!.rows[previous.index]
        val old = JSONObject(previous.row.json)
        commit(previous.copy(row = current), old.opt(previous.column.key), undoing = true)
    }
    private fun commit(draft: Draft, value: Any?, undoing: Boolean = false) {
        val data = store ?: return
        saving = true
        ++ticket
        recent.evictAll()
        val sentText = editing?.let { editor.text.toString() }
        val query = filterText
        val bucket = filter
        val visibleColumn = data.columns[field]
        // Keep the editor in place while the write is in flight. Restore
        // the filter and bind the committed row in a single traversal.
        val pending = Runnable { if (saving) notice.text = "保存中…" }
        disk.post {
            val updated = runCatching {
                data.save(draft.index, draft.row, draft.column, value, storage)
            }.getOrNull()
            // Pre-compute the visible column label off the UI thread so Row.bind
            // never parses JSONObject(item.json) during the commit frame.
            val display = if (updated !== draft.row && updated != null) {
                if (visibleColumn === draft.column && value !is Double) {
                    visibleColumn.displayScalar(value).ifBlank { "—" }
                } else {
                    visibleColumn.display(JSONObject(updated.json)).ifBlank { "—" }
                }
            } else null
            // A changed title may invalidate a broad search. Deliver the receipt first.
            val result = if (updated != null) data.cachedHits(query, bucket) else null
            // Only one edit can be outstanding. Deliver its confirmed value
            // before a pending layout pass, without reordering storage work.
            replies.postAtFrontOfQueue acknowledge@{
                if (disposed) return@acknowledge
                saving = false
                replies.removeCallbacks(pending)
                if (updated == null) {
                    failed = true
                    notice.text = "未确认保存，请复制草稿后返回重新打开"
                    return@acknowledge
                }
                if (updated !== draft.row) {
                    if (data.columns[field] === visibleColumn) {
                        display?.let { labels.put(updated, it) }
                    }
                    edits[updated.id] = updated
                    lastEdit = if (undoing) null else draft
                    if (undoButton.isEnabled != (lastEdit != null)) {
                        undoButton.isEnabled = lastEdit != null
                        undoButton.alpha = if (lastEdit != null) 1f else 0.45f
                    }
                }
                // The IME may have delivered more input after Done. Keep
                // that text and base the next save on the confirmed revision.
                val continued = sentText != null && !TextUtils.equals(editor.text, sentText)
                if (continued) editing = draft.copy(row = updated)
                else if (sentText != null) restoreSearch()
                notice.text = when {
                    continued -> "已保留新输入，请再次保存"
                    undoing -> "已撤销"
                    else -> "已保存到本机"
                }
                if (result != null && query == filterText && bucket == filter) {
                    applyHits(result, query, false)
                } else refresh(false)
            }
            // Defer index maintenance past the commit frame; search() flushes on demand if needed sooner.
            pendingFlush?.let { disk.removeCallbacks(it) }
            val task = Runnable { if (!disposed) data.flushIndex() }
            pendingFlush = task
            disk.postDelayed(task, 50)
        }
        replies.postDelayed(pending, 80)
    }

    private companion object {
        val filters = linkedMapOf("all" to "全部状态", "visited" to "已打卡", "wishlist" to "想去", "unplaced" to "待定位")
    }
}
