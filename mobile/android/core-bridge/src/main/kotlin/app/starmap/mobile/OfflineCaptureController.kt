package app.starmap.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

/**
 * Controlled local attachment reference registered across the bridge (§4.1).
 *
 * Raw photo bytes must NEVER cross the C-ABI bridge; only the OS/Photo Picker URI handle and
 * lightweight metadata are persisted in Format v5 SQLite.
 */
data class PhotoHandleRef(
    val attachmentId: String,
    val handleUri: String,
    val mimeType: String = "image/jpeg",
    val byteSize: Long? = null,
    val sha256: String? = null,
    val displayName: String? = null,
) {
    fun validateControlledHandle() {
        require(attachmentId.isNotBlank()) { "attachmentId must not be blank" }
        val normalized = handleUri.trim()
        require(normalized.isNotEmpty()) { "handleUri must not be blank" }
        require(!normalized.startsWith("data:", ignoreCase = true)) {
            "Raw inline data URIs are forbidden across starmap_bridge (§4.1); pass a controlled handle reference instead"
        }
        require(!normalized.contains(";base64,", ignoreCase = true)) {
            "Inline base64 payloads are forbidden across starmap_bridge (§4.1)"
        }
        require(mimeType.isNotBlank()) { "mimeType must not be blank" }
    }
}

/**
 * Structured attachment metadata read back from an observation entry.
 */
data class RegisteredAttachmentMetadata(
    val attachmentId: String,
    val handleRef: String,
    val mimeType: String,
    val attachmentState: String,
    val byteSize: Long?,
    val sha256: String?,
    val displayName: String?,
)

/**
 * Outcome of an offline observation capture operation (v1.5 MOB1 / S2).
 */
data class CaptureObservationResult(
    val receipt: SaveEntryReceipt,
    val resolvedPosition: ResolvedPosition,
    val locationDeniedFallback: Boolean,
    val attachmentState: String?,
)

/**
 * Coordinates offline field-observation capture and portable backup exchange for Android clients
 * backed by StarMap's Format v5 SQLite engine via [StarMapMobileBridge].
 *
 * Key v1.5 MOB1 & S2 invariants enforced here:
 * 1. **Controlled attachment handles only (§4.1):** Never transmits raw photo bytes across the bridge;
 *    persists only controlled URI handle metadata with `attachmentState = "local_registered"`.
 * 2. **Graceful location-denied capture:** When `locationPermissionGranted == false`, ignores any
 *    GPS coordinates and saves without `f_capture_point`, allowing Rust to inherit the linked
 *    building's geometry or store the observation cleanly as `unplaced` without blocking.
 * 3. **Idempotent process-kill recovery (S2):** Uses a stable `requestId` and deterministic patch
 *    payload so retries after OS process death replay the original receipt without duplicating rows.
 */
class OfflineCaptureController(
    private val bridge: StarMapMobileBridge,
    val sessionHandle: Long,
) : AutoCloseable {

    private data class TrackedLayerRef(
        val refId: String,
        val layerId: String,
        val presetId: String,
        val visible: Boolean = true,
        val labelFieldOverride: String? = null,
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("refId", refId)
            put("layerId", layerId)
            put("presetId", presetId)
            put("visible", visible)
            if (!labelFieldOverride.isNullOrBlank()) {
                put("labelFieldOverride", labelFieldOverride)
            }
        }
    }

    private var activeMapId: String = DEFAULT_MAP_ID
    private var activeMapThemeId: String = DEFAULT_THEME_ID
    private var activeMapRevision: Long = 0L
    private val trackedLayerRefs = LinkedHashMap<String, TrackedLayerRef>()
    private val frameGeneration = AtomicLong(0L)

    fun runtimeAudit(): SqliteRuntimeAudit? = bridge.runtimeAudit(sessionHandle)

    fun listLayers(): List<LayerSummary> = bridge.listLayers(sessionHandle)

    fun queryLayer(layerId: String): QueryViewResult = bridge.queryView(sessionHandle, layerId)

    fun deleteEntry(entryId: String): DeleteEntryReceipt = bridge.deleteEntry(sessionHandle, entryId)

    fun undo(): UndoReceipt = bridge.undo(sessionHandle)

    fun applyBatchPatch(
        layerId: String,
        entryIds: List<String>,
        fieldKey: String,
        newValue: Any?,
    ): BatchPatchReceipt {
        val preview = bridge.previewBatchPatch(
            handle = sessionHandle,
            layerId = layerId,
            entryIds = entryIds,
            fieldKey = fieldKey,
            newValue = newValue,
        )
        return bridge.applyBatchPatch(
            handle = sessionHandle,
            layerId = layerId,
            entryIds = entryIds,
            fieldKey = fieldKey,
            newValue = newValue,
            expectedPreviewDigest = preview.previewDigest,
        )
    }

    fun queryObservations(layerId: String = DEFAULT_OBSERVATION_LAYER_ID): QueryViewResult =
        bridge.queryView(sessionHandle, layerId)

    fun resolvePosition(entryId: String): ResolvedPosition =
        bridge.resolveEntryPosition(sessionHandle, entryId)

    fun captureOfflineObservation(
        entryId: String,
        targetBuildingEntityId: String,
        note: String,
        photoHandleRef: PhotoHandleRef? = null,
        locationPermissionGranted: Boolean = false,
        coordinates: GeoPoint? = null,
        observedAt: String = DEFAULT_OBSERVED_AT,
        requestId: String = stableRequestId(entryId),
        layerId: String = DEFAULT_OBSERVATION_LAYER_ID,
    ): CaptureObservationResult {
        require(entryId.isNotBlank()) { "entryId must not be blank" }
        require(targetBuildingEntityId.isNotBlank()) { "targetBuildingEntityId must not be blank" }
        require(requestId.isNotBlank()) { "requestId must not be blank" }
        require(observedAt.isNotBlank()) { "observedAt must not be blank" }

        val patch = JSONObject().apply {
            put("f_observed_at", observedAt)
            put("f_note", note)
            put("rel_building", targetBuildingEntityId)
            if (locationPermissionGranted && coordinates != null) {
                put("f_capture_point", coordinates.toJson())
                put("f_location_permission_state", "granted")
            } else {
                // Explicitly leave capture point null when location permission is denied or unavailable.
                // Rust resolves position via `fallbackRelation` ("rel_building") or marks `unplaced`.
                put("f_capture_point", JSONObject.NULL)
                put(
                    "f_location_permission_state",
                    if (locationPermissionGranted) "granted_no_fix" else "denied_fallback",
                )
            }
        }

        var attachmentState: String? = null
        if (photoHandleRef != null) {
            photoHandleRef.validateControlledHandle()
            attachmentState = ATTACHMENT_STATE_LOCAL_REGISTERED
            val attachmentMeta = JSONObject().apply {
                put("attachmentId", photoHandleRef.attachmentId)
                put("handleRef", photoHandleRef.handleUri.trim())
                put("mimeType", photoHandleRef.mimeType)
                put("attachmentState", ATTACHMENT_STATE_LOCAL_REGISTERED)
                if (photoHandleRef.byteSize != null) {
                    put("byteSize", photoHandleRef.byteSize)
                }
                if (photoHandleRef.sha256 != null) {
                    put("sha256", photoHandleRef.sha256)
                }
                if (photoHandleRef.displayName != null) {
                    put("displayName", photoHandleRef.displayName)
                }
            }
            patch.put("f_attachment", attachmentMeta)
            patch.put("f_attachment_state", ATTACHMENT_STATE_LOCAL_REGISTERED)
        }

        val receipt = bridge.saveEntry(
            handle = sessionHandle,
            requestId = requestId,
            layerId = layerId,
            entryId = entryId,
            entityId = null,
            expectedRevision = null,
            patch = patch,
            taskId = null,
        )
        val resolved = bridge.resolveEntryPosition(sessionHandle, entryId)

        return CaptureObservationResult(
            receipt = receipt,
            resolvedPosition = resolved,
            locationDeniedFallback = !locationPermissionGranted,
            attachmentState = attachmentState,
        )
    }

    /**
     * Registers or refreshes the default interactive map document for Rust G1 scene resolution.
     */
    fun ensureDefaultMapDocument(
        mapId: String = DEFAULT_MAP_ID,
        layerId: String = DEFAULT_ARCHITECTURE_LAYER_ID,
        includeObservationLayer: Boolean = false,
        themeId: String = DEFAULT_THEME_ID,
    ): JSONObject {
        require(mapId.isNotBlank()) { "mapId must not be blank" }
        require(layerId.isNotBlank()) { "layerId must not be blank" }

        activeMapId = mapId
        activeMapThemeId = themeId

        val existingCustomRefs = trackedLayerRefs.values.filter {
            it.layerId != layerId && it.layerId != DEFAULT_OBSERVATION_LAYER_ID
        }
        trackedLayerRefs.clear()
        trackedLayerRefs[layerId] = TrackedLayerRef(
            refId = "lref-primary",
            layerId = layerId,
            presetId = "pin.architectural.minimal",
            visible = true,
        )
        if (includeObservationLayer && layerId != DEFAULT_OBSERVATION_LAYER_ID) {
            trackedLayerRefs[DEFAULT_OBSERVATION_LAYER_ID] = TrackedLayerRef(
                refId = "lref-observations",
                layerId = DEFAULT_OBSERVATION_LAYER_ID,
                presetId = "pin.reading.warm",
                visible = true,
                labelFieldOverride = "f_note",
            )
        }
        existingCustomRefs.forEach { ref ->
            trackedLayerRefs[ref.layerId] = ref
        }

        return upsertActiveMapDocument()
    }

    /**
     * Creates a new custom free layer backed by Format v5 SQLite with `direct_or_binding`
     * spatial mapping (`f_point`, `allowUnplaced = true`) and standard fields
     * (`f_title`, `f_material`, `f_year`, `f_status`, `f_point`), attaches its [MapLayerRef]
     * to the active [MapDocument], and returns the created `layerId`.
     */
    fun createFreeLayer(
        layerId: String,
        displayName: String,
        templateKey: String = "architecture",
    ): String {
        val normalizedLayerId = layerId.trim()
        val normalizedName = displayName.trim()
        require(normalizedLayerId.isNotBlank()) { "layerId must not be blank" }
        require(normalizedName.isNotBlank()) { "displayName must not be blank" }

        val layerJson = JSONObject().apply {
            put("layerId", normalizedLayerId)
            put("name", JSONObject().put("zh-Hans", normalizedName).put("en", normalizedName))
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
                    .put(standardFieldDef("f_title", "名称", "Title", "text", required = true))
                    .put(standardFieldDef("f_material", "立面材料", "Facade Material", "single_select", required = false))
                    .put(standardFieldDef("f_year", "建成年份", "Built Year", "number", required = false))
                    .put(standardFieldDef("f_status", "状态", "Status", "single_select", required = false))
                    .put(standardFieldDef("f_point", "主位置", "Location", "point", required = false))
                    .put(standardFieldDef("f_note", "打卡手记", "Note", "text", required = false)),
            )
        }

        bridge.createLayer(sessionHandle, layerJson)

        val presetId = presetForTemplate(templateKey)
        val refId = buildUniqueRefId(normalizedLayerId)
        trackedLayerRefs[normalizedLayerId] = TrackedLayerRef(
            refId = refId,
            layerId = normalizedLayerId,
            presetId = presetId,
            visible = true,
        )
        upsertActiveMapDocument()
        return normalizedLayerId
    }

    private fun upsertActiveMapDocument(): JSONObject {
        activeMapRevision += 1L
        val layerRefsJson = JSONArray().apply {
            trackedLayerRefs.values.forEach { put(it.toJson()) }
        }
        val mapDoc = JSONObject().apply {
            put("mapId", activeMapId)
            put("title", "StarMap Community Map")
            put("revision", activeMapRevision)
            put("themeId", activeMapThemeId)
            put("layerRefs", layerRefsJson)
            put("blocks", JSONArray())
        }
        return bridge.createMapDocument(sessionHandle, mapDoc)
    }

    private fun buildUniqueRefId(layerId: String): String {
        val sanitized = layerId
            .lowercase()
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
            .ifBlank { "custom" }
        val base = "lref-$sanitized"
        val existingRefIds = trackedLayerRefs.values
            .filter { it.layerId != layerId }
            .map { it.refId }
            .toSet()
        if (base !in existingRefIds) {
            return base
        }
        var suffix = 2
        while ("$base-$suffix" in existingRefIds) {
            suffix++
        }
        return "$base-$suffix"
    }

    private fun presetForTemplate(templateKey: String): String = when (templateKey.trim().lowercase()) {
        "architecture" -> "pin.architectural.minimal"
        "reading", "reading_space", "travel" -> "pin.reading.warm"
        "cinema", "film" -> "pin.cinema.slate"
        "birding", "nature", "wildlife" -> "pin.birding.amber"
        else -> "pin.default.neutral"
    }

    private fun standardFieldDef(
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

    /**
     * Resolves the current map scene from Rust G1 for either `planar2d` or `globe3d`.
     */
    fun resolveSceneJson(
        projection: String = StarMapMobileBridge.PROJECTION_PLANAR_2D,
        minLat: Double = -85.0,
        maxLat: Double = 85.0,
        minLon: Double = -180.0,
        maxLon: Double = 180.0,
        zoom: Double = 2.2,
        mapId: String = activeMapId,
    ): JSONObject {
        val nextGeneration = frameGeneration.incrementAndGet()
        return bridge.resolveMapScene(
            handle = sessionHandle,
            mapId = mapId,
            minLat = minLat,
            maxLat = maxLat,
            minLon = minLon,
            maxLon = maxLon,
            zoom = zoom,
            projection = projection,
            frameGeneration = nextGeneration,
            lastAcceptedGeneration = nextGeneration - 1L,
        )
    }

    /**
     * Runs a read-only Rust G1 spatial pick against the current resolved map scene.
     */
    fun pickFeatureAt(
        lat: Double,
        lon: Double,
        toleranceDeg: Double = 0.5,
        projection: String = StarMapMobileBridge.PROJECTION_PLANAR_2D,
        minLat: Double = -85.0,
        maxLat: Double = 85.0,
        minLon: Double = -180.0,
        maxLon: Double = 180.0,
        zoom: Double = 2.2,
        mapId: String = activeMapId,
    ): JSONObject {
        val nextGeneration = frameGeneration.incrementAndGet()
        return bridge.pickSceneFeature(
            handle = sessionHandle,
            mapId = mapId,
            minLat = minLat,
            maxLat = maxLat,
            minLon = minLon,
            maxLon = maxLon,
            zoom = zoom,
            projection = projection,
            lat = lat,
            lon = lon,
            toleranceDeg = toleranceDeg,
            frameGeneration = nextGeneration,
            lastAcceptedGeneration = nextGeneration - 1L,
        )
    }

    /**
     * Places or updates a map-picked point entry directly in Rust Format v5 SQLite.
     */
    fun saveObservationCoordinate(
        layerId: String = DEFAULT_ARCHITECTURE_LAYER_ID,
        entryId: String,
        title: String,
        lat: Double,
        lon: Double,
        requestId: String = "map-pin-$entryId-${UUID.randomUUID()}",
        entityId: String? = null,
        observedAt: String = DEFAULT_OBSERVED_AT,
        targetBuildingEntityId: String? = null,
    ): SaveEntryReceipt {
        require(layerId.isNotBlank()) { "layerId must not be blank" }
        require(entryId.isNotBlank()) { "entryId must not be blank" }
        require(lat in -90.0..90.0) { "lat out of range: $lat" }
        require(lon in -180.0..180.0) { "lon out of range: $lon" }

        val pointJson = GeoPoint(lat = lat, lon = lon, precision = "exact").toJson()
        val patch = JSONObject().apply {
            if (layerId == DEFAULT_OBSERVATION_LAYER_ID) {
                put("f_observed_at", observedAt)
                put("f_note", title)
                put("f_title", title)
                put("f_capture_point", pointJson)
                put("f_location_permission_state", "map_picked")
                if (!targetBuildingEntityId.isNullOrBlank()) {
                    put("rel_building", targetBuildingEntityId)
                }
            } else {
                put("f_title", title)
                put("f_point", pointJson)
            }
        }
        return bridge.saveEntry(
            handle = sessionHandle,
            requestId = requestId,
            layerId = layerId,
            entryId = entryId,
            entityId = entityId,
            expectedRevision = null,
            patch = patch,
            taskId = null,
        )
    }

    /**
     * Exports a sanitized Format v5 portable backup SQLite database via Rust `export_portable_backup`
     * so desktop clients (e.g. Windows StarMap Desktop) can read back offline captures directly.
     */
    fun exportOfflineExchangeBackup(targetBackupPath: String): PortableBackupResult {
        require(targetBackupPath.isNotBlank()) { "targetBackupPath must not be blank" }
        return bridge.exportPortableBackup(sessionHandle, targetBackupPath)
    }

    override fun close() {
        bridge.closeLibrary(sessionHandle)
    }

    companion object {
        const val DEFAULT_OBSERVATION_LAYER_ID = "custom:observation"
        const val DEFAULT_ARCHITECTURE_LAYER_ID = "custom:architecture"
        const val DEFAULT_MAP_ID = "map:community_default"
        const val DEFAULT_THEME_ID = "editorial_dark"
        const val ATTACHMENT_STATE_LOCAL_REGISTERED = "local_registered"
        const val DEFAULT_OBSERVED_AT = "2026-06-15T12:00:00Z"

        fun stableRequestId(entryId: String): String = "mob1-capture-$entryId"

        fun open(
            libraryId: String,
            dbPath: String,
            bridge: StarMapMobileBridge = StarMapMobileBridge(),
        ): Pair<OpenLibraryResult, OfflineCaptureController> {
            val opened = bridge.openLibrary(libraryId = libraryId, dbPath = dbPath)
            return opened to OfflineCaptureController(bridge = bridge, sessionHandle = opened.handle)
        }

        fun extractAttachmentMetadata(entry: EntryRecord): RegisteredAttachmentMetadata? {
            if (entry.values.isNull("f_attachment")) {
                return null
            }
            val att = entry.values.optJSONObject("f_attachment") ?: return null
            return RegisteredAttachmentMetadata(
                attachmentId = att.getString("attachmentId"),
                handleRef = att.getString("handleRef"),
                mimeType = att.getString("mimeType"),
                attachmentState = att.getString("attachmentState"),
                byteSize = if (att.has("byteSize") && !att.isNull("byteSize")) att.getLong("byteSize") else null,
                sha256 = if (att.has("sha256") && !att.isNull("sha256")) att.getString("sha256") else null,
                displayName = if (att.has("displayName") && !att.isNull("displayName")) att.getString("displayName") else null,
            )
        }
    }
}
