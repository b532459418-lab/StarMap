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

    private var activeMapId: String = DEFAULT_MAP_ID
    private val frameGeneration = AtomicLong(0L)

    fun runtimeAudit(): SqliteRuntimeAudit? = bridge.runtimeAudit(sessionHandle)

    fun queryLayer(layerId: String): QueryViewResult = bridge.queryView(sessionHandle, layerId)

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

        val layerRefs = JSONArray().apply {
            put(
                JSONObject().apply {
                    put("refId", "lref-primary")
                    put("layerId", layerId)
                    put("presetId", "pin.architectural.minimal")
                    put("visible", true)
                },
            )
            if (includeObservationLayer && layerId != DEFAULT_OBSERVATION_LAYER_ID) {
                put(
                    JSONObject().apply {
                        put("refId", "lref-observations")
                        put("layerId", DEFAULT_OBSERVATION_LAYER_ID)
                        put("presetId", "pin.reading.warm")
                        put("visible", true)
                        put("labelFieldOverride", "f_note")
                    },
                )
            }
        }

        val mapDoc = JSONObject().apply {
            put("mapId", mapId)
            put("title", "StarMap Community Map")
            put("revision", 1)
            put("themeId", themeId)
            put("layerRefs", layerRefs)
            put("blocks", JSONArray())
        }
        activeMapId = mapId
        return bridge.createMapDocument(sessionHandle, mapDoc)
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
