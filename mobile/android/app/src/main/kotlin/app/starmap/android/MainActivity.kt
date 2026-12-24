package app.starmap.android

import android.content.ContentValues
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import java.io.IOException
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.starmap.android.ui.MapCanvasScreen
import app.starmap.android.ui.MapCanvasUiState
import app.starmap.android.ui.MapViewportState
import app.starmap.android.work.AttachmentPacing
import app.starmap.mobile.OfflineCaptureController
import app.starmap.mobile.SqliteRuntimeAudit
import app.starmap.mobile.StarMapMobileBridge
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale

/**
 * StarMap Community Android entry point (2026 Full-Bleed Spatial Glass Atlas).
 *
 * Hosts the unified Spatial Glass UI + MapLibre GL v5 3D Earth on `https://starmap.local`,
 * backed directly by the native Rust `libstarmap_bridge.so` + Format v5 SQLite engine.
 */
class MainActivity : ComponentActivity() {

    private var layerDialog: NativeLayerDialog? = null
    private var layerCache: NativeLayerStore? = null
    private var bridge: StarMapMobileBridge? = null
    private var controller: OfflineCaptureController? = null
    private var currentViewport: MapViewportState = MapViewportState(
        projection = StarMapMobileBridge.PROJECTION_GLOBE_3D,
    )
    private var sqliteVersionLabel: String = "离线"
    private var mediaCallback: android.webkit.ValueCallback<Array<Uri>>? = null
    // Receive messages directly on the serial SQLite looper. A slow
    // document provider must not sit ahead of a foreground edit.
    private val libraryThread = HandlerThread(
        "StarMap library", android.os.Process.THREAD_PRIORITY_FOREGROUND,
    ).apply { start() }
    private val disk = Handler(libraryThread.looper)
    private val exports = java.util.concurrent.Executors.newSingleThreadExecutor()
    // A committed edit should not wait behind the next layout traversal.
    // The WebView API still runs on the main looper.
    private val replies = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        Handler.createAsync(Looper.getMainLooper())
    } else Handler(Looper.getMainLooper())
    private val documentExport = DocumentExport(this, exports)
    private var nextScriptNonce: Long = 0L

    private var mapUiState by mutableStateOf(
        MapCanvasUiState(projection = StarMapMobileBridge.PROJECTION_GLOBE_3D),
    )

    private val photoPickerLauncher = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia(),
    ) { uri: Uri? ->
        val callback = mediaCallback
        mediaCallback = null
        callback?.onReceiveValue(uri?.let { arrayOf(it) })
    }

    private fun enqueueWebScript(script: String) {
        val nonce = ++nextScriptNonce
        mapUiState = mapUiState.copy(
            pendingPhotoScript = script,
            pendingPhotoScriptNonce = nonce,
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Queue open, bridge calls and close in order, without blocking the first frame.
        disk.post { initializeOfflineLibrary() }

        setContent {
            MaterialTheme {
                MapCanvasScreen(
                    uiState = mapUiState,
                    onHostReady = { viewport ->
                        currentViewport = viewport.copy(projection = currentViewport.projection)
                    },
                    onChooseMedia = { callback ->
                        mediaCallback?.onReceiveValue(null)
                        mediaCallback = callback
                        photoPickerLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
                    },
                    onAppMessage = { msg -> handleWebAppMessage(msg) },
                    onRequest = { msg, reply ->
                        if (msg.optString("type") == "document") documentExport.handle(msg, reply)
                        else disk.post {
                            val result = persistWorkspace(msg)
                            replies.post { if (!isDestroyed) reply(result) }
                        }
                    },
                    workspaceHandler = disk,
                    replyHandler = replies,
                    onWorkspace = ::persistWorkspace,
                    onTable = ::openTable,
                    onPageClosed = ::closePage,
                    onPhotoScriptConsumed = {
                        mapUiState = mapUiState.copy(pendingPhotoScript = null)
                    },
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
    }

    private fun openTable(
        msg: JSONObject, pull: (Int, (String) -> Unit) -> Unit, reply: (JSONObject) -> Unit,
    ) {
        if (isFinishing || isDestroyed || layerDialog != null) {
            reply(JSONObject().put("view", "table"))
            return
        }
        val cached = layerCache?.takeIf { it.layer == msg.optString("layerId") && it.version == msg.optLong("version") }
        layerCache = null
        val dialog = NativeLayerDialog(
            this,
            msg,
            disk,
            replies,
            ::persistWorkspace,
            cached,
            pull,
            { store, result ->
                if (layerDialog != null && !isDestroyed) {
                    layerDialog = null
                    layerCache = store
                    mapUiState = mapUiState.copy(isMapPaused = false)
                    reply(result)
                }
            },
            onReady = {
                if (!isDestroyed && layerDialog != null) {
                    mapUiState = mapUiState.copy(isMapPaused = true)
                }
            },
        )
        // The editor has its own window. Keep the map and its message
        // port alive, but exclude the covered activity from IME redraws
        // and pause background WebGL rendering once initial rows are loaded.
        val background = findViewById<android.view.View>(android.R.id.content)
        val previousVisibility = background.visibility
        dialog.setOnDismissListener {
            if (layerDialog == null || layerDialog === dialog) {
                background.visibility = previousVisibility
                mapUiState = mapUiState.copy(isMapPaused = false)
            }
        }
        layerDialog = dialog
        dialog.start()
        background.visibility = android.view.View.INVISIBLE
    }

    private fun closePage() {
        layerDialog?.release()
        layerDialog = null
        layerCache = null
        mapUiState = mapUiState.copy(isMapPaused = false)
        documentExport.reset()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        layerCache = null
    }

    override fun onUserInteraction() {
        super.onUserInteraction()
        AttachmentPacing.noteInteraction()
    }

    override fun onDestroy() {
        closePage()
        exports.shutdown()
        disk.post {
            runCatching { controller?.close() }
            controller = null
            bridge = null
        }
        libraryThread.quitSafely()
        super.onDestroy()
    }

    private fun initializeOfflineLibrary() {
        val dbFile = File(filesDir, DATABASE_FILE_NAME)
        try {
            val nativeBridge = StarMapMobileBridge()
            val (opened, captureController) = OfflineCaptureController.open(
                libraryId = DEFAULT_LIBRARY_ID,
                dbPath = dbFile.absolutePath,
                bridge = nativeBridge,
            )
            bridge = nativeBridge
            controller = captureController

            val audit = captureController.runtimeAudit()
            sqliteVersionLabel = audit?.version ?: "离线"
            Log.i(
                TAG,
                "StarMap Format v${opened.storeFormatVersion} ready: sqlite=$sqliteVersionLabel, walFix=${audit?.walResetFixVerified}",
            )

            ensureStarterWorkspaceSeeded(nativeBridge, captureController)
        } catch (t: Throwable) {
            Log.w(TAG, "Native storage unavailable; refusing unconfirmed edits", t)
            runCatching { controller?.close() }
            bridge = null
            controller = null
            sqliteVersionLabel = "预览"
        }
    }

    private fun ensureStarterWorkspaceSeeded(
        nativeBridge: StarMapMobileBridge,
        captureController: OfflineCaptureController,
    ) {
        // A map upsert advances the library revision even if nothing changed.
        // Only seed a new workspace. Never replace an existing user's map,
        // or treat a failed read as permission to create sample content.
        if (captureController.listLayers().isNotEmpty()) return

        val handle = captureController.sessionHandle
        val archLayer = JSONObject().apply {
            put("layerId", OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID)
            put("name", JSONObject().put("zh-Hans", DEFAULT_ARCH_LAYER_DISPLAY_NAME).put("en", "Architecture Notes"))
            put("definitionRevision", 1)
            put(
                "spatialMapping",
                JSONObject().apply {
                    put("mode", "direct_or_binding")
                    put("primaryGeometryField", "f_point")
                    put("fallbackRelation", JSONObject.NULL)
                    put("allowUnplaced", true)
                },
            )
            put(
                "fields",
                JSONArray()
                    .put(fieldDef("f_title", "名称", "Title", "text", required = true))
                    .put(fieldDef("f_material", "立面材料", "Material", "single_select", required = false))
                    .put(fieldDef("f_year", "年份", "Year", "number", required = false))
                    .put(fieldDef("f_status", "状态", "Status", "single_select", required = false))
                    .put(fieldDef("f_point", "主位置", "Location", "point", required = false))
                    .put(fieldDef("f_note", "打卡手记", "Note", "text", required = false)),
            )
        }
        nativeBridge.createLayer(handle, archLayer)

        seedBuilding(nativeBridge, handle, RIVERBEND_ENTITY_ID, "河湾图书馆", "concrete", 2018, "revisit", "rec-android-riverbend", 35.6812, 139.7671)
        seedBuilding(nativeBridge, handle, TIMBER_ENTITY_ID, "木屋展亭", "timber", 2021, "visited", "rec-android-timber", 47.3769, 8.5417)
        seedBuilding(nativeBridge, handle, NORTH_WHARF_ENTITY_ID, "北岸旧仓", "brick", 1954, "queued", "rec-android-northbank", null, null)
        captureController.ensureDefaultMapDocument()
    }

    private fun seedBuilding(
        nativeBridge: StarMapMobileBridge,
        handle: Long,
        entityId: String,
        title: String,
        material: String,
        year: Int,
        status: String,
        entryId: String,
        lat: Double?,
        lon: Double?,
    ) {
        val entity = JSONObject().apply {
            put("entityId", entityId)
            put("displayName", JSONObject().put("zh-Hans", title).put("en", title))
            put("memberships", JSONArray().put(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID))
        }
        nativeBridge.upsertEntity(handle, entity)

        val patch = JSONObject().apply {
            put("f_title", title)
            put("f_material", material)
            put("f_year", year)
            put("f_status", status)
            if (lat != null && lon != null) {
                put("f_point", JSONObject().put("lat", lat).put("lon", lon).put("precision", "exact"))
            } else {
                put("f_point", JSONObject.NULL)
            }
        }
        nativeBridge.saveEntry(
            handle = handle,
            requestId = "seed-$entryId",
            layerId = OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID,
            entryId = entryId,
            entityId = entityId,
            expectedRevision = null,
            patch = patch,
            taskId = null,
        )
    }

    private fun handleWebAppMessage(msg: JSONObject) {
        when (msg.optString("type")) {
            "theme_changed" -> {
                val isLight = msg.optString("theme", "dark").equals("light", ignoreCase = true)
                mapUiState = mapUiState.copy(isLightTheme = isLight)
                return
            }

            "export_poster" -> {
                val fileName = msg.optString("fileName", "StarMap-poster.png")
                val dataUrl = msg.optString("dataUrl", "")
                if (dataUrl.isBlank()) {
                    notifyWebToast("海报导出失败：缺少图像数据")
                    return
                }
                Thread {
                    val saved = runCatching { savePosterPng(fileName, dataUrl) }.getOrDefault(false)
                    runOnUiThread {
                        if (!isFinishing && !isDestroyed) {
                            notifyWebToast(
                                if (saved) "已保存拍立得海报至相册 Pictures/StarMap" else "海报保存失败，请重试",
                            )
                        }
                    }
                }.start()
                return
            }
            "projection_changed" -> {
                val proj = msg.optString("projection", StarMapMobileBridge.PROJECTION_GLOBE_3D)
                currentViewport = currentViewport.copy(projection = proj)
            }
        }
    }

    // Storage replies cannot share the one-shot toast slot. Each write has its
    // own completion, delivered back to the same WebView that requested it.
    private fun persistWorkspace(msg: JSONObject): String {
        AttachmentPacing.noteInteraction()
        val handle = controller?.sessionHandle
        val live = bridge
        return runCatching {
            check(handle != null && live != null)
            val page = msg.optJSONObject("page")
            val command = JSONObject()
                .put("op", if (page == null) "workspace" else "workspace_page")
                .put("scope", msg.getString("scope"))
            if (page != null) command.put("page", page)
            else command.put("change", msg.optJSONObject("change"))
            live.invokeRaw(handle, command.toString())
        }.getOrElse { """{"ok":false}""" }
    }

    private fun notifyWebToast(message: String) {
        val script = "window.StarMapApp && window.StarMapApp.showToast(${JSONObject.quote(message)});"
        enqueueWebScript(script)
    }

    private fun savePosterPng(rawFileName: String, dataUrl: String): Boolean {
        val base64Part = dataUrl.substringAfter("base64,", "").trim()
        if (base64Part.isEmpty()) return false
        val pngBytes = Base64.decode(base64Part, Base64.DEFAULT)
        if (pngBytes.isEmpty()) return false

        val sanitizedBase = rawFileName
            .replace(Regex("[\\\\/:*?\"<>|]"), "_")
            .trim()
            .ifEmpty { "StarMap-poster.png" }
        val safeFileName = if (sanitizedBase.lowercase(Locale.US).endsWith(".png")) {
            sanitizedBase
        } else {
            "$sanitizedBase.png"
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, safeFileName)
                put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/StarMap")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
            val collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            val itemUri = contentResolver.insert(collection, values) ?: return false
            try {
                contentResolver.openOutputStream(itemUri)?.use { out ->
                    out.write(pngBytes)
                    out.flush()
                } ?: throw IOException("Unable to open MediaStore output stream")
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                contentResolver.update(itemUri, values, null, null)
                return true
            } catch (t: Throwable) {
                runCatching { contentResolver.delete(itemUri, null, null) }
                throw t
            }
        }

        val targetDir = File(getExternalFilesDir(Environment.DIRECTORY_PICTURES) ?: filesDir, "StarMap")
        if (!targetDir.exists()) {
            targetDir.mkdirs()
        }
        File(targetDir, safeFileName).writeBytes(pngBytes)
        return true
    }


    private fun fieldDef(
        key: String,
        zhLabel: String,
        enLabel: String,
        type: String,
        required: Boolean,
    ): JSONObject = JSONObject().apply {
        put("key", key)
        put("label", JSONObject().put("zh-Hans", zhLabel).put("en", enLabel))
        put("type", type)
        put("required", required)
    }

    companion object {
        private const val TAG = "StarMapMain"
        private const val DATABASE_FILE_NAME = "starmap_community_v5.db"
        private const val DEFAULT_LIBRARY_ID = "lib-01930000-0000-7000-8000-000000000100"
        private const val DEFAULT_ARCH_LAYER_DISPLAY_NAME = "建筑观察"
        private const val RIVERBEND_ENTITY_ID = "ent-01930000-0000-7000-8000-000000000101"
        private const val TIMBER_ENTITY_ID = "ent-01930000-0000-7000-8000-000000000102"
        private const val NORTH_WHARF_ENTITY_ID = "ent-01930000-0000-7000-8000-000000000103"

        fun formatRuntimeAuditChip(audit: SqliteRuntimeAudit?): String {
            if (audit == null) return "SQLite unavailable | Community Offline"
            return "SQLite ${audit.version} | ${audit.journalMode.uppercase()} | Community Offline"
        }
    }
}
