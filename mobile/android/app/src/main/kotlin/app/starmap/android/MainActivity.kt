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
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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
    MAP("地图 2D/3D"),
    LAYERS("图层列表"),
    CAPTURE("现场采集"),
}

/**
 * StarMap Community Android entry point (v1.5 Stage 4 Candidate APK + G1 Embedded Map Canvas).
 *
 * Initializes a file-backed Format v5 SQLite library under [getFilesDir] via
 * [StarMapMobileBridge] + [OfflineCaptureController], executes the §10.2.1 [runtimeAudit] gate
 * on startup, registers the default G1 map document, and coordinates the 3-tab shell across
 * [MapCanvasScreen], [LayerListScreen], and [CaptureObservationScreen].
 */
class MainActivity : ComponentActivity() {

    private var bridge: StarMapMobileBridge? = null
    private var controller: OfflineCaptureController? = null
    private var currentViewport: MapViewportState = MapViewportState()
    private var placedPinSequence: Int = 1
    private val entryEntityLookup = mutableMapOf<String, String>()

    private var activeDestination by mutableStateOf(AppDestination.MAP)
    private var runtimeStatusChip by mutableStateOf("SQLite initializing... | Community Offline")
    private var runtimeAuditVerified by mutableStateOf(false)
    private var mapUiState by mutableStateOf(MapCanvasUiState())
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
                StarMapCommunityShell(
                    runtimeStatusChip = runtimeStatusChip,
                    runtimeAuditVerified = runtimeAuditVerified,
                    activeDestination = activeDestination,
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
                    onMapHostReady = { viewport ->
                        currentViewport = viewport
                        refreshMapScene(viewport)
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
            runtimeStatusChip = formatRuntimeAuditChip(audit)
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
            runtimeStatusChip = "SQLite fallback (native bridge unavailable) | Community Offline"
            runtimeAuditVerified = false
            layerUiState = defaultEmptyLayerState()
            mapUiState = MapCanvasUiState(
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
                put("name", JSONObject().put("zh-Hans", "建筑观察").put("en", "Architecture Notes"))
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

        runCatching {
            activeController.saveObservationCoordinate(
                layerId = OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID,
                entryId = entryId,
                title = title,
                lat = lat,
                lon = lon,
            )
        }.onSuccess { receipt ->
            mapUiState = mapUiState.copy(
                pickedFeature = null,
                lastActionBanner = "已写入 Format v5 SQLite: $title (rev ${receipt.entryRevision})",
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
        if (entry.layerId == OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID) {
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
                statusMessage = "准备为建筑 $title 记录现场观察。",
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

            archView?.entries?.forEach { entry ->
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
                        subtitle = "建筑图层 • $coordHint",
                        positionStatus = resolved?.status ?: "unplaced",
                        attachmentState = null,
                    ),
                )
            }

            obsView?.entries?.forEach { entry ->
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

            val totalCount = (archView?.totalCount ?: 0) + (obsView?.totalCount ?: 0)
            val placedCount = (archView?.placedCount ?: 0) + (obsView?.placedCount ?: 0)
            val unplacedCount = (archView?.unplacedCount ?: 0) + (obsView?.unplacedCount ?: 0)

            layerUiState = layerUiState.copy(
                layerId = "${OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID} + ${OfflineCaptureController.DEFAULT_OBSERVATION_LAYER_ID}",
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
private fun StarMapCommunityShell(
    runtimeStatusChip: String,
    runtimeAuditVerified: Boolean,
    activeDestination: AppDestination,
    mapUiState: MapCanvasUiState,
    layerUiState: LayerListUiState,
    captureUiState: CaptureObservationUiState,
    onDestinationSelected: (AppDestination) -> Unit,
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

    Column(modifier = Modifier.fillMaxSize()) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            tonalElevation = 2.dp,
            color = MaterialTheme.colorScheme.surfaceContainer,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AssistChip(
                        onClick = {},
                        label = {
                            Text(
                                text = runtimeStatusChip,
                                style = MaterialTheme.typography.labelSmall,
                            )
                        },
                        colors = AssistChipDefaults.assistChipColors(
                            containerColor = if (runtimeAuditVerified) {
                                MaterialTheme.colorScheme.secondaryContainer
                            } else {
                                MaterialTheme.colorScheme.surfaceVariant
                            },
                        ),
                    )
                }

                TabRow(selectedTabIndex = destinations.indexOf(activeDestination)) {
                    destinations.forEach { destination ->
                        Tab(
                            selected = activeDestination == destination,
                            onClick = { onDestinationSelected(destination) },
                            text = {
                                Text(
                                    text = destination.title,
                                    style = MaterialTheme.typography.labelLarge,
                                )
                            },
                        )
                    }
                }
            }
        }

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            when (activeDestination) {
                AppDestination.MAP -> MapCanvasScreen(
                    uiState = mapUiState,
                    onHostReady = onMapHostReady,
                    onViewportChanged = onMapViewportChanged,
                    onProjectionChanged = onMapProjectionChanged,
                    onPickAt = onMapPickAt,
                    onPlaceCoordinate = onMapPlaceCoordinate,
                    onRecordObservationForPicked = onRecordObservationForPicked,
                    onClearSelection = onClearMapSelection,
                )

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
}
