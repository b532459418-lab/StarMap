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

        reopened.Close();
    }

    Console.WriteLine("StarMap Windows Core W1 E2E acceptance suite PASSED.");
}
finally
{
    TryDeleteSqliteFiles(dbPath);
    TryDeleteSqliteFiles(backupPath);
}
