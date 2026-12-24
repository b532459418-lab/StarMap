using StarMap.Windows.Core;

static void Assert(bool condition, string message)
{
    if (!condition)
    {
        throw new InvalidOperationException($"[W1-TEST-FAIL] {message}");
    }
}

static void TryDeleteSqliteFiles(string dbPath)
{
    foreach (var candidate in new[] { dbPath, $"{dbPath}-wal", $"{dbPath}-shm" })
    {
        try
        {
            if (File.Exists(candidate))
            {
                File.Delete(candidate);
            }
        }
        catch (IOException)
        {
            // Best-effort cleanup of temp SQLite sidecar files.
        }
    }
}

var runId = Guid.NewGuid().ToString("N")[..12];
var dbPath = Path.Combine(Path.GetTempPath(), $"starmap_w1_e2e_{runId}.db");
var backupPath = Path.Combine(Path.GetTempPath(), $"starmap_w1_backup_{runId}.db");

try
{
    // 0. Bridge contract version gate
    var bridgeVersion = StarMapNativeClient.BridgeVersion();
    Assert(bridgeVersion == 1, $"Expected bridge version 1, got {bridgeVersion}");

    // 1. Open real Format v5 SQLite library and verify runtime audit
    using (var vm = WorkspaceViewModel.Open(dbPath))
    {
        var audit = vm.RuntimeAudit;
        Assert(audit is not null, "Disk-backed Format v5 session must return RuntimeAudit");
        Assert(audit!.WalResetFixVerified, $"Expected walResetFixVerified=true (SQLite {audit.Version})");
        Assert(
            string.Equals(audit.JournalMode, "wal", StringComparison.OrdinalIgnoreCase),
            $"Expected journalMode='wal', got '{audit.JournalMode}'");
        Assert(
            audit.SynchronousLevel >= 2,
            $"Expected synchronousLevel>=2 (FULL), got {audit.SynchronousLevel}");
        Assert(audit.ForeignKeys == 1, $"Expected foreignKeys=1, got {audit.ForeignKeys}");
        Console.WriteLine(
            $"[W1] RuntimeAudit OK: SQLite {audit.Version}, wal={audit.JournalMode}, sync={audit.SynchronousLevel}, walResetFix={audit.WalResetFixVerified}");

        // 2. Seed 3 synthetic buildings from contracts/v15/fixtures/architecture.json (2 placed, 1 unplaced)
        vm.SeedArchitectureFixture();
        Assert(vm.TotalCount == 3, $"Expected 3 architecture buildings, got {vm.TotalCount}");
        Assert(vm.PlacedCount == 2, $"Expected 2 placed buildings initially, got {vm.PlacedCount}");
        Assert(vm.UnplacedCount == 1, $"Expected 1 unplaced building initially, got {vm.UnplacedCount}");

        var riverbend = vm.Entries.FirstOrDefault(r => r.EntryId == WorkspaceViewModel.RiverbendEntryId);
        var timber = vm.Entries.FirstOrDefault(r => r.EntryId == WorkspaceViewModel.TimberPavilionEntryId);
        var northbank = vm.Entries.FirstOrDefault(r => r.EntryId == WorkspaceViewModel.NorthbankEntryId);
        Assert(riverbend is not null && riverbend.Title == "河湾图书馆" && riverbend.IsPlaced, "Riverbend Library must be seeded and placed");
        Assert(timber is not null && timber.Title == "木屋展亭" && timber.IsPlaced, "Timber Pavilion must be seeded and placed");
        Assert(northbank is not null && northbank.Title == "北岸旧仓" && !northbank.IsPlaced, "Northbank Warehouse must be seeded and unplaced");

        // 3. Edit building metadata on Riverbend Library
        var editReceipt = vm.EditField(WorkspaceViewModel.RiverbendEntryId, "f_year", 2019);
        Assert(editReceipt.EntryRevision == 2, $"Expected Riverbend revision 2 after edit, got {editReceipt.EntryRevision}");
        var riverbendAfterEdit = vm.Entries.Single(r => r.EntryId == WorkspaceViewModel.RiverbendEntryId);
        Assert(riverbendAfterEdit.BuiltYear == 2019, $"Expected Riverbend f_year=2019, got {riverbendAfterEdit.BuiltYear}");

        // 3b. Wave 3 atomic multi-field UpdateRecordFields (single SaveEntry + single Undo step)
        var atomicReceipt = vm.UpdateRecordFields(
            WorkspaceViewModel.RiverbendEntryId,
            new Dictionary<string, object?>
            {
                ["f_title"] = "河湾图书馆（翻新）",
                ["f_material"] = "stone",
                ["f_year"] = 2024,
                ["f_status"] = "visited",
                ["f_note"] = "单步原子更新测试手记",
                ["f_point"] = new GeoPoint { Lat = 35.6900, Lon = 139.7700, Precision = "exact" },
            });
        Assert(
            atomicReceipt.EntryRevision == 3,
            $"UpdateRecordFields must bump Riverbend revision by 1 (expected 3, got {atomicReceipt.EntryRevision})");
        var riverbendAtomic = vm.Entries.Single(r => r.EntryId == WorkspaceViewModel.RiverbendEntryId);
        Assert(riverbendAtomic.Title == "河湾图书馆（翻新）", "Atomic update must update f_title");
        Assert(riverbendAtomic.Material == "stone", "Atomic update must update f_material");
        Assert(riverbendAtomic.BuiltYear == 2024, "Atomic update must update f_year");
        Assert(riverbendAtomic.Status == "visited", "Atomic update must update f_status");
        Assert(riverbendAtomic.Note == "单步原子更新测试手记", "Atomic update must update f_note");
        Assert(
            riverbendAtomic.Latitude.HasValue && Math.Abs(riverbendAtomic.Latitude.Value - 35.6900) < 0.0001,
            "Atomic update must update f_point latitude");

        var undoAtomic = vm.KeyboardUndo();
        Assert(undoAtomic.Undone, "Single KeyboardUndo() must revert atomic UpdateRecordFields");
        var riverbendReverted = vm.Entries.Single(r => r.EntryId == WorkspaceViewModel.RiverbendEntryId);
        Assert(riverbendReverted.Title == "河湾图书馆", $"Single undo must restore f_title, got '{riverbendReverted.Title}'");
        Assert(riverbendReverted.Material == "concrete", $"Single undo must restore f_material, got '{riverbendReverted.Material}'");
        Assert(riverbendReverted.BuiltYear == 2019, $"Single undo must restore f_year=2019, got {riverbendReverted.BuiltYear}");
        Assert(riverbendReverted.Status == "revisit", $"Single undo must restore f_status='revisit', got '{riverbendReverted.Status}'");
        Assert(string.IsNullOrEmpty(riverbendReverted.Note), $"Single undo must restore f_note='', got '{riverbendReverted.Note}'");
        Assert(
            riverbendReverted.Latitude.HasValue && Math.Abs(riverbendReverted.Latitude.Value - 35.681236) < 0.0001,
            "Single undo must restore f_point latitude");

        // 4. Valid batch patch on Riverbend Library + Timber Pavilion
        var batchTargets = new[]
        {
            WorkspaceViewModel.RiverbendEntryId,
            WorkspaceViewModel.TimberPavilionEntryId,
        };
        var batchReceipt = vm.PreviewAndApplyBatchEdit(batchTargets, "f_status", "reviewed");
        Assert(batchReceipt.UpdatedCount == 2, $"Expected 2 batch-updated entries, got {batchReceipt.UpdatedCount}");
        Assert(
            vm.Entries.Single(r => r.EntryId == WorkspaceViewModel.RiverbendEntryId).Status == "reviewed",
            "Riverbend f_status must be 'reviewed' after valid batch patch");
        Assert(
            vm.Entries.Single(r => r.EntryId == WorkspaceViewModel.TimberPavilionEntryId).Status == "reviewed",
            "Timber Pavilion f_status must be 'reviewed' after valid batch patch");

        // 5. Invalid-type batch patch rejection (f_year = "not-a-year") must fail atomically without mutating rows
        var rejectedAsExpected = false;
        try
        {
            vm.PreviewAndApplyBatchEdit(batchTargets, "f_year", "not-a-year");
        }
        catch (StarMapBridgeException ex)
        {
            rejectedAsExpected = ex.ErrorCode == "INVALID_REQUEST";
            Assert(
                vm.LastErrorCode == "INVALID_REQUEST",
                $"Expected ViewModel LastErrorCode='INVALID_REQUEST', got '{vm.LastErrorCode}'");
        }
        Assert(rejectedAsExpected, "Invalid-type batch patch (f_year='not-a-year') must throw INVALID_REQUEST");

        vm.RefreshView();
        Assert(
            vm.Entries.Single(r => r.EntryId == WorkspaceViewModel.RiverbendEntryId).BuiltYear == 2019,
            "Riverbend f_year must remain 2019 after rejected batch patch");
        Assert(
            vm.Entries.Single(r => r.EntryId == WorkspaceViewModel.TimberPavilionEntryId).BuiltYear == 2021,
            "Timber Pavilion f_year must remain 2021 after rejected batch patch");

        // 6. Place Northbank Warehouse (placed: 2 -> 3)
        var placeReceipt = vm.PlaceEntry(WorkspaceViewModel.NorthbankEntryId, 51.5072, -0.1276, "exact");
        Assert(placeReceipt.PositionStatus == "placed", $"Expected Northbank positionStatus='placed', got '{placeReceipt.PositionStatus}'");
        Assert(vm.PlacedCount == 3 && vm.UnplacedCount == 0, $"Expected placed=3, unplaced=0; got {vm.PlacedCount}/{vm.UnplacedCount}");

        // 7. Keyboard Undo (Ctrl+Z) reverts placement (placed: 3 -> 2)
        var undoReceipt = vm.KeyboardUndo();
        Assert(undoReceipt.Undone, "KeyboardUndo() must report undone=true");
        Assert(vm.PlacedCount == 2 && vm.UnplacedCount == 1, $"Expected placed=2, unplaced=1 after undo; got {vm.PlacedCount}/{vm.UnplacedCount}");
        Assert(
            !vm.Entries.Single(r => r.EntryId == WorkspaceViewModel.NorthbankEntryId).IsPlaced,
            "Northbank Warehouse must be unplaced again after KeyboardUndo()");

        // 8. Switch view to Map and return — SelectedEntryId must be preserved verbatim (S4 / W1)
        vm.SelectEntry(WorkspaceViewModel.TimberPavilionEntryId);
        Assert(vm.SelectedEntryId == WorkspaceViewModel.TimberPavilionEntryId, "Pre-switch selection must be Timber Pavilion");
        var preservedId = vm.SwitchToMapAndReturn();
        Assert(
            preservedId == WorkspaceViewModel.TimberPavilionEntryId &&
            vm.SelectedEntryId == WorkspaceViewModel.TimberPavilionEntryId &&
            vm.SelectedEntry?.EntryId == WorkspaceViewModel.TimberPavilionEntryId,
            $"SwitchToMapAndReturn() must preserve SelectedEntryId={WorkspaceViewModel.TimberPavilionEntryId}, got '{preservedId}'");
        Assert(vm.ActiveSurface == WorkspaceSurface.DataTable, "SwitchToMapAndReturn() must return to DataTable surface");

        // 8b. G1 Embedded Map Scene: 2D Planar vs 3D Globe zero-drift parity
        var scene2d = vm.SetProjection("planar2d");
        Assert(scene2d is not null, "ResolveMapScene (planar2d) must return a scene");
        Assert(scene2d!.Projection == "planar2d", $"Expected planar2d projection, got '{scene2d.Projection}'");
        Assert(scene2d.Features.Count == 2, $"Expected 2 located features in planar2d scene, got {scene2d.Features.Count}");
        Assert(!string.IsNullOrWhiteSpace(scene2d.ParitySha256), "planar2d ParitySha256 must be non-empty");

        var scene3d = vm.SetProjection("globe3d");
        Assert(scene3d is not null, "ResolveMapScene (globe3d) must return a scene");
        Assert(scene3d!.Projection == "globe3d", $"Expected globe3d projection, got '{scene3d.Projection}'");
        Assert(scene3d.Features.Count == 2, $"Expected 2 located features in globe3d scene, got {scene3d.Features.Count}");
        Assert(
            string.Equals(scene2d.ParitySha256, scene3d.ParitySha256, StringComparison.Ordinal),
            $"2D/3D parity drift detected: planar2d={scene2d.ParitySha256}, globe3d={scene3d.ParitySha256}");
        Assert(
            string.Equals(vm.LastParitySha256, scene3d.ParitySha256, StringComparison.Ordinal),
            "WorkspaceViewModel.LastParitySha256 must match resolved scene ParitySha256");
        Assert(!string.IsNullOrWhiteSpace(vm.CurrentSceneJson), "WorkspaceViewModel.CurrentSceneJson must be populated");
        vm.SetProjection("planar2d");
        Console.WriteLine(
            $"[G1] 2D/3D Parity OK: features={scene2d.Features.Count}, paritySha256={scene2d.ParitySha256[..12]}... (0 drift)");

        // 8c. G1 Read-only PickSceneFeature near Riverbend Library & empty ocean
        var revBeforePick = vm.LibraryRevision;
        var pickHit = vm.HandleMapPick(35.6812, 139.7671, 0.05);
        Assert(!pickHit.MutatedStore, "PickSceneFeature must report mutatedStore=false");
        Assert(pickHit.Hits.Count == 1, $"Expected 1 pick hit near Riverbend Library, got {pickHit.Hits.Count}");
        Assert(
            pickHit.Hits[0].EntryId == WorkspaceViewModel.RiverbendEntryId,
            $"Expected pick hit {WorkspaceViewModel.RiverbendEntryId}, got '{pickHit.Hits[0].EntryId}'");
        Assert(
            vm.SelectedEntryId == WorkspaceViewModel.RiverbendEntryId,
            $"HandleMapPick must select matched entry {WorkspaceViewModel.RiverbendEntryId}, got '{vm.SelectedEntryId}'");
        Assert(vm.LibraryRevision == revBeforePick, "HandleMapPick must never mutate LibraryRevision");

        var pickEmpty = vm.HandleMapPick(0.0, 0.0, 0.05);
        Assert(!pickEmpty.MutatedStore, "Empty ocean pick must report mutatedStore=false");
        Assert(pickEmpty.Hits.Count == 0, $"Expected 0 hits in empty ocean, got {pickEmpty.Hits.Count}");
        Assert(vm.LibraryRevision == revBeforePick, "Empty ocean pick must never mutate LibraryRevision");

        // 8d. G1 PlaceSelectedEntryAt moves unplaced ("待定位") Northbank Warehouse onto map and increments feature count
        var featureCountBeforePlace = vm.CurrentScene!.Features.Count;
        vm.SelectEntry(WorkspaceViewModel.NorthbankEntryId);
        Assert(vm.SelectedEntry is not null && !vm.SelectedEntry.IsPlaced, "Northbank Warehouse must be unplaced before PlaceSelectedEntryAt");
        var placeSelectedReceipt = vm.PlaceSelectedEntryAt(31.2304, 121.4737);
        Assert(placeSelectedReceipt.PositionStatus == "placed", $"Expected placed status, got '{placeSelectedReceipt.PositionStatus}'");
        Assert(vm.PlacedCount == 3 && vm.UnplacedCount == 0, $"Expected placed=3, unplaced=0 after PlaceSelectedEntryAt; got {vm.PlacedCount}/{vm.UnplacedCount}");
        Assert(
            vm.CurrentScene is not null && vm.CurrentScene.Features.Count == featureCountBeforePlace + 1,
            $"Expected CurrentScene.Features.Count={featureCountBeforePlace + 1}, got {vm.CurrentScene?.Features.Count}");
        Assert(
            vm.CurrentScene!.Features.Any(f => f.EntryId == WorkspaceViewModel.NorthbankEntryId),
            "CurrentScene.Features must include newly placed Northbank Warehouse");

        // Revert via KeyboardUndo so reopened persistence test keeps Northbank unplaced
        var undoPlaceSelected = vm.KeyboardUndo();
        Assert(undoPlaceSelected.Undone, "Undo after PlaceSelectedEntryAt must succeed");
        Assert(vm.CurrentScene is not null && vm.CurrentScene.Features.Count == featureCountBeforePlace,
            $"Expected CurrentScene.Features.Count to return to {featureCountBeforePlace} after undo, got {vm.CurrentScene?.Features.Count}");

        // 8e. Free Layer Creation ("custom:birding_demo") + Record Creation + Search Filtering + Clean Revert
        Assert(
            vm.GetLayerDisplayName(WorkspaceViewModel.ArchitectureLayerId) == "建筑观察",
            $"Expected architecture layer display name '建筑观察', got '{vm.GetLayerDisplayName(WorkspaceViewModel.ArchitectureLayerId)}'");

        var birdingLayer = vm.CreateFreeLayer("custom:birding_demo", "湿地观鸟", "birding");
        Assert(birdingLayer.LayerId == "custom:birding_demo", $"Expected created layerId 'custom:birding_demo', got '{birdingLayer.LayerId}'");
        Assert(vm.LayerIds.Contains("custom:birding_demo"), "LayerIds must contain newly created 'custom:birding_demo'");
        Assert(
            vm.GetLayerDisplayName("custom:birding_demo") == "湿地观鸟",
            $"Expected birding display name '湿地观鸟', got '{vm.GetLayerDisplayName("custom:birding_demo")}'");
        Assert(vm.ActiveLayerId == "custom:birding_demo", $"ActiveLayerId must switch to 'custom:birding_demo', got '{vm.ActiveLayerId}'");

        var birdRecord = vm.CreateRecord("东方白鹳", "waterbird", 2026, "observed", 31.4900, 121.9600);
        Assert(birdRecord.PositionStatus == "placed", $"Expected bird record positionStatus='placed', got '{birdRecord.PositionStatus}'");
        Assert(vm.SelectedEntryId == birdRecord.EntryId, "CreateRecord must select the newly created entry");
        Assert(vm.TotalCount == 1 && vm.PlacedCount == 1 && vm.UnplacedCount == 0,
            $"Expected birding layer counts 1/1/0, got {vm.TotalCount}/{vm.PlacedCount}/{vm.UnplacedCount}");
        Assert(
            vm.CurrentScene is not null && vm.CurrentScene.Features.Count == featureCountBeforePlace + 1,
            $"Expected CurrentScene.Features.Count={featureCountBeforePlace + 1} with birding pin, got {vm.CurrentScene?.Features.Count}");
        var birdFeature = vm.CurrentScene!.Features.FirstOrDefault(f => f.EntryId == birdRecord.EntryId);
        Assert(birdFeature is not null && birdFeature.Label == "东方白鹳", "CurrentScene.Features must contain '东方白鹳'");
        Assert(birdFeature!.EffectivePresetId == "pin.birding.amber",
            $"Expected birding pin preset 'pin.birding.amber', got '{birdFeature.EffectivePresetId}'");

        Assert(vm.GetFilteredEntries("白鹳").Count == 1, "GetFilteredEntries('白鹳') must match 东方白鹳");
        Assert(vm.GetFilteredEntries("WATERBIRD").Count == 1, "GetFilteredEntries('WATERBIRD') must match case-insensitively");
        Assert(vm.GetFilteredEntries("no-such-match").Count == 0, "GetFilteredEntries('no-such-match') must return 0 items");

        // Cleanly revert created birding record + map document update and switch back to ArchitectureLayerId
        Assert(vm.KeyboardUndo().Undone, "Undo of CreateRecord('东方白鹳') must succeed");
        Assert(vm.KeyboardUndo().Undone, "Undo of MapDocument update for birding layer must succeed");
        Assert(vm.TryLoadExistingLayer(WorkspaceViewModel.ArchitectureLayerId), "Switching back to ArchitectureLayerId must succeed");
        Assert(vm.TotalCount == 3 && vm.PlacedCount == 2 && vm.UnplacedCount == 1,
            $"Expected ArchitectureLayerId counts 3/2/1 after switch-back, got {vm.TotalCount}/{vm.PlacedCount}/{vm.UnplacedCount}");

        // 9. Portable backup export check
        var backupResp = vm.ExportPortableBackup(backupPath);
        Assert(backupResp.Exported && File.Exists(backupPath), "ExportPortableBackup must create a backup file on disk");
        Assert(new FileInfo(backupPath).Length > 0, "Portable backup file must be non-empty");

        // 10. Close session and verify closed-handle rejection
        var closeResp = vm.Close();
        Assert(closeResp.Closed, "Close() must report closed=true");

        var closedRejected = false;
        try
        {
            vm.Client.Undo();
        }
        catch (StarMapBridgeException ex)
        {
            closedRejected = ex.ErrorCode == "LIBRARY_CLOSED";
        }
        Assert(closedRejected, "Invoking bridge after Close() must throw LIBRARY_CLOSED");
    }

    // 11. Reopen exact same temp Format v5 .db file from disk and verify durable persistence
    using (var reopened = WorkspaceViewModel.Open(dbPath))
    {
        var audit2 = reopened.RuntimeAudit;
        Assert(audit2 is not null && audit2.WalResetFixVerified, "Reopened session must pass SQLite RuntimeAudit");
        Assert(reopened.TotalCount == 3, $"Reopened DB must retain 3 buildings, got {reopened.TotalCount}");
        Assert(reopened.PlacedCount == 2, $"Reopened DB must retain 2 placed buildings, got {reopened.PlacedCount}");
        Assert(reopened.UnplacedCount == 1, $"Reopened DB must retain 1 unplaced building, got {reopened.UnplacedCount}");

        var persistedRiverbend = reopened.Entries.Single(r => r.EntryId == WorkspaceViewModel.RiverbendEntryId);
        var persistedTimber = reopened.Entries.Single(r => r.EntryId == WorkspaceViewModel.TimberPavilionEntryId);
        var persistedNorthbank = reopened.Entries.Single(r => r.EntryId == WorkspaceViewModel.NorthbankEntryId);

        Assert(persistedRiverbend.BuiltYear == 2019, $"Persisted Riverbend f_year must be 2019, got {persistedRiverbend.BuiltYear}");
        Assert(persistedRiverbend.Status == "reviewed", $"Persisted Riverbend f_status must be 'reviewed', got '{persistedRiverbend.Status}'");
        Assert(persistedTimber.BuiltYear == 2021, $"Persisted Timber Pavilion f_year must be 2021, got {persistedTimber.BuiltYear}");
        Assert(persistedTimber.Status == "reviewed", $"Persisted Timber Pavilion f_status must be 'reviewed', got '{persistedTimber.Status}'");
        Assert(!persistedNorthbank.IsPlaced, "Persisted Northbank Warehouse must remain unplaced after durable undo");

        // 12. P0-4 Multi-layer reload check: both architecture and custom:birding_demo must be hydrated on reopen
        Assert(
            reopened.LayerIds.Contains(WorkspaceViewModel.ArchitectureLayerId) &&
            reopened.LayerIds.Contains("custom:birding_demo"),
            $"Reopened workspace must hydrate ALL persisted SQLite layers, got: {string.Join(", ", reopened.LayerIds)}");
        Assert(
            reopened.GetLayerDisplayName("custom:birding_demo") == "湿地观鸟",
            $"Expected reopened birding layer display name '湿地观鸟', got '{reopened.GetLayerDisplayName("custom:birding_demo")}'");

        // 13. P0-5 Honor caller-supplied RFC-4122 UUID entryId + P0-4 DeleteEntry & Undo + durable delete
        var explicitUuid = Guid.NewGuid().ToString("D");
        var customEntry = reopened.CreateRecord("测试咖啡馆", "roastery", 2026, "visited", 31.2100, 121.4500, "手冲很棒", explicitUuid);
        Assert(
            string.Equals(customEntry.EntryId, explicitUuid, StringComparison.Ordinal),
            $"CreateRecord must honor caller entryId '{explicitUuid}', got '{customEntry.EntryId}'");
        Assert(reopened.TotalCount == 4, $"Expected 4 entries after CreateRecord, got {reopened.TotalCount}");

        var del1 = reopened.DeleteEntry(explicitUuid);
        Assert(del1.Deleted && del1.EntryId == explicitUuid, "DeleteEntry must report deleted=true for target entryId");
        Assert(reopened.TotalCount == 3, $"Expected 3 entries after DeleteEntry, got {reopened.TotalCount}");

        var undoDelete = reopened.KeyboardUndo();
        Assert(undoDelete.Undone, "KeyboardUndo after DeleteEntry must restore deleted record");
        Assert(reopened.TotalCount == 4 && reopened.Entries.Any(r => r.EntryId == explicitUuid),
            "Deleted record must be restored cleanly after KeyboardUndo()");

        var del2 = reopened.DeleteEntry(explicitUuid);
        Assert(del2.Deleted, "Second DeleteEntry must succeed");
        Assert(reopened.TotalCount == 3, $"Expected 3 entries after final DeleteEntry, got {reopened.TotalCount}");

        reopened.Close();
    }

    // 14. Reopen again to confirm DeleteEntry persisted durably to SQLite
    using (var reopenedAfterDelete = WorkspaceViewModel.Open(dbPath))
    {
        Assert(reopenedAfterDelete.TotalCount == 3,
            $"Reopened DB after DeleteEntry must retain 3 entries, got {reopenedAfterDelete.TotalCount}");
        Assert(reopenedAfterDelete.LayerIds.Count == 2,
            $"Reopened DB must still list all 2 persisted layers, got {reopenedAfterDelete.LayerIds.Count}");
        reopenedAfterDelete.Close();
    }

    // 15. Non-architecture-only DB reopen: opening a DB with only a custom layer loads it without seeding architecture
    var customOnlyDbPath = Path.Combine(Path.GetTempPath(), $"starmap_w1_custom_only_{runId}.db");
    try
    {
        using (var customVm = WorkspaceViewModel.Open(customOnlyDbPath))
        {
            Assert(customVm.LayerIds.Count == 0, $"Empty DB must start with 0 layers, got {customVm.LayerIds.Count}");
            // Regression guard (R1): MainWindow switches surface and projection on a genuinely empty DB before any layer exists.
            customVm.SwitchSurface(WorkspaceSurface.MapCanvas);
            customVm.SetProjection("globe3d");
            Assert(customVm.ActiveMapDocument is null, "Empty DB must not fabricate a MapDocument referencing non-existent layers");
            customVm.CreateFreeLayer("custom:plaza_coffee", "咖啡漫游", "travel");
            customVm.CreateRecord("永康路手冲", "roastery", 2026, "visited", 31.2094, 121.4547);
            customVm.Close();
        }
        using (var customReopened = WorkspaceViewModel.Open(customOnlyDbPath))
        {
            Assert(customReopened.LayerIds.Count == 1, $"Expected 1 persisted custom layer, got {customReopened.LayerIds.Count}");
            Assert(customReopened.ActiveLayerId == "custom:plaza_coffee",
                $"Expected ActiveLayerId='custom:plaza_coffee', got '{customReopened.ActiveLayerId}'");
            Assert(customReopened.TotalCount == 1, $"Expected 1 persisted entry in custom layer, got {customReopened.TotalCount}");
            customReopened.Close();
        }
    }
    finally
    {
        TryDeleteSqliteFiles(customOnlyDbPath);
    }

    Console.WriteLine("StarMap Windows Core W1 E2E acceptance suite PASSED.");
}
finally
{
    TryDeleteSqliteFiles(dbPath);
    TryDeleteSqliteFiles(backupPath);
}
