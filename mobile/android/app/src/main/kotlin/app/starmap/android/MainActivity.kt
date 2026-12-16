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
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Surface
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
import app.starmap.android.ui.PlacementFilter
import app.starmap.android.work.OfflineCaptureWorker
import app.starmap.mobile.OfflineCaptureController
import app.starmap.mobile.PhotoHandleRef
import app.starmap.mobile.SqliteRuntimeAudit
import app.starmap.mobile.StarMapMobileBridge
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.util.UUID

private enum class AppDestination {
    LAYERS,
    CAPTURE,
}

/**
 * StarMap Community Android entry point (v1.5 Stage 4 Candidate APK).
 *
 * Initializes a file-backed Format v5 SQLite library under [getFilesDir] via
 * [StarMapMobileBridge] + [OfflineCaptureController], executes the §10.2.1 [runtimeAudit] gate
 * on startup, displays the live SQLite WAL+FULL status chip, and coordinates navigation between
 * [LayerListScreen] and [CaptureObservationScreen].
 */
class MainActivity : ComponentActivity() {

    private var bridge: StarMapMobileBridge? = null
    private var controller: OfflineCaptureController? = null

    private var activeDestination by mutableStateOf(AppDestination.LAYERS)
    private var runtimeStatusChip by mutableStateOf("SQLite initializing... | Community Offline")
    private var runtimeAuditVerified by mutableStateOf(false)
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
                    layerUiState = layerUiState,
                    captureUiState = captureUiState,
                    onDestinationSelected = { destination ->
                        activeDestination = destination
                        if (destination == AppDestination.LAYERS) {
                            refreshLayerList()
                        }
                    },
                    onFilterSelected = { filter ->
                        layerUiState = layerUiState.copy(activeFilter = filter)
                    },
                    onEntryClick = { entry ->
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
                        activeDestination = AppDestination.CAPTURE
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
            refreshLayerList()
        } catch (t: Throwable) {
            // Gracefully survive missing native libstarmap_bridge.so in preview / host-only contexts.
            Log.w(TAG, "Native starmap_bridge unavailable; starting in offline UI fallback mode", t)
            bridge = null
            controller = null
            runtimeStatusChip = "SQLite fallback (native bridge unavailable) | Community Offline"
            runtimeAuditVerified = false
            layerUiState = defaultEmptyLayerState()
            captureUiState = captureUiState.copy(
                statusMessage = "Native bridge unavailable in this runtime (${t.javaClass.simpleName}).",
            )
        }
    }

    private fun ensureStarterWorkspaceSeeded(
        nativeBridge: StarMapMobileBridge,
        captureController: OfflineCaptureController,
    ) {
        val existing = runCatching { captureController.queryObservations() }.getOrNull()
        if (existing != null) {
            return
        }

        val handle = captureController.sessionHandle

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

        nativeBridge.createLayer(handle, archLayer)
        nativeBridge.createLayer(handle, obsLayer)

        val timberEntity = JSONObject().apply {
            put("entityId", DEFAULT_BUILDING_ENTITY_ID)
            put("displayName", JSONObject().put("zh-Hans", "木屋展亭").put("en", DEFAULT_BUILDING_DISPLAY_NAME))
            put("memberships", JSONArray().put(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID))
        }
        nativeBridge.upsertEntity(handle, timberEntity)

        nativeBridge.saveEntry(
            handle = handle,
            requestId = "seed-android-starter-timber-pavilion",
            layerId = OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID,
            entryId = "rec-android-starter-building-1",
            entityId = DEFAULT_BUILDING_ENTITY_ID,
            expectedRevision = null,
            patch = JSONObject().apply {
                put("f_title", DEFAULT_BUILDING_DISPLAY_NAME)
                put(
                    "f_point",
                    JSONObject().apply {
                        put("lat", 47.376887)
                        put("lon", 8.541694)
                        put("precision", "exact")
                    },
                )
            },
            taskId = null,
        )
    }

    private fun refreshLayerList() {
        val activeController = controller ?: return
        runCatching {
            val view = activeController.queryObservations()
            val items = view.entries.map { entry ->
                val resolved = runCatching { activeController.resolvePosition(entry.entryId) }.getOrNull()
                val note = entry.values.optString("f_note", "").trim()
                val observedAt = entry.values.optString("f_observed_at", "")
                val buildingId = entry.values.optString("rel_building", "")
                val attachment = OfflineCaptureController.extractAttachmentMetadata(entry)
                LayerEntryItemUi(
                    entry = entry,
                    title = note.ifBlank { displayNameForBuilding(buildingId) },
                    subtitle = buildString {
                        if (buildingId.isNotBlank()) append(displayNameForBuilding(buildingId))
                        if (observedAt.isNotBlank()) {
                            if (isNotEmpty()) append(" • ")
                            append(observedAt)
                        }
                    },
                    positionStatus = resolved?.status ?: "unplaced",
                    attachmentState = attachment?.attachmentState
                        ?: entry.values.optString("f_attachment_state", "").takeIf { it.isNotBlank() },
                )
            }
            layerUiState = layerUiState.copy(
                layerId = view.layerId,
                layerDisplayName = "Field Observations",
                totalCount = view.totalCount,
                placedCount = view.placedCount,
                unplacedCount = view.unplacedCount,
                items = items,
            )
        }.onFailure { err ->
            Log.e(TAG, "Failed to query observation layer", err)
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
        layerId = OfflineCaptureController.DEFAULT_OBSERVATION_LAYER_ID,
        layerDisplayName = "Field Observations",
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
        DEFAULT_BUILDING_ENTITY_ID -> DEFAULT_BUILDING_DISPLAY_NAME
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
        private const val DEFAULT_BUILDING_ENTITY_ID = "ent-01930000-0000-7000-8000-000000000102"
        private const val DEFAULT_BUILDING_DISPLAY_NAME = "Timber Pavilion"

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
    layerUiState: LayerListUiState,
    captureUiState: CaptureObservationUiState,
    onDestinationSelected: (AppDestination) -> Unit,
    onFilterSelected: (PlacementFilter) -> Unit,
    onEntryClick: (app.starmap.mobile.EntryRecord) -> Unit,
    onNewObservationClick: () -> Unit,
    onNoteChanged: (String) -> Unit,
    onPickPhoto: () -> Unit,
    onClearPhoto: () -> Unit,
    onSaveOffline: () -> Unit,
    onExportPortableBackup: () -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize()) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            tonalElevation = 2.dp,
            color = MaterialTheme.colorScheme.surfaceContainer,
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(horizontal = 12.dp, vertical = 6.dp),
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
        }

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            when (activeDestination) {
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

        NavigationBar {
            NavigationBarItem(
                selected = activeDestination == AppDestination.LAYERS,
                onClick = { onDestinationSelected(AppDestination.LAYERS) },
                icon = { Text(text = "LIST", style = MaterialTheme.typography.labelSmall) },
                label = { Text(text = "Observations") },
            )
            NavigationBarItem(
                selected = activeDestination == AppDestination.CAPTURE,
                onClick = { onDestinationSelected(AppDestination.CAPTURE) },
                icon = { Text(text = "NEW", style = MaterialTheme.typography.labelSmall) },
                label = { Text(text = "Capture") },
            )
        }
    }
}
