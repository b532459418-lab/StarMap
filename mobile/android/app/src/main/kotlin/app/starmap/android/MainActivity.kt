package app.starmap.android

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.starmap.android.ui.CaptureObservationScreen
import app.starmap.android.ui.CaptureObservationUiState
import app.starmap.android.ui.LayerEntryItemUi
import app.starmap.android.ui.LayerListScreen
import app.starmap.android.ui.LayerListUiState
import app.starmap.android.ui.MapCanvasScreen
import app.starmap.android.ui.MapCanvasUiState
import app.starmap.android.ui.MapViewportState
import app.starmap.android.ui.PickedFeatureUi
import app.starmap.android.ui.PlacementFilter
import app.starmap.android.work.OfflineCaptureWorker
import app.starmap.mobile.EntryRecord
import app.starmap.mobile.OfflineCaptureController
import app.starmap.mobile.PhotoHandleRef
import app.starmap.mobile.SqliteRuntimeAudit
import app.starmap.mobile.StarMapMobileBridge
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.util.Locale
import java.util.UUID

private enum class AppDestination(val title: String) {
    MAP("地图"),
    LAYERS("图层"),
    CAPTURE("采集"),
}

private data class FreeLayerMeta(
    val layerId: String,
    val displayName: String,
    val templateKey: String,
)

private data class LayerTemplateOption(
    val key: String,
    val label: String,
)

private val FREE_LAYER_TEMPLATES = listOf(
    LayerTemplateOption(key = "architecture", label = "建筑"),
    LayerTemplateOption(key = "reading", label = "阅读"),
    LayerTemplateOption(key = "cinema", label = "电影"),
    LayerTemplateOption(key = "birding", label = "观鸟"),
    LayerTemplateOption(key = "default", label = "通用"),
)

private val AtlasSpaceBackdrop = Color(0xFF020817)
private val AtlasGlassPillBg = Color(0xDD0B1528)
private val AtlasGlassBorder = Color(0x3D94A3B8)
private val AtlasGlassInk = Color(0xFFEEF6FF)
private val AtlasGlassMuted = Color(0xFF94A3B8)
private val AtlasDotHealthy = Color(0xFF22C55E)
private val AtlasDotFallback = Color(0xFFF59E0B)
private val AtlasAccentChipBg = Color(0xFF1D4ED8)

/**
 * StarMap Community Android entry point (Map-First Mobile Atlas + MapLibre GL v5 2D/3D Globe).
 *
 * Initializes a file-backed Format v5 SQLite library under [getFilesDir] via
 * [StarMapMobileBridge] + [OfflineCaptureController], executes the §10.2.1 [runtimeAudit] gate
 * on startup, registers the default G1 map document, and coordinates the bottom-navigation shell
 * across [MapCanvasScreen], [LayerListScreen], and [CaptureObservationScreen].
 */
class MainActivity : ComponentActivity() {

    private var bridge: StarMapMobileBridge? = null
    private var controller: OfflineCaptureController? = null
    private var currentViewport: MapViewportState = MapViewportState(
        projection = StarMapMobileBridge.PROJECTION_GLOBE_3D,
    )
    private var placedPinSequence: Int = 1
    private val entryEntityLookup = mutableMapOf<String, String>()
    private val customLayers = mutableListOf<FreeLayerMeta>()

    private var activeDestination by mutableStateOf(AppDestination.MAP)
    private var sqliteVersionLabel by mutableStateOf("...")
    private var runtimeAuditVerified by mutableStateOf(false)
    private var activeLayerId by mutableStateOf(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID)
    private var activeLayerDisplayName by mutableStateOf(DEFAULT_ARCH_LAYER_DISPLAY_NAME)
    private var showCreateLayerDialog by mutableStateOf(false)
    private var mapUiState by mutableStateOf(
        MapCanvasUiState(projection = StarMapMobileBridge.PROJECTION_GLOBE_3D),
    )
    private var layerUiState by mutableStateOf(defaultEmptyLayerState())
    private var captureUiState by mutableStateOf(newDraftCaptureState(locationGranted = false))

    private val photoPickerLauncher = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia(),
    ) { uri: Uri? ->
        if (uri != null) {
            val mimeType = contentResolver.getType(uri) ?: "image/jpeg"
            val attachmentId = "att-${UUID.randomUUID()}"
            val handleRef = PhotoHandleRef(
                attachmentId = attachmentId,
                handleUri = uri.toString(),
                mimeType = mimeType,
                displayName = uri.lastPathSegment ?: "$attachmentId.jpg",
            )
            captureUiState = captureUiState.copy(
                attachedPhoto = handleRef,
                attachmentState = OfflineCaptureController.ATTACHMENT_STATE_LOCAL_REGISTERED,
                statusMessage = "Photo handle attached via Android Photo Picker (raw bytes stay local).",
            )
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val locationGranted = hasForegroundLocationPermission()
        captureUiState = newDraftCaptureState(locationGranted = locationGranted)
        initializeOfflineLibrary()

        setContent {
            MaterialTheme {
                StarMapAtlasShell(
                    activeLayerDisplayName = activeLayerDisplayName,
                    sqliteVersionLabel = sqliteVersionLabel,
                    runtimeAuditVerified = runtimeAuditVerified,
                    activeDestination = activeDestination,
                    showCreateLayerDialog = showCreateLayerDialog,
                    mapUiState = mapUiState,
                    layerUiState = layerUiState,
                    captureUiState = captureUiState,
                    onDestinationSelected = { destination ->
                        activeDestination = destination
                        when (destination) {
                            AppDestination.MAP -> refreshMapScene()
                            AppDestination.LAYERS -> refreshLayerList()
                            AppDestination.CAPTURE -> Unit
                        }
                    },
                    onCycleActiveLayer = { cycleActiveLayer() },
                    onOpenCreateLayerDialog = { showCreateLayerDialog = true },
                    onDismissCreateLayerDialog = { showCreateLayerDialog = false },
                    onConfirmCreateFreeLayer = { displayName, templateKey ->
                        showCreateLayerDialog = false
                        handleCreateFreeLayer(displayName = displayName, templateKey = templateKey)
                    },
                    onMapHostReady = { viewport ->
                        currentViewport = viewport.copy(projection = currentViewport.projection)
                        refreshMapScene(currentViewport)
                    },
                    onMapViewportChanged = { viewport ->
                        currentViewport = viewport
                        refreshMapScene(viewport)
                    },
                    onMapProjectionChanged = { projection, viewport ->
                        currentViewport = viewport.copy(projection = projection)
                        refreshMapScene(currentViewport)
                    },
                    onMapPickAt = { lat, lon, toleranceDeg ->
                        handleMapPick(lat = lat, lon = lon, toleranceDeg = toleranceDeg)
                    },
                    onMapPlaceCoordinate = { lat, lon ->
                        handlePlaceCoordinate(lat = lat, lon = lon)
                    },
                    onRecordObservationForPicked = { picked ->
                        handleRecordObservationForPicked(picked)
                    },
                    onClearMapSelection = {
                        mapUiState = mapUiState.copy(pickedFeature = null)
                    },
                    onFilterSelected = { filter ->
                        layerUiState = layerUiState.copy(activeFilter = filter)
                    },
                    onEntryClick = { entry ->
                        openEntryInCapture(entry)
                    },
                    onNewObservationClick = {
                        captureUiState = newDraftCaptureState(locationGranted = hasForegroundLocationPermission())
                        activeDestination = AppDestination.CAPTURE
                    },
                    onNoteChanged = { updatedNote ->
                        captureUiState = captureUiState.copy(note = updatedNote)
                    },
                    onPickPhoto = {
                        photoPickerLauncher.launch(
                            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                        )
                    },
                    onClearPhoto = {
                        captureUiState = captureUiState.copy(
                            attachedPhoto = null,
                            attachmentState = null,
                            statusMessage = "Photo attachment removed from draft.",
                        )
                    },
                    onSaveOffline = { saveCurrentObservationOffline() },
                    onExportPortableBackup = { exportPortableBackup() },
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

    private fun hasForegroundLocationPermission(): Boolean {
        val fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        return fine || coarse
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
            sqliteVersionLabel = audit?.version ?: "offline"
            runtimeAuditVerified = audit?.walResetFixVerified == true

            Log.i(
                TAG,
                "StarMap Format v${opened.storeFormatVersion} ready: " +
                    "bridge=v${opened.bridgeContractVersion}, dist=${opened.distribution}, " +
                    "sqlite=${audit?.version ?: "unknown"}, walFix=${audit?.walResetFixVerified}, " +
                    "journal=${audit?.journalMode}, sync=${audit?.synchronousLevel}, " +
                    "fk=${audit?.foreignKeys}, sourceId=${audit?.sourceId}, db=${dbFile.absolutePath}",
            )

            ensureStarterWorkspaceSeeded(nativeBridge, captureController)
            val hasObservationLayer = runCatching { captureController.queryObservations() }.isSuccess
            captureController.ensureDefaultMapDocument(includeObservationLayer = hasObservationLayer)
            refreshLayerList()
            refreshMapScene(currentViewport)
        } catch (t: Throwable) {
            // Gracefully survive missing native libstarmap_bridge.so in preview / host-only contexts.
            Log.w(TAG, "Native starmap_bridge unavailable; starting in offline UI fallback mode", t)
            bridge = null
            controller = null
            sqliteVersionLabel = "fallback"
            runtimeAuditVerified = false
            layerUiState = defaultEmptyLayerState()
            mapUiState = MapCanvasUiState(
                projection = StarMapMobileBridge.PROJECTION_GLOBE_3D,
                lastActionBanner = "Native starmap_bridge unavailable (${t.javaClass.simpleName}).",
            )
            captureUiState = captureUiState.copy(
                statusMessage = "Native bridge unavailable in this runtime (${t.javaClass.simpleName}).",
            )
        }
    }

    private fun ensureStarterWorkspaceSeeded(
        nativeBridge: StarMapMobileBridge,
        captureController: OfflineCaptureController,
    ) {
        val existingArch = runCatching {
            captureController.queryLayer(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID)
        }.getOrNull()
        val existingObs = runCatching { captureController.queryObservations() }.getOrNull()
        if (existingArch != null && existingObs != null && existingArch.totalCount >= 2) {
            return
        }

        val handle = captureController.sessionHandle

        if (existingArch == null) {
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
                        .put(fieldDef("f_point", "主位置", "Location", "point", required = false)),
                )
            }
            nativeBridge.createLayer(handle, archLayer)
        }

        if (existingObs == null) {
            val obsLayer = JSONObject().apply {
                put("layerId", OfflineCaptureController.DEFAULT_OBSERVATION_LAYER_ID)
                put("name", JSONObject().put("zh-Hans", "现场观察").put("en", "Field Observations"))
                put("definitionRevision", 1)
                put(
                    "spatialMapping",
                    JSONObject().apply {
                        put("mode", "relation_inherited")
                        put("primaryGeometryField", "f_capture_point")
                        put("fallbackRelation", "rel_building")
                        put("allowUnplaced", true)
                    },
                )
                put(
                    "fields",
                    JSONArray()
                        .put(fieldDef("f_observed_at", "观察时间", "Observed At", "datetime", required = true))
                        .put(fieldDef("f_note", "观察笔记", "Note", "text", required = false))
                        .put(fieldDef("rel_building", "关联建筑", "Building", "relation", required = true)),
                )
            }
            nativeBridge.createLayer(handle, obsLayer)
        }

        seedBuilding(
            nativeBridge = nativeBridge,
            handle = handle,
            entityId = RIVERBEND_ENTITY_ID,
            zhName = "河湾图书馆",
            enName = RIVERBEND_DISPLAY_NAME,
            entryId = "rec-android-starter-riverbend-library",
            requestId = "seed-android-starter-riverbend-library",
            lat = 31.2304,
            lon = 121.4737,
        )
        seedBuilding(
            nativeBridge = nativeBridge,
            handle = handle,
            entityId = TIMBER_ENTITY_ID,
            zhName = "木屋展亭",
            enName = TIMBER_DISPLAY_NAME,
            entryId = "rec-android-starter-timber-pavilion",
            requestId = "seed-android-starter-timber-pavilion",
            lat = 35.6762,
            lon = 139.6503,
        )
        seedBuilding(
            nativeBridge = nativeBridge,
            handle = handle,
            entityId = NORTH_WHARF_ENTITY_ID,
            zhName = "北岸旧仓",
            enName = NORTH_WHARF_DISPLAY_NAME,
            entryId = "rec-android-starter-north-wharf",
            requestId = "seed-android-starter-north-wharf",
            lat = null,
            lon = null,
        )
    }

    private fun seedBuilding(
        nativeBridge: StarMapMobileBridge,
        handle: Long,
        entityId: String,
        zhName: String,
        enName: String,
        entryId: String,
        requestId: String,
        lat: Double?,
        lon: Double?,
    ) {
        val entity = JSONObject().apply {
            put("entityId", entityId)
            put("displayName", JSONObject().put("zh-Hans", zhName).put("en", enName))
            put("memberships", JSONArray().put(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID))
        }
        nativeBridge.upsertEntity(handle, entity)

        val patch = JSONObject().apply {
            put("f_title", enName)
            if (lat != null && lon != null) {
                put(
                    "f_point",
                    JSONObject().apply {
                        put("lat", lat)
                        put("lon", lon)
                        put("precision", "exact")
                    },
                )
            } else {
                put("f_point", JSONObject.NULL)
            }
        }
        nativeBridge.saveEntry(
            handle = handle,
            requestId = requestId,
            layerId = OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID,
            entryId = entryId,
            entityId = entityId,
            expectedRevision = null,
            patch = patch,
            taskId = null,
        )
    }

    private fun cycleActiveLayer() {
        val selectable = buildList {
            add(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID to DEFAULT_ARCH_LAYER_DISPLAY_NAME)
            customLayers.forEach { add(it.layerId to it.displayName) }
        }
        if (selectable.size <= 1) return
        val currentIdx = selectable.indexOfFirst { it.first == activeLayerId }
        val next = selectable[(currentIdx + 1) % selectable.size]
        activeLayerId = next.first
        activeLayerDisplayName = next.second
        mapUiState = mapUiState.copy(lastActionBanner = "已切换当前写入图层：${next.second}")
    }

    private fun handleCreateFreeLayer(displayName: String, templateKey: String) {
        val activeController = controller
        if (activeController == null) {
            mapUiState = mapUiState.copy(
                lastActionBanner = "无法创建图层：starmap_bridge 未加载。",
            )
            return
        }

        val trimmedName = displayName.trim()
        if (trimmedName.isEmpty()) return

        val asciiSlug = trimmedName
            .lowercase(Locale.US)
            .replace(Regex("[^a-z0-9]+"), "_")
            .trim('_')
            .take(24)
        val suffix = UUID.randomUUID().toString().take(6)
        val layerId = if (asciiSlug.isNotEmpty()) {
            "custom:${asciiSlug}_$suffix"
        } else {
            "custom:layer_$suffix"
        }

        runCatching {
            activeController.createFreeLayer(
                layerId = layerId,
                displayName = trimmedName,
                templateKey = templateKey,
            )
        }.onSuccess { createdId ->
            customLayers.add(
                FreeLayerMeta(
                    layerId = createdId,
                    displayName = trimmedName,
                    templateKey = templateKey,
                ),
            )
            activeLayerId = createdId
            activeLayerDisplayName = trimmedName
            mapUiState = mapUiState.copy(
                lastActionBanner = "已创建图层「$trimmedName」($createdId)",
            )
            refreshLayerList()
            refreshMapScene(currentViewport)
        }.onFailure { err ->
            Log.e(TAG, "Failed to create free layer $layerId", err)
            mapUiState = mapUiState.copy(
                lastActionBanner = "创建图层失败: ${err.message ?: err.javaClass.simpleName}",
            )
        }
    }

    private fun refreshMapScene(viewport: MapViewportState = currentViewport) {
        val activeController = controller ?: return
        runCatching {
            activeController.resolveSceneJson(
                projection = viewport.projection,
                minLat = viewport.minLat,
                maxLat = viewport.maxLat,
                minLon = viewport.minLon,
                maxLon = viewport.maxLon,
                zoom = viewport.zoom,
            )
        }.onSuccess { scene ->
            val features = scene.optJSONArray("features")
            val parity = scene.optString("paritySha256", "--")
            val projection = scene.optString("projection", viewport.projection)
            mapUiState = mapUiState.copy(
                sceneJson = scene.toString(),
                projection = projection,
                featureCount = features?.length() ?: 0,
                paritySha256 = parity,
            )
        }.onFailure { err ->
            Log.e(TAG, "Failed to resolve G1 map scene", err)
            mapUiState = mapUiState.copy(
                lastActionBanner = "场景解析失败: ${err.message ?: err.javaClass.simpleName}",
            )
        }
    }

    private fun handleMapPick(lat: Double, lon: Double, toleranceDeg: Double) {
        val activeController = controller ?: return
        runCatching {
            activeController.pickFeatureAt(
                lat = lat,
                lon = lon,
                toleranceDeg = toleranceDeg,
                projection = currentViewport.projection,
                minLat = currentViewport.minLat,
                maxLat = currentViewport.maxLat,
                minLon = currentViewport.minLon,
                maxLon = currentViewport.maxLon,
                zoom = currentViewport.zoom,
            )
        }.onSuccess { pickResult ->
            val hits = pickResult.optJSONArray("hits")
            val mutatedStore = pickResult.optBoolean("mutatedStore", false)
            if (hits != null && hits.length() > 0) {
                val top = hits.getJSONObject(0)
                mapUiState = mapUiState.copy(
                    pickedFeature = PickedFeatureUi(
                        featureId = top.getString("featureId"),
                        entryId = top.getString("entryId"),
                        layerId = top.getString("layerId"),
                        label = top.optString("label", top.getString("entryId")),
                        distanceDeg = top.optDouble("distanceDeg", 0.0),
                        paritySha256 = mapUiState.paritySha256,
                        mutatedStore = mutatedStore,
                    ),
                    lastActionBanner = null,
                )
            } else {
                mapUiState = mapUiState.copy(pickedFeature = null)
            }
        }.onFailure { err ->
            Log.e(TAG, "Failed to pick map feature", err)
        }
    }

    private fun handlePlaceCoordinate(lat: Double, lon: Double) {
        val activeController = controller ?: return
        val seq = placedPinSequence++
        val entryId = "rec-map-pin-${UUID.randomUUID().toString().take(8)}"
        val coordLabel = String.format(Locale.US, "%.4f, %.4f", lat, lon)
        val title = "点图定位 #$seq ($coordLabel)"
        val targetLayerId = activeLayerId

        runCatching {
            activeController.saveObservationCoordinate(
                layerId = targetLayerId,
                entryId = entryId,
                title = title,
                lat = lat,
                lon = lon,
            )
        }.onSuccess { receipt ->
            mapUiState = mapUiState.copy(
                pickedFeature = null,
                lastActionBanner = "已写入 [$activeLayerDisplayName]: $title (rev ${receipt.entryRevision})",
            )
            refreshLayerList()
            refreshMapScene(currentViewport)
        }.onFailure { err ->
            Log.e(TAG, "Failed to save map-picked coordinate", err)
            mapUiState = mapUiState.copy(
                lastActionBanner = "点图保存失败: ${err.message ?: err.javaClass.simpleName}",
            )
        }
    }

    private fun handleRecordObservationForPicked(picked: PickedFeatureUi) {
        val targetEntity = entryEntityLookup[picked.entryId] ?: DEFAULT_BUILDING_ENTITY_ID
        val entryId = "rec-${UUID.randomUUID()}"
        captureUiState = CaptureObservationUiState(
            draftEntryId = entryId,
            draftRequestId = OfflineCaptureController.stableRequestId(entryId),
            targetBuildingEntityId = targetEntity,
            targetBuildingDisplayName = picked.label.ifBlank { displayNameForBuilding(targetEntity) },
            note = "",
            observedAtIso = Instant.now().toString(),
            locationPermissionGranted = hasForegroundLocationPermission(),
            statusMessage = "关联地图要素 ${picked.label} (${picked.entryId})",
        )
        activeDestination = AppDestination.CAPTURE
    }

    private fun openEntryInCapture(entry: EntryRecord) {
        if (entry.layerId != OfflineCaptureController.DEFAULT_OBSERVATION_LAYER_ID) {
            val targetEntity = entry.entityId ?: DEFAULT_BUILDING_ENTITY_ID
            val title = entry.values.optString("f_title", displayNameForBuilding(targetEntity))
            val draftId = "rec-${UUID.randomUUID()}"
            captureUiState = CaptureObservationUiState(
                draftEntryId = draftId,
                draftRequestId = OfflineCaptureController.stableRequestId(draftId),
                targetBuildingEntityId = targetEntity,
                targetBuildingDisplayName = title.ifBlank { displayNameForBuilding(targetEntity) },
                note = "",
                observedAtIso = Instant.now().toString(),
                locationPermissionGranted = hasForegroundLocationPermission(),
                statusMessage = "准备为记录 $title 添加现场观察。",
            )
        } else {
            val note = entry.values.optString("f_note", "")
            val buildingId = entry.values.optString("rel_building", DEFAULT_BUILDING_ENTITY_ID)
            val attachmentMeta = OfflineCaptureController.extractAttachmentMetadata(entry)
            captureUiState = CaptureObservationUiState(
                draftEntryId = entry.entryId,
                draftRequestId = OfflineCaptureController.stableRequestId(entry.entryId),
                targetBuildingEntityId = buildingId.ifBlank { DEFAULT_BUILDING_ENTITY_ID },
                targetBuildingDisplayName = displayNameForBuilding(buildingId),
                note = note,
                observedAtIso = entry.values.optString(
                    "f_observed_at",
                    OfflineCaptureController.DEFAULT_OBSERVED_AT,
                ),
                locationPermissionGranted = hasForegroundLocationPermission(),
                attachedPhoto = attachmentMeta?.let {
                    PhotoHandleRef(
                        attachmentId = it.attachmentId,
                        handleUri = it.handleRef,
                        mimeType = it.mimeType,
                        byteSize = it.byteSize,
                        sha256 = it.sha256,
                        displayName = it.displayName,
                    )
                },
                attachmentState = attachmentMeta?.attachmentState,
                statusMessage = "Loaded entry ${entry.entryId} (rev ${entry.revision}).",
            )
        }
        activeDestination = AppDestination.CAPTURE
    }

    private fun refreshLayerList() {
        val activeController = controller ?: return
        runCatching {
            val archView = runCatching {
                activeController.queryLayer(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID)
            }.getOrNull()
            val obsView = runCatching { activeController.queryObservations() }.getOrNull()

            entryEntityLookup.clear()
            val combinedItems = mutableListOf<LayerEntryItemUi>()

            var totalCount = 0
            var placedCount = 0
            var unplacedCount = 0

            archView?.let { view ->
                totalCount += view.totalCount
                placedCount += view.placedCount
                unplacedCount += view.unplacedCount
                view.entries.forEach { entry ->
                    entry.entityId?.let { entryEntityLookup[entry.entryId] = it }
                    val resolved = runCatching { activeController.resolvePosition(entry.entryId) }.getOrNull()
                    val title = entry.values.optString("f_title", entry.entryId).trim()
                    val coordHint = resolved?.points?.firstOrNull()?.let { pt ->
                        String.format(Locale.US, "%.4f, %.4f", pt.lat, pt.lon)
                    } ?: "未落点"
                    combinedItems.add(
                        LayerEntryItemUi(
                            entry = entry,
                            title = title.ifBlank { entry.entryId },
                            subtitle = "$DEFAULT_ARCH_LAYER_DISPLAY_NAME • $coordHint",
                            positionStatus = resolved?.status ?: "unplaced",
                            attachmentState = null,
                        ),
                    )
                }
            }

            customLayers.forEach { meta ->
                val customView = runCatching { activeController.queryLayer(meta.layerId) }.getOrNull()
                if (customView != null) {
                    totalCount += customView.totalCount
                    placedCount += customView.placedCount
                    unplacedCount += customView.unplacedCount
                    customView.entries.forEach { entry ->
                        entry.entityId?.let { entryEntityLookup[entry.entryId] = it }
                        val resolved = runCatching { activeController.resolvePosition(entry.entryId) }.getOrNull()
                        val title = entry.values.optString("f_title", entry.entryId).trim()
                        val coordHint = resolved?.points?.firstOrNull()?.let { pt ->
                            String.format(Locale.US, "%.4f, %.4f", pt.lat, pt.lon)
                        } ?: "未落点"
                        combinedItems.add(
                            LayerEntryItemUi(
                                entry = entry,
                                title = title.ifBlank { entry.entryId },
                                subtitle = "${meta.displayName} • $coordHint",
                                positionStatus = resolved?.status ?: "unplaced",
                                attachmentState = null,
                            ),
                        )
                    }
                }
            }

            obsView?.let { view ->
                totalCount += view.totalCount
                placedCount += view.placedCount
                unplacedCount += view.unplacedCount
                view.entries.forEach { entry ->
                    val resolved = runCatching { activeController.resolvePosition(entry.entryId) }.getOrNull()
                    val note = entry.values.optString("f_note", "").trim()
                    val observedAt = entry.values.optString("f_observed_at", "")
                    val buildingId = entry.values.optString("rel_building", "")
                    val attachment = OfflineCaptureController.extractAttachmentMetadata(entry)
                    combinedItems.add(
                        LayerEntryItemUi(
                            entry = entry,
                            title = note.ifBlank { displayNameForBuilding(buildingId) },
                            subtitle = buildString {
                                append("现场观察")
                                if (buildingId.isNotBlank()) {
                                    append(" • ")
                                    append(displayNameForBuilding(buildingId))
                                }
                                if (observedAt.isNotBlank()) {
                                    append(" • ")
                                    append(observedAt)
                                }
                            },
                            positionStatus = resolved?.status ?: "unplaced",
                            attachmentState = attachment?.attachmentState
                                ?: entry.values.optString("f_attachment_state", "").takeIf { it.isNotBlank() },
                        ),
                    )
                }
            }

            val layerSummary = buildString {
                append(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID)
                append(" + ")
                append(OfflineCaptureController.DEFAULT_OBSERVATION_LAYER_ID)
                if (customLayers.isNotEmpty()) {
                    append(" + ${customLayers.size} custom")
                }
            }

            layerUiState = layerUiState.copy(
                layerId = layerSummary,
                layerDisplayName = "图层列表",
                totalCount = totalCount,
                placedCount = placedCount,
                unplacedCount = unplacedCount,
                items = combinedItems,
            )
        }.onFailure { err ->
            Log.e(TAG, "Failed to query layers", err)
        }
    }

    private fun saveCurrentObservationOffline() {
        val activeController = controller
        if (activeController == null) {
            captureUiState = captureUiState.copy(
                statusMessage = "Cannot persist: native starmap_bridge library is not loaded.",
            )
            return
        }

        val current = captureUiState
        captureUiState = current.copy(isSaving = true, statusMessage = null)

        runCatching {
            val result = activeController.captureOfflineObservation(
                entryId = current.draftEntryId,
                targetBuildingEntityId = current.targetBuildingEntityId,
                note = current.note,
                photoHandleRef = current.attachedPhoto,
                locationPermissionGranted = current.locationPermissionGranted,
                coordinates = current.currentCoordinates,
                observedAt = current.observedAtIso,
                requestId = current.draftRequestId,
            )

            current.attachedPhoto?.let { photo ->
                OfflineCaptureWorker.enqueueUnique(
                    context = applicationContext,
                    entryId = current.draftEntryId,
                    attachmentId = photo.attachmentId,
                    handleUri = photo.handleUri,
                    mimeType = photo.mimeType,
                )
            }

            result
        }.onSuccess { result ->
            captureUiState = captureUiState.copy(
                isSaving = false,
                lastCaptureResult = result,
                attachmentState = result.attachmentState ?: captureUiState.attachmentState,
                statusMessage = "Saved offline to Format v5 SQLite (rev ${result.receipt.entryRevision}, " +
                    "status=${result.resolvedPosition.status}).",
            )
            refreshLayerList()
            refreshMapScene(currentViewport)
        }.onFailure { err ->
            Log.e(TAG, "Failed to save offline observation", err)
            captureUiState = captureUiState.copy(
                isSaving = false,
                statusMessage = "Save failed: ${err.message ?: err.javaClass.simpleName}",
            )
        }
    }

    private fun exportPortableBackup() {
        val activeController = controller
        if (activeController == null) {
            captureUiState = captureUiState.copy(
                statusMessage = "Cannot export backup: native starmap_bridge library is not loaded.",
            )
            return
        }

        val exportDir = File(filesDir, "exports").apply { mkdirs() }
        val backupFile = File(exportDir, "starmap_community_exchange.db")
        if (backupFile.exists()) {
            backupFile.delete()
        }

        runCatching {
            activeController.exportOfflineExchangeBackup(backupFile.absolutePath)
        }.onSuccess { exported ->
            Log.i(TAG, "Exported portable backup to ${exported.targetPath}")
            captureUiState = captureUiState.copy(
                statusMessage = "Exported portable backup: ${exported.targetPath}",
            )
        }.onFailure { err ->
            Log.e(TAG, "Portable backup export failed", err)
            captureUiState = captureUiState.copy(
                statusMessage = "Backup export failed: ${err.message ?: err.javaClass.simpleName}",
            )
        }
    }

    private fun defaultEmptyLayerState(): LayerListUiState = LayerListUiState(
        layerId = OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID,
        layerDisplayName = "图层列表",
        totalCount = 0,
        placedCount = 0,
        unplacedCount = 0,
        activeFilter = PlacementFilter.ALL,
        items = emptyList(),
    )

    private fun newDraftCaptureState(locationGranted: Boolean): CaptureObservationUiState {
        val entryId = "rec-${UUID.randomUUID()}"
        return CaptureObservationUiState(
            draftEntryId = entryId,
            draftRequestId = OfflineCaptureController.stableRequestId(entryId),
            targetBuildingEntityId = DEFAULT_BUILDING_ENTITY_ID,
            targetBuildingDisplayName = DEFAULT_BUILDING_DISPLAY_NAME,
            note = "",
            observedAtIso = Instant.now().toString(),
            locationPermissionGranted = locationGranted,
        )
    }

    private fun displayNameForBuilding(entityId: String): String = when (entityId) {
        RIVERBEND_ENTITY_ID -> RIVERBEND_DISPLAY_NAME
        TIMBER_ENTITY_ID -> TIMBER_DISPLAY_NAME
        NORTH_WHARF_ENTITY_ID -> NORTH_WHARF_DISPLAY_NAME
        else -> entityId.ifBlank { DEFAULT_BUILDING_DISPLAY_NAME }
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
        private const val RIVERBEND_DISPLAY_NAME = "Riverbend Library"

        private const val TIMBER_ENTITY_ID = "ent-01930000-0000-7000-8000-000000000102"
        private const val TIMBER_DISPLAY_NAME = "Timber Pavilion"

        private const val NORTH_WHARF_ENTITY_ID = "ent-01930000-0000-7000-8000-000000000103"
        private const val NORTH_WHARF_DISPLAY_NAME = "North Wharf Warehouse"

        private const val DEFAULT_BUILDING_ENTITY_ID = RIVERBEND_ENTITY_ID
        private const val DEFAULT_BUILDING_DISPLAY_NAME = RIVERBEND_DISPLAY_NAME

        fun formatRuntimeAuditChip(audit: SqliteRuntimeAudit?): String {
            if (audit == null) {
                return "SQLite unavailable | Community Offline"
            }
            val syncLabel = when {
                audit.synchronousLevel >= 3L -> "EXTRA"
                audit.synchronousLevel == 2L -> "FULL"
                audit.synchronousLevel == 1L -> "NORMAL"
                else -> "OFF"
            }
            return "SQLite ${audit.version} | ${audit.journalMode.uppercase()}+$syncLabel | Community Offline"
        }
    }
}

@Composable
private fun StarMapAtlasShell(
    activeLayerDisplayName: String,
    sqliteVersionLabel: String,
    runtimeAuditVerified: Boolean,
    activeDestination: AppDestination,
    showCreateLayerDialog: Boolean,
    mapUiState: MapCanvasUiState,
    layerUiState: LayerListUiState,
    captureUiState: CaptureObservationUiState,
    onDestinationSelected: (AppDestination) -> Unit,
    onCycleActiveLayer: () -> Unit,
    onOpenCreateLayerDialog: () -> Unit,
    onDismissCreateLayerDialog: () -> Unit,
    onConfirmCreateFreeLayer: (displayName: String, templateKey: String) -> Unit,
    onMapHostReady: (MapViewportState) -> Unit,
    onMapViewportChanged: (MapViewportState) -> Unit,
    onMapProjectionChanged: (String, MapViewportState) -> Unit,
    onMapPickAt: (lat: Double, lon: Double, toleranceDeg: Double) -> Unit,
    onMapPlaceCoordinate: (lat: Double, lon: Double) -> Unit,
    onRecordObservationForPicked: (PickedFeatureUi) -> Unit,
    onClearMapSelection: () -> Unit,
    onFilterSelected: (PlacementFilter) -> Unit,
    onEntryClick: (EntryRecord) -> Unit,
    onNewObservationClick: () -> Unit,
    onNoteChanged: (String) -> Unit,
    onPickPhoto: () -> Unit,
    onClearPhoto: () -> Unit,
    onSaveOffline: () -> Unit,
    onExportPortableBackup: () -> Unit,
) {
    val destinations = AppDestination.entries

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        bottomBar = {
            NavigationBar {
                destinations.forEach { destination ->
                    NavigationBarItem(
                        selected = activeDestination == destination,
                        onClick = { onDestinationSelected(destination) },
                        icon = { DestinationGlyphIcon(destination = destination) },
                        label = {
                            Text(
                                text = destination.title,
                                style = MaterialTheme.typography.labelMedium,
                            )
                        },
                    )
                }
            }
        },
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(bottom = innerPadding.calculateBottomPadding()),
        ) {
            when (activeDestination) {
                AppDestination.MAP -> Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(AtlasSpaceBackdrop),
                ) {
                    FloatingAtlasStatusPillBar(
                        activeLayerDisplayName = activeLayerDisplayName,
                        sqliteVersionLabel = sqliteVersionLabel,
                        runtimeAuditVerified = runtimeAuditVerified,
                        onLayerNameClick = onCycleActiveLayer,
                        onAddLayerClick = onOpenCreateLayerDialog,
                    )
                    MapCanvasScreen(
                        uiState = mapUiState,
                        onHostReady = onMapHostReady,
                        onViewportChanged = onMapViewportChanged,
                        onProjectionChanged = onMapProjectionChanged,
                        onPickAt = onMapPickAt,
                        onPlaceCoordinate = onMapPlaceCoordinate,
                        onRecordObservationForPicked = onRecordObservationForPicked,
                        onClearSelection = onClearMapSelection,
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                    )
                }

                AppDestination.LAYERS -> LayerListScreen(
                    uiState = layerUiState,
                    onFilterSelected = onFilterSelected,
                    onEntryClick = onEntryClick,
                    onNewObservationClick = onNewObservationClick,
                )

                AppDestination.CAPTURE -> CaptureObservationScreen(
                    uiState = captureUiState,
                    onNoteChanged = onNoteChanged,
                    onPickPhoto = onPickPhoto,
                    onClearPhoto = onClearPhoto,
                    onSaveOffline = onSaveOffline,
                    onExportPortableBackup = onExportPortableBackup,
                )
            }
        }
    }

    if (showCreateLayerDialog) {
        CreateFreeLayerDialog(
            onDismiss = onDismissCreateLayerDialog,
            onConfirm = onConfirmCreateFreeLayer,
        )
    }
}

@Composable
private fun FloatingAtlasStatusPillBar(
    activeLayerDisplayName: String,
    sqliteVersionLabel: String,
    runtimeAuditVerified: Boolean,
    onLayerNameClick: () -> Unit,
    onAddLayerClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .statusBarsPadding()
            .padding(horizontal = 12.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = CircleShape,
            color = AtlasGlassPillBg,
            contentColor = AtlasGlassInk,
            border = BorderStroke(1.dp, AtlasGlassBorder),
            tonalElevation = 4.dp,
            shadowElevation = 6.dp,
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 12.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(if (runtimeAuditVerified) AtlasDotHealthy else AtlasDotFallback),
                )
                Text(
                    text = "SQLite $sqliteVersionLabel",
                    style = MaterialTheme.typography.labelSmall,
                    color = AtlasGlassMuted,
                    maxLines = 1,
                )
                Box(
                    modifier = Modifier
                        .width(1.dp)
                        .height(14.dp)
                        .background(AtlasGlassBorder),
                )
                Text(
                    text = activeLayerDisplayName,
                    style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                    color = AtlasGlassInk,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .weight(1f)
                        .clickable(onClick = onLayerNameClick),
                )
                Surface(
                    onClick = onAddLayerClick,
                    shape = CircleShape,
                    color = AtlasAccentChipBg,
                    contentColor = Color.White,
                ) {
                    Text(
                        text = "+ 图层",
                        style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun CreateFreeLayerDialog(
    onDismiss: () -> Unit,
    onConfirm: (displayName: String, templateKey: String) -> Unit,
) {
    var displayName by remember { mutableStateOf("") }
    var selectedTemplate by remember { mutableStateOf(FREE_LAYER_TEMPLATES.first().key) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(text = "新建自由图层") },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = displayName,
                    onValueChange = { displayName = it },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    label = { Text(text = "图层名称") },
                    placeholder = { Text(text = "例如：城市漫步、咖啡地图") },
                )
                Text(
                    text = "选择模板预设",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    FREE_LAYER_TEMPLATES.take(3).forEach { opt ->
                        FilterChip(
                            selected = selectedTemplate == opt.key,
                            onClick = { selectedTemplate = opt.key },
                            label = { Text(text = opt.label) },
                        )
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    FREE_LAYER_TEMPLATES.drop(3).forEach { opt ->
                        FilterChip(
                            selected = selectedTemplate == opt.key,
                            onClick = { selectedTemplate = opt.key },
                            label = { Text(text = opt.label) },
                        )
                    }
                }
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = "将写入本地 Format v5 SQLite，并自动绑定至当前 2D/3D 地图文档。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            Button(
                onClick = { onConfirm(displayName.trim(), selectedTemplate) },
                enabled = displayName.isNotBlank(),
            ) {
                Text(text = "创建图层")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(text = "取消")
            }
        },
    )
}

@Composable
private fun DestinationGlyphIcon(destination: AppDestination) {
    val tint = LocalContentColor.current
    Canvas(modifier = Modifier.size(22.dp)) {
        val stroke = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
        val w = size.width
        val h = size.height
        val cx = w / 2f
        val cy = h / 2f

        when (destination) {
            AppDestination.MAP -> {
                val r = w * 0.42f
                drawCircle(color = tint, radius = r, center = Offset(cx, cy), style = stroke)
                drawLine(color = tint, start = Offset(cx - r, cy), end = Offset(cx + r, cy), strokeWidth = 1.5.dp.toPx())
                drawOval(
                    color = tint,
                    topLeft = Offset(cx - r * 0.48f, cy - r),
                    size = androidx.compose.ui.geometry.Size(r * 0.96f, r * 2f),
                    style = stroke,
                )
            }

            AppDestination.LAYERS -> {
                val topDiamond = Path().apply {
                    moveTo(cx, h * 0.14f)
                    lineTo(w * 0.88f, h * 0.38f)
                    lineTo(cx, h * 0.60f)
                    lineTo(w * 0.12f, h * 0.38f)
                    close()
                }
                val midChev = Path().apply {
                    moveTo(w * 0.14f, h * 0.57f)
                    lineTo(cx, h * 0.77f)
                    lineTo(w * 0.86f, h * 0.57f)
                }
                val botChev = Path().apply {
                    moveTo(w * 0.14f, h * 0.74f)
                    lineTo(cx, h * 0.92f)
                    lineTo(w * 0.86f, h * 0.74f)
                }
                drawPath(path = topDiamond, color = tint, style = stroke)
                drawPath(path = midChev, color = tint, style = stroke)
                drawPath(path = botChev, color = tint, style = stroke)
            }

            AppDestination.CAPTURE -> {
                val r = w * 0.40f
                drawCircle(color = tint, radius = r, center = Offset(cx, cy), style = stroke)
                val arm = r * 0.52f
                drawLine(color = tint, start = Offset(cx - arm, cy), end = Offset(cx + arm, cy), strokeWidth = 1.8.dp.toPx(), cap = StrokeCap.Round)
                drawLine(color = tint, start = Offset(cx, cy - arm), end = Offset(cx, cy + arm), strokeWidth = 1.8.dp.toPx(), cap = StrokeCap.Round)
            }
        }
    }
}
