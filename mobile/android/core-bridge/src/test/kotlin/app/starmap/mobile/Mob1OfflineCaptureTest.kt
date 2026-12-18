package app.starmap.mobile

import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class Mob1OfflineCaptureTest {

    private fun locateArchitectureFixture(): Path {
        var dir: Path? = Paths.get("").toAbsolutePath().normalize()
        while (dir != null) {
            val candidate = dir.resolve("contracts/v15/fixtures/architecture.json")
            if (Files.isRegularFile(candidate)) {
                return candidate
            }
            dir = dir.parent
        }
        error("Could not locate contracts/v15/fixtures/architecture.json from ${Paths.get("").toAbsolutePath()}")
    }

    private fun seedArchitectureFixture(
        bridge: StarMapMobileBridge,
        handle: Long,
        fixture: JSONObject,
    ) {
        val layers = fixture.getJSONArray("layers")
        for (i in 0 until layers.length()) {
            bridge.createLayer(handle, layers.getJSONObject(i))
        }

        val entities = fixture.getJSONArray("entities")
        for (i in 0 until entities.length()) {
            bridge.upsertEntity(handle, entities.getJSONObject(i))
        }

        val entries = fixture.getJSONArray("entries")
        for (i in 0 until entries.length()) {
            val entry = entries.getJSONObject(i)
            val entryId = entry.getString("entryId")
            bridge.saveEntry(
                handle = handle,
                requestId = "seed-$entryId",
                layerId = entry.getString("layerId"),
                entryId = entryId,
                entityId = if (entry.isNull("entityId")) null else entry.getString("entityId"),
                expectedRevision = null,
                patch = entry.getJSONObject("values"),
                taskId = null,
            )
        }
    }

    private fun deleteDbFiles(dbPath: Path) {
        Files.deleteIfExists(dbPath)
        Files.deleteIfExists(Paths.get("${dbPath}-wal"))
        Files.deleteIfExists(Paths.get("${dbPath}-shm"))
    }

    @Test
    fun s2AndMob1OfflineCaptureSurvivesProcessKillIdempotentRetryAndPortableBackup() {
        val bridge = StarMapMobileBridge()
        assertEquals(1, bridge.bridgeVersion())

        val fixture = JSONObject(Files.readString(locateArchitectureFixture(), StandardCharsets.UTF_8))
        val libraryId = fixture.getString("libraryId")
        val timberPavilionEntityId = "ent-01930000-0000-7000-8000-000000000102"
        val newObservationEntryId = "rec-01930000-0000-7000-8000-000000000304"
        val captureRequestId = "req-mob1-s2-timber-pavilion-obs-1"
        val observedAt = "2026-06-15T14:20:00+02:00"
        val observationNote = "木屋展亭南侧悬挑木构节点，离线无定位权限记录"
        val photoHandle = PhotoHandleRef(
            attachmentId = "att-01930000-0000-7000-8000-000000000401",
            handleUri = "content://media/picker/0/com.android.providers.media.photopicker/media/10042",
            mimeType = "image/jpeg",
            byteSize = 312_480L,
            sha256 = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
            displayName = "timber_pavilion_joinery.jpg",
        )

        val tempDir = Files.createTempDirectory("starmap-mob1-s2-")
        val dbPath = tempDir.resolve("starmap_mobile_v5.db")
        val backupPath = tempDir.resolve("starmap_mobile_exchange_backup.db")

        try {
            // 1. Open disk-backed Format v5 SQLite store and verify §10.2.1 WAL-reset runtime audit.
            val (opened1, controller1) = OfflineCaptureController.open(
                libraryId = libraryId,
                dbPath = dbPath.toString(),
                bridge = bridge,
            )
            var controller1Closed = false
            try {
                assertEquals(5, opened1.storeFormatVersion)

                val audit = controller1.runtimeAudit()
                assertNotNull(audit, "Disk-backed Format v5 store must report SqliteRuntimeAudit")
                assertTrue(audit.walResetFixVerified, "SQLite WAL-reset fix gate must be verified")
                assertEquals("wal", audit.journalMode.lowercase())
                assertTrue(audit.synchronousLevel >= 2L, "Expected synchronous >= FULL (2), got ${audit.synchronousLevel}")
                assertEquals(1L, audit.foreignKeys)

                // 2. Seed 3 buildings + 3 observations from contracts/v15/fixtures/architecture.json.
                seedArchitectureFixture(bridge, controller1.sessionHandle, fixture)

                val initialArch = controller1.queryLayer(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID)
                assertEquals(3, initialArch.totalCount)
                assertEquals(2, initialArch.placedCount)
                assertEquals(1, initialArch.unplacedCount)

                val initialObs = controller1.queryObservations()
                assertEquals(3, initialObs.totalCount)
                assertEquals(
                    0,
                    initialObs.entries.count { it.values.optString("rel_building") == timberPavilionEntityId },
                    "Timber Pavilion starts with 0 observations in architecture.json",
                )

                // 3. Capture 4th observation on Timber Pavilion offline with locationPermissionGranted = false
                //    and a controlled photo handle reference (never raw bytes).
                val captured = controller1.captureOfflineObservation(
                    entryId = newObservationEntryId,
                    targetBuildingEntityId = timberPavilionEntityId,
                    note = observationNote,
                    photoHandleRef = photoHandle,
                    locationPermissionGranted = false,
                    coordinates = GeoPoint(lat = 0.0, lon = 0.0), // Must be ignored when permission is denied
                    observedAt = observedAt,
                    requestId = captureRequestId,
                )

                assertFalse(captured.receipt.idempotentReplay)
                assertEquals(1L, captured.receipt.entryRevision)
                assertEquals("placed", captured.receipt.positionStatus)
                assertTrue(captured.locationDeniedFallback)
                assertEquals(
                    OfflineCaptureController.ATTACHMENT_STATE_LOCAL_REGISTERED,
                    captured.attachmentState,
                )
                assertEquals("placed", captured.resolvedPosition.status)
                assertEquals(1, captured.resolvedPosition.points.size)
                assertEquals(47.376887, captured.resolvedPosition.points[0].lat, 1e-6)
                assertEquals(8.541694, captured.resolvedPosition.points[0].lon, 1e-6)

                // 4. Simulate Android OS process kill by closing the library handle completely.
                controller1.close()
                controller1Closed = true
            } finally {
                if (!controller1Closed) {
                    runCatching { controller1.close() }
                }
            }

            // Verify closed handle is rejected by Rust bridge.
            val closedErr = assertFailsWith<StarMapBridgeException> {
                bridge.queryView(controller1.sessionHandle, OfflineCaptureController.DEFAULT_OBSERVATION_LAYER_ID)
            }
            assertEquals("LIBRARY_CLOSED", closedErr.code)

            // 5. Reopen a brand-new session on the exact same Format v5 SQLite path.
            val (opened2, controller2) = OfflineCaptureController.open(
                libraryId = libraryId,
                dbPath = dbPath.toString(),
                bridge = bridge,
            )
            try {
                assertTrue(opened2.libraryRevision >= opened1.libraryRevision)

                val reopenedObs = controller2.queryObservations()
                assertEquals(4, reopenedObs.totalCount)
                assertEquals(3, reopenedObs.placedCount)
                assertEquals(1, reopenedObs.unplacedCount)

                val timberObsList = reopenedObs.entries.filter {
                    it.values.optString("rel_building") == timberPavilionEntityId
                }
                assertEquals(1, timberObsList.size, "Timber Pavilion must have exactly 1 observation after restart")

                val timberObs = timberObsList.single()
                assertEquals(newObservationEntryId, timberObs.entryId)
                assertEquals(observationNote, timberObs.values.getString("f_note"))
                assertTrue(
                    timberObs.values.isNull("f_capture_point"),
                    "Denied location permission must not store GPS coordinates in f_capture_point",
                )
                assertEquals(
                    OfflineCaptureController.ATTACHMENT_STATE_LOCAL_REGISTERED,
                    timberObs.values.getString("f_attachment_state"),
                )

                val persistedAttachment = OfflineCaptureController.extractAttachmentMetadata(timberObs)
                assertNotNull(persistedAttachment)
                assertEquals(photoHandle.attachmentId, persistedAttachment.attachmentId)
                assertEquals(photoHandle.handleUri, persistedAttachment.handleRef)
                assertEquals(photoHandle.mimeType, persistedAttachment.mimeType)
                assertEquals(
                    OfflineCaptureController.ATTACHMENT_STATE_LOCAL_REGISTERED,
                    persistedAttachment.attachmentState,
                )
                assertEquals(photoHandle.byteSize, persistedAttachment.byteSize)
                assertEquals(photoHandle.sha256, persistedAttachment.sha256)
                assertEquals(photoHandle.displayName, persistedAttachment.displayName)

                // 6. Replay the exact same offline capture request after restart (S2 idempotency).
                val retry = controller2.captureOfflineObservation(
                    entryId = newObservationEntryId,
                    targetBuildingEntityId = timberPavilionEntityId,
                    note = observationNote,
                    photoHandleRef = photoHandle,
                    locationPermissionGranted = false,
                    coordinates = null,
                    observedAt = observedAt,
                    requestId = captureRequestId,
                )
                assertTrue(retry.receipt.idempotentReplay, "Retry with same requestId must be an idempotent replay")
                assertEquals(1L, retry.receipt.entryRevision)
                assertEquals(4, controller2.queryObservations().totalCount, "Idempotent retry must produce zero duplicates")

                // 7. Export portable offline exchange backup (VACUUM INTO) for Windows desktop readback.
                val exported = controller2.exportOfflineExchangeBackup(backupPath.toString())
                assertTrue(exported.exported)
                assertEquals(backupPath.toString(), exported.targetPath)
                assertTrue(Files.isRegularFile(backupPath) && Files.size(backupPath) > 0L)
            } finally {
                controller2.close()
            }

            // 8. Open the exported portable backup as a brand-new session and confirm full readback.
            val (_, backupController) = OfflineCaptureController.open(
                libraryId = libraryId,
                dbPath = backupPath.toString(),
                bridge = bridge,
            )
            try {
                val backupArch = backupController.queryLayer(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID)
                assertEquals(3, backupArch.totalCount)

                val backupObs = backupController.queryObservations()
                assertEquals(4, backupObs.totalCount)
                val backupTimberObs = backupObs.entries.single { it.entryId == newObservationEntryId }
                assertEquals(observationNote, backupTimberObs.values.getString("f_note"))
                val backupAttachment = OfflineCaptureController.extractAttachmentMetadata(backupTimberObs)
                assertNotNull(backupAttachment)
                assertEquals(photoHandle.handleUri, backupAttachment.handleRef)
                assertEquals(
                    OfflineCaptureController.ATTACHMENT_STATE_LOCAL_REGISTERED,
                    backupAttachment.attachmentState,
                )

                val backupPos = backupController.resolvePosition(newObservationEntryId)
                assertEquals("placed", backupPos.status)
                assertEquals(47.376887, backupPos.points.single().lat, 1e-6)
                assertEquals(8.541694, backupPos.points.single().lon, 1e-6)
            } finally {
                backupController.close()
            }
        } finally {
            deleteDbFiles(dbPath)
            deleteDbFiles(backupPath)
            Files.deleteIfExists(tempDir)
        }
    }

    @Test
    fun deniedLocationOnUnplacedBuildingSavesUnplacedAndRejectsInlinePhotoBytes() {
        val bridge = StarMapMobileBridge()
        val fixture = JSONObject(Files.readString(locateArchitectureFixture(), StandardCharsets.UTF_8))
        val libraryId = fixture.getString("libraryId")
        val northbankWarehouseEntityId = "ent-01930000-0000-7000-8000-000000000103"

        val tempDir = Files.createTempDirectory("starmap-mob1-unplaced-")
        val dbPath = tempDir.resolve("starmap_unplaced_v5.db")

        try {
            val (_, controller) = OfflineCaptureController.open(
                libraryId = libraryId,
                dbPath = dbPath.toString(),
                bridge = bridge,
            )
            try {
                seedArchitectureFixture(bridge, controller.sessionHandle, fixture)

                // Reject inline data URI raw bytes before crossing bridge (§4.1).
                assertFailsWith<IllegalArgumentException> {
                    controller.captureOfflineObservation(
                        entryId = "rec-inline-rejected",
                        targetBuildingEntityId = northbankWarehouseEntityId,
                        note = "Should never accept raw base64 photo bytes",
                        photoHandleRef = PhotoHandleRef(
                            attachmentId = "att-bad",
                            handleUri = "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
                        ),
                        locationPermissionGranted = false,
                    )
                }

                // Capture on unplaced building with denied location permission -> saves cleanly as unplaced.
                val res = controller.captureOfflineObservation(
                    entryId = "rec-01930000-0000-7000-8000-000000000305",
                    targetBuildingEntityId = northbankWarehouseEntityId,
                    note = "北岸旧仓外立面砖墙补记（无 GPS、建筑未落点）",
                    photoHandleRef = null,
                    locationPermissionGranted = false,
                    coordinates = null,
                    observedAt = "2026-06-16T08:15:00+02:00",
                    requestId = "req-mob1-unplaced-warehouse",
                )
                assertEquals("unplaced", res.receipt.positionStatus)
                assertEquals("unplaced", res.resolvedPosition.status)
                assertTrue(res.resolvedPosition.points.isEmpty())
                assertTrue(res.locationDeniedFallback)
                assertNull(res.attachmentState)
            } finally {
                controller.close()
            }
        } finally {
            deleteDbFiles(dbPath)
            Files.deleteIfExists(tempDir)
        }
    }

    @Test
    fun g1MapSceneResolutionHasZero2d3dParityDriftAndReadonlyPick() {
        val bridge = StarMapMobileBridge()
        val fixture = JSONObject(Files.readString(locateArchitectureFixture(), StandardCharsets.UTF_8))
        val libraryId = fixture.getString("libraryId")

        val tempDir = Files.createTempDirectory("starmap-mob1-g1-scene-")
        val dbPath = tempDir.resolve("starmap_g1_scene_v5.db")

        try {
            val (_, controller) = OfflineCaptureController.open(
                libraryId = libraryId,
                dbPath = dbPath.toString(),
                bridge = bridge,
            )
            try {
                seedArchitectureFixture(bridge, controller.sessionHandle, fixture)

                val docResp = controller.ensureDefaultMapDocument()
                assertTrue(docResp.getLong("libraryRevision") >= 1L)

                val scene2d = controller.resolveSceneJson(projection = StarMapMobileBridge.PROJECTION_PLANAR_2D)
                val scene3d = controller.resolveSceneJson(projection = StarMapMobileBridge.PROJECTION_GLOBE_3D)

                assertEquals(OfflineCaptureController.DEFAULT_MAP_ID, scene2d.getString("mapId"))
                assertEquals(StarMapMobileBridge.PROJECTION_PLANAR_2D, scene2d.getString("projection"))
                assertEquals(StarMapMobileBridge.PROJECTION_GLOBE_3D, scene3d.getString("projection"))

                val parity2d = scene2d.getString("paritySha256")
                val parity3d = scene3d.getString("paritySha256")
                assertEquals(64, parity2d.length)
                assertEquals(parity2d, parity3d, "2D Planar and 3D Globe scenes must have zero parity drift")

                val features2d = scene2d.getJSONArray("features")
                val features3d = scene3d.getJSONArray("features")
                assertEquals(2, features2d.length(), "Expected 2 placed architecture entries from architecture.json")
                assertEquals(2, features3d.length())

                val entryIds = buildSet {
                    for (i in 0 until features2d.length()) {
                        add(features2d.getJSONObject(i).getString("entryId"))
                    }
                }
                assertTrue(entryIds.contains("rec-01930000-0000-7000-8000-000000000201"))
                assertTrue(entryIds.contains("rec-01930000-0000-7000-8000-000000000202"))
                assertFalse(entryIds.contains("rec-01930000-0000-7000-8000-000000000203"))

                // Read-only spatial pick near Riverbend Library (35.681236, 139.767125)
                val revBeforePick = scene3d.getLong("libraryRevision")
                val hit = controller.pickFeatureAt(
                    lat = 35.6812,
                    lon = 139.7671,
                    toleranceDeg = 0.5,
                    projection = StarMapMobileBridge.PROJECTION_PLANAR_2D,
                )
                assertFalse(hit.getBoolean("mutatedStore"), "pick_scene_feature must never mutate store")
                val hits = hit.getJSONArray("hits")
                assertEquals(1, hits.length())
                assertEquals("rec-01930000-0000-7000-8000-000000000201", hits.getJSONObject(0).getString("entryId"))
                assertEquals("河湾图书馆", hits.getJSONObject(0).getString("label"))

                val emptyPick = controller.pickFeatureAt(
                    lat = 0.0,
                    lon = 0.0,
                    toleranceDeg = 0.5,
                    projection = StarMapMobileBridge.PROJECTION_GLOBE_3D,
                )
                assertFalse(emptyPick.getBoolean("mutatedStore"))
                assertEquals(0, emptyPick.getJSONArray("hits").length())

                val sceneAfterPick = controller.resolveSceneJson(projection = StarMapMobileBridge.PROJECTION_PLANAR_2D)
                assertEquals(revBeforePick, sceneAfterPick.getLong("libraryRevision"))

                // Place a new coordinate on the map and confirm it immediately resolves into the scene
                val pinReceipt = controller.saveObservationCoordinate(
                    layerId = OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID,
                    entryId = "rec-map-picked-001",
                    title = "浦东滨江观测点",
                    lat = 31.2304,
                    lon = 121.4737,
                )
                assertEquals("placed", pinReceipt.positionStatus)

                val sceneAfterPlace = controller.resolveSceneJson(projection = StarMapMobileBridge.PROJECTION_PLANAR_2D)
                val sceneAfterPlace3d = controller.resolveSceneJson(projection = StarMapMobileBridge.PROJECTION_GLOBE_3D)
                assertEquals(3, sceneAfterPlace.getJSONArray("features").length())
                assertEquals(
                    sceneAfterPlace.getString("paritySha256"),
                    sceneAfterPlace3d.getString("paritySha256"),
                )
            } finally {
                controller.close()
            }
        } finally {
            deleteDbFiles(dbPath)
            Files.deleteIfExists(tempDir)
        }
    }

    @Test
    fun createFreeLayerAndSaveLocatedEntryResolvesWithZero2d3dParityDrift() {
        val bridge = StarMapMobileBridge()
        val fixture = JSONObject(Files.readString(locateArchitectureFixture(), StandardCharsets.UTF_8))
        val libraryId = fixture.getString("libraryId")

        val tempDir = Files.createTempDirectory("starmap-mob1-free-layer-")
        val dbPath = tempDir.resolve("starmap_free_layer_v5.db")

        try {
            val (_, controller) = OfflineCaptureController.open(
                libraryId = libraryId,
                dbPath = dbPath.toString(),
                bridge = bridge,
            )
            try {
                seedArchitectureFixture(bridge, controller.sessionHandle, fixture)
                controller.ensureDefaultMapDocument()

                val customLayerId = "custom:city_walks"
                val createdLayerId = controller.createFreeLayer(
                    layerId = customLayerId,
                    displayName = "城市漫步",
                    templateKey = "reading",
                )
                assertEquals(customLayerId, createdLayerId)

                val entryId = "rec-free-layer-bund-001"
                val receipt = controller.saveObservationCoordinate(
                    layerId = createdLayerId,
                    entryId = entryId,
                    title = "外滩源老建筑",
                    lat = 31.2435,
                    lon = 121.4872,
                )
                assertEquals("placed", receipt.positionStatus)

                val layerView = controller.queryLayer(createdLayerId)
                assertEquals(1, layerView.totalCount)
                assertEquals(1, layerView.placedCount)

                val scene2d = controller.resolveSceneJson(projection = StarMapMobileBridge.PROJECTION_PLANAR_2D)
                val scene3d = controller.resolveSceneJson(projection = StarMapMobileBridge.PROJECTION_GLOBE_3D)

                val parity2d = scene2d.getString("paritySha256")
                val parity3d = scene3d.getString("paritySha256")
                assertTrue(parity2d.isNotBlank(), "paritySha256 must not be empty")
                assertEquals(64, parity2d.length)
                assertEquals(parity2d, parity3d, "New free layer must resolve with zero 2D/3D parity drift")

                val features2d = scene2d.getJSONArray("features")
                val features3d = scene3d.getJSONArray("features")
                assertEquals(3, features2d.length(), "Expected 2 seeded architecture features + 1 new free-layer feature")
                assertEquals(features2d.length(), features3d.length())

                val customFeatures = (0 until features2d.length())
                    .map { features2d.getJSONObject(it) }
                    .filter { it.getString("entryId") == entryId }
                assertEquals(1, customFeatures.size)
                assertEquals(customLayerId, customFeatures.single().getString("layerId"))
                assertEquals("外滩源老建筑", customFeatures.single().getString("label"))
            } finally {
                controller.close()
            }
        } finally {
            deleteDbFiles(dbPath)
            Files.deleteIfExists(tempDir)
        }
    }

    @Test
    fun listLayersDeleteEntryUndoAndBatchPatchPersistAcrossReopen() {
        val bridge = StarMapMobileBridge()
        val fixture = JSONObject(Files.readString(locateArchitectureFixture(), StandardCharsets.UTF_8))
        val libraryId = fixture.getString("libraryId")

        val tempDir = Files.createTempDirectory("starmap-mob1-p04-")
        val dbPath = tempDir.resolve("starmap_p04_v5.db")

        try {
            val (_, controller1) = OfflineCaptureController.open(
                libraryId = libraryId,
                dbPath = dbPath.toString(),
                bridge = bridge,
            )
            try {
                seedArchitectureFixture(bridge, controller1.sessionHandle, fixture)
                controller1.createFreeLayer("custom:coffee_walk", "城市咖啡漫游", "travel")

                val layers = controller1.listLayers()
                assertTrue(layers.any { it.layerId == OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID })
                assertTrue(layers.any { it.layerId == "custom:coffee_walk" && it.resolveDisplayName() == "城市咖啡漫游" })

                // Batch patch f_status to "visited"
                val archEntries = controller1.queryLayer(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID).entries
                val batchReceipt = controller1.applyBatchPatch(
                    layerId = OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID,
                    entryIds = archEntries.map { it.entryId },
                    fieldKey = "f_status",
                    newValue = "visited",
                )
                assertEquals(archEntries.size, batchReceipt.updatedCount)

                // Delete an entry, undo restores it, then delete permanently
                val targetId = "rec-01930000-0000-7000-8000-000000000203"
                val del1 = controller1.deleteEntry(targetId)
                assertTrue(del1.deleted)
                assertEquals(2, controller1.queryLayer(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID).totalCount)

                val undoReceipt = controller1.undo()
                assertTrue(undoReceipt.undone)
                assertEquals(3, controller1.queryLayer(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID).totalCount)

                val del2 = controller1.deleteEntry(targetId)
                assertTrue(del2.deleted)
            } finally {
                controller1.close()
            }

            // Reopen and verify layers + batch status + durable deletion survived restart
            val (_, controller2) = OfflineCaptureController.open(
                libraryId = libraryId,
                dbPath = dbPath.toString(),
                bridge = bridge,
            )
            try {
                val reopenedLayers = controller2.listLayers()
                assertTrue(reopenedLayers.any { it.layerId == "custom:coffee_walk" })
                val reopenedArch = controller2.queryLayer(OfflineCaptureController.DEFAULT_ARCHITECTURE_LAYER_ID)
                assertEquals(2, reopenedArch.totalCount)
                assertTrue(reopenedArch.entries.all { it.values.optString("f_status") == "visited" })
            } finally {
                controller2.close()
            }
        } finally {
            deleteDbFiles(dbPath)
            Files.deleteIfExists(tempDir)
        }
    }
}
