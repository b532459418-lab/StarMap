package app.starmap.android

import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import java.io.ByteArrayOutputStream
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
import app.starmap.mobile.OfflineCaptureController
import app.starmap.mobile.SqliteRuntimeAudit
import app.starmap.mobile.StarMapMobileBridge
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale
import java.util.UUID

/**
 * StarMap Community Android entry point (2026 Full-Bleed Spatial Glass Atlas).
 *
 * Hosts the unified Spatial Glass UI + MapLibre GL v5 3D Earth on `https://starmap.local`,
 * backed directly by the native Rust `libstarmap_bridge.so` + Format v5 SQLite engine.
 */
class MainActivity : ComponentActivity() {

    private var bridge: StarMapMobileBridge? = null
    private var controller: OfflineCaptureController? = null
    private var currentViewport: MapViewportState = MapViewportState(
        projection = StarMapMobileBridge.PROJECTION_GLOBE_3D,
    )
    private var sqliteVersionLabel: String = "离线"
    private var activeLayerId: String = OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID
    private var selectedEntryId: String? = null
    private var pendingPhotoTargetKey: String? = null
    private var nextScriptNonce: Long = 0L

    private var mapUiState by mutableStateOf(
        MapCanvasUiState(projection = StarMapMobileBridge.PROJECTION_GLOBE_3D),
    )

    private val photoPickerLauncher = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia(),
    ) { uri: Uri? ->
        val target = pendingPhotoTargetKey ?: selectedEntryId
        if (uri != null && !target.isNullOrBlank()) {
            runCatching { loadScaledPhotoDataUri(uri) }.getOrNull()?.let { dataUri ->
                val script = "window.StarMapApp && window.StarMapApp.setPhotoDataUrl(" +
                    "${JSONObject.quote(target)}, ${JSONObject.quote(dataUri)});"
                enqueueWebScript(script)
            }
        }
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
        initializeOfflineLibrary()

        setContent {
            MaterialTheme {
                MapCanvasScreen(
                    uiState = mapUiState,
                    onHostReady = { viewport ->
                        currentViewport = viewport.copy(projection = currentViewport.projection)
                        refreshHydratedState()
                    },
                    onAppMessage = { msg -> handleWebAppMessage(msg) },
                    onPhotoScriptConsumed = {
                        mapUiState = mapUiState.copy(pendingPhotoScript = null)
                    },
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
    }

    override fun onDestroy() {
        runCatching { controller?.close() }
            .onFailure { err -> Log.w(TAG, "Error closing StarMap library handle", err) }
        controller = null
        bridge = null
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
            captureController.ensureDefaultMapDocument(
                layerId = activeLayerId,
                includeObservationLayer = false,
            )
            refreshHydratedState()
        } catch (t: Throwable) {
            Log.w(TAG, "Native starmap_bridge unavailable; starting in standalone fallback mode", t)
            bridge = null
            controller = null
            sqliteVersionLabel = "预览"
        }
    }

    private fun ensureStarterWorkspaceSeeded(
        nativeBridge: StarMapMobileBridge,
        captureController: OfflineCaptureController,
    ) {
        val persistedLayers = runCatching { captureController.listLayers() }.getOrDefault(emptyList())
        if (persistedLayers.isNotEmpty()) {
            activeLayerId = persistedLayers
                .firstOrNull { it.layerId == OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID }
                ?.layerId
                ?: persistedLayers.first().layerId
            return
        }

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
        activeLayerId = OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID

        seedBuilding(nativeBridge, handle, RIVERBEND_ENTITY_ID, "河湾图书馆", "concrete", 2018, "revisit", "rec-android-riverbend", 35.6812, 139.7671)
        seedBuilding(nativeBridge, handle, TIMBER_ENTITY_ID, "木屋展亭", "timber", 2021, "visited", "rec-android-timber", 47.3769, 8.5417)
        seedBuilding(nativeBridge, handle, NORTH_WHARF_ENTITY_ID, "北岸旧仓", "brick", 1954, "queued", "rec-android-northbank", null, null)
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

            "pick_photo" -> {
                pendingPhotoTargetKey = msg.optString("targetKey").ifBlank { selectedEntryId }
                photoPickerLauncher.launch(
                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                )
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
        }

        val activeBridge = bridge ?: return
        val activeController = controller ?: return
        val handle = activeController.sessionHandle

        when (msg.optString("type")) {
            "select_layer" -> {
                val layerId = msg.optString("layerId").trim()
                if (layerId.isNotEmpty()) {
                    activeLayerId = layerId
                    selectedEntryId = null
                    refreshHydratedState()
                }
            }

            "select_entry" -> {
                selectedEntryId = msg.optString("entryId").ifBlank { null }
            }

            "create_layer" -> {
                val displayName = msg.optString("displayName", "新爱好图层").trim().ifEmpty { "新爱好图层" }
                val templateKey = msg.optString("templateKey", "architecture").trim().ifEmpty { "architecture" }
                val rawId = msg.optString("layerId").trim()
                val layerId = rawId.ifEmpty { "custom:${templateKey}_${UUID.randomUUID().toString().take(8)}" }
                runCatching {
                    activeController.createFreeLayer(layerId, displayName, templateKey)
                }.onSuccess { createdId ->
                    activeLayerId = createdId
                    selectedEntryId = null
                    refreshHydratedState("已创建图层「$displayName」")
                }
            }

            "create_record" -> {
                val title = msg.optString("title", "未命名地点").trim().ifEmpty { "未命名地点" }
                val incomingEntryId = msg.optString("entryId").trim()
                val entryId = incomingEntryId.ifEmpty { UUID.randomUUID().toString() }
                val patch = buildRecordPatch(msg, title)
                runCatching {
                    activeBridge.saveEntry(
                        handle = handle,
                        requestId = "create-$entryId",
                        layerId = activeLayerId,
                        entryId = entryId,
                        entityId = null,
                        expectedRevision = null,
                        patch = patch,
                        taskId = null,
                    )
                }.onSuccess {
                    selectedEntryId = entryId
                    refreshHydratedState("已记录「$title」✦")
                }
            }

            "update_record" -> {
                val entryId = msg.optString("entryId").trim()
                if (entryId.isEmpty()) return
                val title = msg.optString("title", "").trim()
                val patch = buildRecordPatch(msg, title.ifEmpty { null })
                runCatching {
                    activeBridge.saveEntry(
                        handle = handle,
                        requestId = "upd-$entryId-${System.currentTimeMillis()}",
                        layerId = activeLayerId,
                        entryId = entryId,
                        entityId = null,
                        expectedRevision = null,
                        patch = patch,
                        taskId = null,
                    )
                }.onSuccess {
                    selectedEntryId = entryId
                    refreshHydratedState()
                }
            }

            "delete_record" -> {
                val entryId = msg.optString("entryId").trim()
                if (entryId.isEmpty()) return
                runCatching {
                    activeBridge.deleteEntry(handle, entryId)
                }.onSuccess {
                    if (selectedEntryId == entryId) {
                        selectedEntryId = null
                    }
                    refreshHydratedState("已移除记录（可撤销）")
                }
            }

            "undo" -> {
                runCatching {
                    activeBridge.undo(handle)
                }.onSuccess { receipt ->
                    refreshHydratedState(if (receipt.undone) "已撤销上一步操作" else "暂无可撤销操作")
                }
            }

            "batch_status" -> {
                val status = msg.optString("status", "visited").trim().ifEmpty { "visited" }
                runCatching {
                    val view = activeController.queryLayer(activeLayerId)
                    val entryIds = view.entries.map { it.entryId }
                    if (entryIds.isNotEmpty()) {
                        activeController.applyBatchPatch(
                            layerId = activeLayerId,
                            entryIds = entryIds,
                            fieldKey = "f_status",
                            newValue = status,
                        )
                    }
                }.onSuccess {
                    refreshHydratedState("批量状态更新已保存")
                }
            }

            "place_coordinate" -> {
                val lat = msg.optDouble("lat", Double.NaN)
                val lon = msg.optDouble("lon", Double.NaN)
                if (lat.isNaN() || lon.isNaN()) return
                val targetId = msg.optString("entryId").ifBlank { selectedEntryId }
                if (!targetId.isNullOrBlank()) {
                    val patch = JSONObject().put(
                        "f_point",
                        JSONObject().put("lat", lat).put("lon", lon).put("precision", "exact"),
                    )
                    runCatching {
                        activeBridge.saveEntry(
                            handle = handle,
                            requestId = "place-$targetId-${System.currentTimeMillis()}",
                            layerId = activeLayerId,
                            entryId = targetId,
                            entityId = null,
                            expectedRevision = null,
                            patch = patch,
                            taskId = null,
                        )
                    }.onSuccess {
                        refreshHydratedState("空间坐标已落点保存")
                    }
                } else {
                    val entryId = "rec-pin-${UUID.randomUUID().toString().take(8)}"
                    val title = String.format(Locale.US, "新打卡点 (%.3f, %.3f)", lat, lon)
                    runCatching {
                        activeController.saveObservationCoordinate(activeLayerId, entryId, title, lat, lon)
                    }.onSuccess {
                        selectedEntryId = entryId
                        refreshHydratedState("已创建新打卡点")
                    }
                }
            }

            "clone_plaza_pack" -> {
                val displayName = msg.optString("displayName", "精选地图").trim().ifEmpty { "精选地图" }
                val templateKey = msg.optString("templateKey", "architecture").trim().ifEmpty { "architecture" }
                val layerId = msg.optString("layerId").trim()
                    .ifEmpty { "custom:${templateKey}_${UUID.randomUUID().toString().take(8)}" }
                runCatching {
                    val createdId = activeController.createFreeLayer(layerId, displayName, templateKey)
                    activeLayerId = createdId
                    val pins = msg.optJSONArray("pins")
                    if (pins != null) {
                        for (i in 0 until pins.length()) {
                            val pin = pins.optJSONObject(i) ?: continue
                            val incomingPinId = pin.optString("entryId").trim()
                            val eid = incomingPinId.ifEmpty { UUID.randomUUID().toString() }
                            val pTitle = pin.optString("title", "打卡点")
                            activeBridge.saveEntry(
                                handle = handle,
                                requestId = "clone-$eid",
                                layerId = createdId,
                                entryId = eid,
                                entityId = null,
                                expectedRevision = null,
                                patch = buildRecordPatch(pin, pTitle),
                                taskId = null,
                            )
                        }
                    }
                }.onSuccess {
                    refreshHydratedState("已将「$displayName」复刻到本地 SQLite 图层")
                }
            }

            "projection_changed" -> {
                val proj = msg.optString("projection", StarMapMobileBridge.PROJECTION_GLOBE_3D)
                currentViewport = currentViewport.copy(projection = proj)
            }
        }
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

    private fun loadScaledPhotoDataUri(uri: Uri): String? {
        val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, boundsOpts)
        }
        val rawW = boundsOpts.outWidth
        val rawH = boundsOpts.outHeight
        if (rawW <= 0 || rawH <= 0) return null

        var sampleSize = 1
        val maxRaw = maxOf(rawW, rawH)
        while (maxRaw / sampleSize > 1920) {
            sampleSize *= 2
        }

        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        var bitmap = contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, decodeOpts)
        } ?: return null

        val orientation = runCatching {
            contentResolver.openInputStream(uri)?.use { stream ->
                ExifInterface(stream).getAttributeInt(
                    ExifInterface.TAG_ORIENTATION,
                    ExifInterface.ORIENTATION_NORMAL,
                )
            } ?: ExifInterface.ORIENTATION_NORMAL
        }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)

        val matrix = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> {
                matrix.postRotate(90f)
                matrix.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_TRANSVERSE -> {
                matrix.postRotate(270f)
                matrix.postScale(-1f, 1f)
            }
        }
        if (!matrix.isIdentity) {
            val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
            if (rotated !== bitmap) {
                bitmap.recycle()
                bitmap = rotated
            }
        }

        val maxSide = 960
        val currentMax = maxOf(bitmap.width, bitmap.height)
        val scaled = if (currentMax > maxSide) {
            val scale = maxSide.toFloat() / currentMax.toFloat()
            val targetW = (bitmap.width * scale).toInt().coerceAtLeast(1)
            val targetH = (bitmap.height * scale).toInt().coerceAtLeast(1)
            Bitmap.createScaledBitmap(bitmap, targetW, targetH, true).also {
                if (it !== bitmap) bitmap.recycle()
            }
        } else {
            bitmap
        }

        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, 82, out)
        scaled.recycle()
        val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        return "data:image/jpeg;base64,$b64"
    }

    private fun buildRecordPatch(obj: JSONObject, title: String?): JSONObject = JSONObject().apply {
        if (!title.isNullOrBlank()) put("f_title", title)
        if (obj.has("material")) put("f_material", obj.optString("material", ""))
        if (obj.has("year") && !obj.isNull("year")) put("f_year", obj.optInt("year"))
        if (obj.has("status") && !obj.isNull("status")) put("f_status", obj.optString("status", "visited"))
        if (obj.has("note") && !obj.isNull("note")) put("f_note", obj.optString("note", ""))
        val lat = obj.optDouble("lat", Double.NaN)
        val lon = obj.optDouble("lon", Double.NaN)
        if (!lat.isNaN() && !lon.isNaN()) {
            put("f_point", JSONObject().put("lat", lat).put("lon", lon).put("precision", "exact"))
        }
    }

    private fun refreshHydratedState(toast: String? = null) {
        val activeController = controller ?: return
        runCatching {
            val persistedLayers = activeController.listLayers()
            if (persistedLayers.isNotEmpty() && persistedLayers.none { it.layerId == activeLayerId }) {
                activeLayerId = persistedLayers.first().layerId
            }
            val view = activeController.queryLayer(activeLayerId)
            val layersArr = JSONArray().apply {
                persistedLayers.forEach { layer ->
                    put(
                        JSONObject()
                            .put("layerId", layer.layerId)
                            .put("displayName", layer.resolveDisplayName()),
                    )
                }
            }

            val entriesArr = JSONArray()
            view.entries.forEach { entry ->
                val point = entry.values.optJSONObject("f_point")
                val lat = point?.optDouble("lat", Double.NaN)
                val lon = point?.optDouble("lon", Double.NaN)
                entriesArr.put(
                    JSONObject().apply {
                        put("entryId", entry.entryId)
                        put("layerId", entry.layerId)
                        put("title", entry.values.optString("f_title", entry.entryId))
                        put("material", entry.values.optString("f_material", ""))
                        if (entry.values.has("f_year") && !entry.values.isNull("f_year")) {
                            put("year", entry.values.optInt("f_year"))
                        }
                        put("status", entry.values.optString("f_status", "visited"))
                        put("note", entry.values.optString("f_note", ""))
                        if (lat != null && lon != null && !lat.isNaN() && !lon.isNaN()) {
                            put("lat", lat)
                            put("lon", lon)
                        }
                    },
                )
            }

            val payload = JSONObject().apply {
                put("runtimeLabel", "SQLite $sqliteVersionLabel")
                put("runtimeTooltip", "SQLite $sqliteVersionLabel · Format v5 离线就绪")
                put("activeLayerId", activeLayerId)
                put("selectedEntryId", selectedEntryId ?: JSONObject.NULL)
                put("projection", currentViewport.projection)
                put("layers", layersArr)
                put("entries", entriesArr)
                if (!toast.isNullOrBlank()) put("toast", toast)
            }

            mapUiState = mapUiState.copy(
                hydratedStateJson = payload.toString(),
                projection = currentViewport.projection,
                featureCount = view.placedCount,
            )
        }.onFailure { err ->
            Log.e(TAG, "Failed to hydrate Spatial Glass state", err)
        }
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
