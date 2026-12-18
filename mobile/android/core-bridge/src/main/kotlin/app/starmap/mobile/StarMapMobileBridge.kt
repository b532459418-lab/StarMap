package app.starmap.mobile

import com.sun.jna.Library
import com.sun.jna.Native
import com.sun.jna.Pointer
import org.json.JSONArray
import org.json.JSONObject

/**
 * Low-level JNA binding for StarMap's Rust `starmap_bridge` C-ABI (`native/bridge/src/lib.rs`).
 *
 * Every JSON-returning C function allocates a UTF-8 buffer owned by Rust that must be freed via
 * [starmap_string_free] after reading.
 */
interface StarMapNativeLib : Library {
    fun starmap_bridge_version(): Int
    fun starmap_string_free(ptr: Pointer?)
    fun starmap_open_library(reqJson: String): Pointer
    fun starmap_invoke(handle: Long, cmdJson: String): Pointer
    fun starmap_close_library(handle: Long): Pointer

    companion object {
        val INSTANCE: StarMapNativeLib by lazy {
            Native.load(
                "starmap_bridge",
                StarMapNativeLib::class.java,
                mapOf(Library.OPTION_STRING_ENCODING to "UTF-8"),
            )
        }
    }
}

/**
 * Typed error raised when `starmap_bridge` returns `{"ok": false, "error": {...}}`.
 */
class StarMapBridgeException(
    val code: String,
    val detail: JSONObject?,
    message: String,
) : RuntimeException(message)

data class GeoPoint(
    val lat: Double,
    val lon: Double,
    val precision: String = "exact",
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("lat", lat)
        put("lon", lon)
        put("precision", precision)
    }

    companion object {
        fun fromJson(json: JSONObject): GeoPoint = GeoPoint(
            lat = json.getDouble("lat"),
            lon = json.getDouble("lon"),
            precision = json.getString("precision"),
        )
    }
}

data class OpenLibraryResult(
    val handle: Long,
    val libraryId: String,
    val bridgeContractVersion: Int,
    val storeFormatVersion: Int,
    val definitionSchemaVersion: Int,
    val styleCatalogVersion: Int,
    val libraryRevision: Long,
    val distribution: String,
)

data class SqliteRuntimeAudit(
    val version: String,
    val sourceId: String,
    val walResetFixVerified: Boolean,
    val journalMode: String,
    val synchronousLevel: Long,
    val foreignKeys: Long,
)

data class SaveEntryReceipt(
    val requestId: String,
    val entryId: String,
    val entryRevision: Long,
    val libraryRevision: Long,
    val idempotentReplay: Boolean,
    val positionStatus: String,
)

data class ResolvedPosition(
    val entryId: String,
    val status: String,
    val points: List<GeoPoint>,
)

data class EntryRecord(
    val entryId: String,
    val layerId: String,
    val entityId: String?,
    val revision: Long,
    val values: JSONObject,
)

data class QueryViewResult(
    val layerId: String,
    val libraryRevision: Long,
    val totalCount: Int,
    val placedCount: Int,
    val unplacedCount: Int,
    val entries: List<EntryRecord>,
)

data class LayerSummary(
    val layerId: String,
    val name: Map<String, String>,
    val definitionRevision: Long,
    val rawJson: JSONObject,
) {
    fun resolveDisplayName(): String =
        name["zh-Hans"]?.takeIf { it.isNotBlank() }
            ?: name["en"]?.takeIf { it.isNotBlank() }
            ?: name.values.firstOrNull { it.isNotBlank() }
            ?: layerId
}

data class DeleteEntryReceipt(
    val entryId: String,
    val deleted: Boolean,
    val libraryRevision: Long,
)

data class UndoReceipt(
    val undone: Boolean,
    val libraryRevision: Long,
)

data class BatchPatchPreview(
    val layerId: String,
    val fieldKey: String,
    val affectedCount: Int,
    val invalidEntryIds: List<String>,
    val previewDigest: String,
)

data class BatchPatchReceipt(
    val updatedCount: Int,
    val libraryRevision: Long,
)

data class PortableBackupResult(
    val exported: Boolean,
    val targetPath: String,
)

data class CloseLibraryResult(
    val closed: Boolean,
    val handle: Long,
)

/**
 * High-level Kotlin wrapper around `starmap_bridge` C-ABI for Android / JVM clients.
 *
 * Every request and response JSON field name matches Rust `BridgeCommand`, `OpenLibraryRequest`,
 * `SaveEntryRequest`, and domain structs verbatim.
 */
class StarMapMobileBridge(
    private val lib: StarMapNativeLib = StarMapNativeLib.INSTANCE,
) {
    fun bridgeVersion(): Int = lib.starmap_bridge_version()

    private fun consume(ptr: Pointer): String = try {
        ptr.getString(0, "UTF-8")
    } finally {
        lib.starmap_string_free(ptr)
    }

    private fun parseEnvelope(rawJson: String): JSONObject {
        val env = JSONObject(rawJson)
        if (!env.optBoolean("ok", false)) {
            val err = env.optJSONObject("error")
            val code = err?.optString("code", "UNKNOWN_ERROR") ?: "UNKNOWN_ERROR"
            val detail = err?.optJSONObject("detail")
            throw StarMapBridgeException(
                code = code,
                detail = detail,
                message = "starmap_bridge error [$code]: ${detail?.toString() ?: rawJson}",
            )
        }
        return env
    }

    fun invokeRaw(handle: Long, cmdJson: String): String = consume(lib.starmap_invoke(handle, cmdJson))

    fun openLibrary(
        libraryId: String,
        dbPath: String? = null,
        hostBridgeVersion: Int = BRIDGE_CONTRACT_VERSION,
        distribution: String = DISTRIBUTION_COMMUNITY,
    ): OpenLibraryResult {
        val req = JSONObject().apply {
            put("libraryId", libraryId)
            put("hostBridgeVersion", hostBridgeVersion)
            put("distribution", distribution)
            if (dbPath != null) {
                put("dbPath", dbPath)
            }
        }
        val data = parseEnvelope(consume(lib.starmap_open_library(req.toString()))).getJSONObject("data")
        return OpenLibraryResult(
            handle = data.getLong("handle"),
            libraryId = data.getString("libraryId"),
            bridgeContractVersion = data.getInt("bridgeContractVersion"),
            storeFormatVersion = data.getInt("storeFormatVersion"),
            definitionSchemaVersion = data.getInt("definitionSchemaVersion"),
            styleCatalogVersion = data.getInt("styleCatalogVersion"),
            libraryRevision = data.getLong("libraryRevision"),
            distribution = data.getString("distribution"),
        )
    }

    fun runtimeAudit(handle: Long): SqliteRuntimeAudit? {
        val cmd = JSONObject().put("op", "runtime_audit")
        val env = parseEnvelope(invokeRaw(handle, cmd.toString()))
        if (env.isNull("data")) {
            return null
        }
        val data = env.getJSONObject("data")
        return SqliteRuntimeAudit(
            version = data.getString("version"),
            sourceId = data.getString("sourceId"),
            walResetFixVerified = data.getBoolean("walResetFixVerified"),
            journalMode = data.getString("journalMode"),
            synchronousLevel = data.getLong("synchronousLevel"),
            foreignKeys = data.getLong("foreignKeys"),
        )
    }

    fun createLayer(handle: Long, layerJson: JSONObject): Long {
        val cmd = JSONObject().apply {
            put("op", "create_layer")
            put("layer", layerJson)
        }
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        return data.getLong("libraryRevision")
    }

    fun listLayers(handle: Long): List<LayerSummary> {
        val cmd = JSONObject().put("op", "list_layers")
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        val rawLayers = data.getJSONArray("layers")
        return buildList(rawLayers.length()) {
            for (i in 0 until rawLayers.length()) {
                val item = rawLayers.getJSONObject(i)
                val nameObj = item.optJSONObject("name")
                val nameMap = buildMap {
                    if (nameObj != null) {
                        val keys = nameObj.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            put(k, nameObj.optString(k, ""))
                        }
                    }
                }
                add(
                    LayerSummary(
                        layerId = item.getString("layerId"),
                        name = nameMap,
                        definitionRevision = item.optLong("definitionRevision", 1L),
                        rawJson = item,
                    ),
                )
            }
        }
    }

    fun deleteEntry(handle: Long, entryId: String): DeleteEntryReceipt {
        val cmd = JSONObject().apply {
            put("op", "delete_entry")
            put("entry_id", entryId)
        }
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        return DeleteEntryReceipt(
            entryId = data.getString("entryId"),
            deleted = data.getBoolean("deleted"),
            libraryRevision = data.getLong("libraryRevision"),
        )
    }

    fun undo(handle: Long): UndoReceipt {
        val cmd = JSONObject().put("op", "undo")
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        return UndoReceipt(
            undone = data.getBoolean("undone"),
            libraryRevision = data.getLong("libraryRevision"),
        )
    }

    fun previewBatchPatch(
        handle: Long,
        layerId: String,
        entryIds: List<String>,
        fieldKey: String,
        newValue: Any?,
    ): BatchPatchPreview {
        val req = JSONObject().apply {
            put("layerId", layerId)
            put("entryIds", JSONArray(entryIds))
            put("fieldKey", fieldKey)
            put("newValue", newValue ?: JSONObject.NULL)
        }
        val cmd = JSONObject().apply {
            put("op", "preview_batch_patch")
            put("req", req)
        }
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        val rawInvalid = data.getJSONArray("invalidEntryIds")
        val invalid = buildList(rawInvalid.length()) {
            for (i in 0 until rawInvalid.length()) {
                add(rawInvalid.getString(i))
            }
        }
        return BatchPatchPreview(
            layerId = data.getString("layerId"),
            fieldKey = data.getString("fieldKey"),
            affectedCount = data.getInt("affectedCount"),
            invalidEntryIds = invalid,
            previewDigest = data.getString("previewDigest"),
        )
    }

    fun applyBatchPatch(
        handle: Long,
        layerId: String,
        entryIds: List<String>,
        fieldKey: String,
        newValue: Any?,
        expectedPreviewDigest: String,
    ): BatchPatchReceipt {
        val req = JSONObject().apply {
            put("layerId", layerId)
            put("entryIds", JSONArray(entryIds))
            put("fieldKey", fieldKey)
            put("newValue", newValue ?: JSONObject.NULL)
        }
        val cmd = JSONObject().apply {
            put("op", "apply_batch_patch")
            put("req", req)
            put("expected_preview_digest", expectedPreviewDigest)
        }
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        return BatchPatchReceipt(
            updatedCount = data.getInt("updatedCount"),
            libraryRevision = data.getLong("libraryRevision"),
        )
    }

    fun upsertEntity(handle: Long, entityJson: JSONObject): Long {
        val cmd = JSONObject().apply {
            put("op", "upsert_entity")
            put("entity", entityJson)
        }
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        return data.getLong("libraryRevision")
    }

    fun saveEntry(
        handle: Long,
        requestId: String,
        layerId: String,
        entryId: String,
        entityId: String? = null,
        expectedRevision: Long? = null,
        patch: JSONObject,
        taskId: String? = null,
    ): SaveEntryReceipt {
        val req = JSONObject().apply {
            put("requestId", requestId)
            put("layerId", layerId)
            put("entryId", entryId)
            put("entityId", entityId ?: JSONObject.NULL)
            put("expectedRevision", expectedRevision ?: JSONObject.NULL)
            put("patch", patch)
            put("taskId", taskId ?: JSONObject.NULL)
        }
        val cmd = JSONObject().apply {
            put("op", "save_entry")
            put("req", req)
        }
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        return SaveEntryReceipt(
            requestId = data.getString("requestId"),
            entryId = data.getString("entryId"),
            entryRevision = data.getLong("entryRevision"),
            libraryRevision = data.getLong("libraryRevision"),
            idempotentReplay = data.getBoolean("idempotentReplay"),
            positionStatus = data.getString("positionStatus"),
        )
    }

    fun queryView(handle: Long, layerId: String): QueryViewResult {
        val cmd = JSONObject().apply {
            put("op", "query_view")
            put("layer_id", layerId)
        }
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        val rawEntries: JSONArray = data.getJSONArray("entries")
        val entries = buildList(rawEntries.length()) {
            for (i in 0 until rawEntries.length()) {
                val item = rawEntries.getJSONObject(i)
                add(
                    EntryRecord(
                        entryId = item.getString("entryId"),
                        layerId = item.getString("layerId"),
                        entityId = if (item.isNull("entityId")) null else item.getString("entityId"),
                        revision = item.getLong("revision"),
                        values = item.getJSONObject("values"),
                    ),
                )
            }
        }
        return QueryViewResult(
            layerId = data.getString("layerId"),
            libraryRevision = data.getLong("libraryRevision"),
            totalCount = data.getInt("totalCount"),
            placedCount = data.getInt("placedCount"),
            unplacedCount = data.getInt("unplacedCount"),
            entries = entries,
        )
    }

    fun resolveEntryPosition(handle: Long, entryId: String): ResolvedPosition {
        val cmd = JSONObject().apply {
            put("op", "resolve_entry_position")
            put("entry_id", entryId)
        }
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        val rawPoints = data.getJSONArray("points")
        val points = buildList(rawPoints.length()) {
            for (i in 0 until rawPoints.length()) {
                add(GeoPoint.fromJson(rawPoints.getJSONObject(i)))
            }
        }
        return ResolvedPosition(
            entryId = data.getString("entryId"),
            status = data.getString("status"),
            points = points,
        )
    }

    fun createMapDocument(handle: Long, mapDoc: JSONObject): JSONObject {
        val cmd = JSONObject().apply {
            put("op", "upsert_map_document")
            put("doc", mapDoc)
        }
        return parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
    }

    fun resolveMapScene(
        handle: Long,
        mapId: String,
        minLat: Double,
        maxLat: Double,
        minLon: Double,
        maxLon: Double,
        zoom: Double,
        projection: String,
        frameGeneration: Long,
        lastAcceptedGeneration: Long = 0L,
        worldReleaseId: String = DEFAULT_WORLD_RELEASE_ID,
        styleCatalogVersion: Int = DEFAULT_STYLE_CATALOG_VERSION,
    ): JSONObject {
        val req = buildResolveSceneRequest(
            mapId = mapId,
            minLat = minLat,
            maxLat = maxLat,
            minLon = minLon,
            maxLon = maxLon,
            zoom = zoom,
            projection = projection,
            frameGeneration = frameGeneration,
            lastAcceptedGeneration = lastAcceptedGeneration,
            worldReleaseId = worldReleaseId,
            styleCatalogVersion = styleCatalogVersion,
        )
        val cmd = JSONObject().apply {
            put("op", "resolve_map_scene")
            put("req", req)
        }
        return parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
    }

    fun pickSceneFeature(
        handle: Long,
        mapId: String,
        minLat: Double,
        maxLat: Double,
        minLon: Double,
        maxLon: Double,
        zoom: Double,
        projection: String,
        lat: Double,
        lon: Double,
        toleranceDeg: Double,
        frameGeneration: Long,
        lastAcceptedGeneration: Long = 0L,
        worldReleaseId: String = DEFAULT_WORLD_RELEASE_ID,
        styleCatalogVersion: Int = DEFAULT_STYLE_CATALOG_VERSION,
    ): JSONObject {
        val req = buildResolveSceneRequest(
            mapId = mapId,
            minLat = minLat,
            maxLat = maxLat,
            minLon = minLon,
            maxLon = maxLon,
            zoom = zoom,
            projection = projection,
            frameGeneration = frameGeneration,
            lastAcceptedGeneration = lastAcceptedGeneration,
            worldReleaseId = worldReleaseId,
            styleCatalogVersion = styleCatalogVersion,
        )
        val cmd = JSONObject().apply {
            put("op", "pick_scene_feature")
            put("req", req)
            put("queryLat", lat)
            put("queryLon", lon)
            put("hitRadiusDeg", toleranceDeg)
        }
        return parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
    }

    private fun buildResolveSceneRequest(
        mapId: String,
        minLat: Double,
        maxLat: Double,
        minLon: Double,
        maxLon: Double,
        zoom: Double,
        projection: String,
        frameGeneration: Long,
        lastAcceptedGeneration: Long,
        worldReleaseId: String,
        styleCatalogVersion: Int,
    ): JSONObject {
        val viewport = JSONObject().apply {
            put("minLat", minLat)
            put("maxLat", maxLat)
            put("minLon", minLon)
            put("maxLon", maxLon)
            put("zoom", zoom)
            put("projection", normalizeProjection(projection))
        }
        return JSONObject().apply {
            put("mapId", mapId)
            put("viewport", viewport)
            put("frameGeneration", frameGeneration)
            put("lastAcceptedGeneration", lastAcceptedGeneration)
            put("worldReleaseId", worldReleaseId)
            put("styleCatalogVersion", styleCatalogVersion)
        }
    }

    fun exportPortableBackup(handle: Long, targetPath: String): PortableBackupResult {
        val cmd = JSONObject().apply {
            put("op", "export_portable_backup")
            put("target_path", targetPath)
        }
        val data = parseEnvelope(invokeRaw(handle, cmd.toString())).getJSONObject("data")
        return PortableBackupResult(
            exported = data.getBoolean("exported"),
            targetPath = data.getString("targetPath"),
        )
    }

    fun closeLibrary(handle: Long): CloseLibraryResult {
        val data = parseEnvelope(consume(lib.starmap_close_library(handle))).getJSONObject("data")
        return CloseLibraryResult(
            closed = data.getBoolean("closed"),
            handle = data.getLong("handle"),
        )
    }

    companion object {
        const val BRIDGE_CONTRACT_VERSION = 1
        const val DISTRIBUTION_COMMUNITY = "community"
        const val PROJECTION_PLANAR_2D = "planar2d"
        const val PROJECTION_GLOBE_3D = "globe3d"
        const val DEFAULT_WORLD_RELEASE_ID = "world-community-l0"
        const val DEFAULT_STYLE_CATALOG_VERSION = 1

        fun normalizeProjection(projection: String): String =
            if (projection.equals(PROJECTION_GLOBE_3D, ignoreCase = true) ||
                projection.equals("globe_3d", ignoreCase = true)
            ) {
                PROJECTION_GLOBE_3D
            } else {
                PROJECTION_PLANAR_2D
            }
    }
}
