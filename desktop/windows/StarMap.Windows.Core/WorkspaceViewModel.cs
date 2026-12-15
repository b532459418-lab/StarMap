using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Text.Json;

namespace StarMap.Windows.Core;

public enum WorkspaceSurface
{
    DataTable,
    MapCanvas,
}

public sealed class WorkspaceEntryRow
{
    public required string EntryId { get; init; }
    public required string LayerId { get; init; }
    public string? EntityId { get; init; }
    public ulong Revision { get; init; }
    public string Title { get; init; } = string.Empty;
    public string Material { get; init; } = string.Empty;
    public int? BuiltYear { get; init; }
    public string Status { get; init; } = string.Empty;
    public double? Latitude { get; init; }
    public double? Longitude { get; init; }
    public string? Precision { get; init; }
    public bool IsPlaced => Latitude.HasValue && Longitude.HasValue;
    public string BuiltYearDisplay => BuiltYear.HasValue ? BuiltYear.Value.ToString() : "-";
    public string PositionSummary => IsPlaced
        ? $"Placed ({Latitude!.Value:F4}, {Longitude!.Value:F4})"
        : "Unplaced";
    public Dictionary<string, JsonElement> RawValues { get; init; } = new();

    public static WorkspaceEntryRow FromEntryRecord(EntryRecord record)
    {
        double? lat = null;
        double? lon = null;
        string? precision = null;

        if (record.Values.TryGetValue("f_point", out var pointElem) &&
            pointElem.ValueKind == JsonValueKind.Object)
        {
            if (pointElem.TryGetProperty("lat", out var latElem) && latElem.TryGetDouble(out var parsedLat) &&
                pointElem.TryGetProperty("lon", out var lonElem) && lonElem.TryGetDouble(out var parsedLon))
            {
                lat = parsedLat;
                lon = parsedLon;
                precision = pointElem.TryGetProperty("precision", out var precElem) &&
                            precElem.ValueKind == JsonValueKind.String
                    ? precElem.GetString()
                    : "exact";
            }
        }

        int? year = null;
        if (record.Values.TryGetValue("f_year", out var yearElem) &&
            yearElem.ValueKind == JsonValueKind.Number &&
            yearElem.TryGetInt32(out var parsedYear))
        {
            year = parsedYear;
        }

        return new WorkspaceEntryRow
        {
            EntryId = record.EntryId,
            LayerId = record.LayerId,
            EntityId = record.EntityId,
            Revision = record.Revision,
            Title = ReadString(record.Values, "f_title"),
            Material = ReadString(record.Values, "f_material"),
            BuiltYear = year,
            Status = ReadString(record.Values, "f_status"),
            Latitude = lat,
            Longitude = lon,
            Precision = precision,
            RawValues = new Dictionary<string, JsonElement>(record.Values),
        };
    }

    private static string ReadString(Dictionary<string, JsonElement> values, string key)
    {
        if (values.TryGetValue(key, out var elem) && elem.ValueKind == JsonValueKind.String)
        {
            return elem.GetString() ?? string.Empty;
        }
        return string.Empty;
    }
}

/// <summary>
/// Native Windows workspace view-model implementing the v1.5 Stage 2 W1 workflow
/// backed by starmap_bridge.dll (Format v5 SQLite).
/// </summary>
public sealed class WorkspaceViewModel : INotifyPropertyChanged, IDisposable
{
    public const string DefaultLibraryId = "lib-01930000-0000-7000-8000-000000000100";
    public const string ArchitectureLayerId = "custom:architecture";
    public const string RiverbendEntryId = "rec-01930000-0000-7000-8000-000000000201";
    public const string TimberPavilionEntryId = "rec-01930000-0000-7000-8000-000000000202";
    public const string NorthbankEntryId = "rec-01930000-0000-7000-8000-000000000203";

    private readonly StarMapNativeClient _client;
    private string _activeLayerId = ArchitectureLayerId;
    private ulong _libraryRevision;
    private SqliteRuntimeAudit? _runtimeAudit;
    private WorkspaceSurface _activeSurface = WorkspaceSurface.DataTable;
    private string? _selectedEntryId;
    private WorkspaceEntryRow? _selectedEntry;
    private int _totalCount;
    private int _placedCount;
    private int _unplacedCount;
    private string _lastStatusMessage = "Ready";
    private string? _lastErrorCode;
    private string? _lastErrorMessage;
    private MapDocument? _activeMapDocument;

    public event PropertyChangedEventHandler? PropertyChanged;

    public StarMapNativeClient Client => _client;
    public string LibraryId => _client.SessionInfo.LibraryId;
    public string? DbPath => _client.DbPath;
    public ObservableCollection<string> LayerIds { get; } = new();
    public ObservableCollection<WorkspaceEntryRow> Entries { get; } = new();

    public string ActiveLayerId
    {
        get => _activeLayerId;
        private set => SetField(ref _activeLayerId, value);
    }

    public ulong LibraryRevision
    {
        get => _libraryRevision;
        private set => SetField(ref _libraryRevision, value);
    }

    public SqliteRuntimeAudit? RuntimeAudit
    {
        get => _runtimeAudit;
        private set => SetField(ref _runtimeAudit, value);
    }

    public WorkspaceSurface ActiveSurface
    {
        get => _activeSurface;
        private set => SetField(ref _activeSurface, value);
    }

    public string? SelectedEntryId
    {
        get => _selectedEntryId;
        private set => SetField(ref _selectedEntryId, value);
    }

    public WorkspaceEntryRow? SelectedEntry
    {
        get => _selectedEntry;
        private set => SetField(ref _selectedEntry, value);
    }

    public int TotalCount
    {
        get => _totalCount;
        private set => SetField(ref _totalCount, value);
    }

    public int PlacedCount
    {
        get => _placedCount;
        private set => SetField(ref _placedCount, value);
    }

    public int UnplacedCount
    {
        get => _unplacedCount;
        private set => SetField(ref _unplacedCount, value);
    }

    public string LastStatusMessage
    {
        get => _lastStatusMessage;
        private set => SetField(ref _lastStatusMessage, value);
    }

    public string? LastErrorCode
    {
        get => _lastErrorCode;
        private set => SetField(ref _lastErrorCode, value);
    }

    public string? LastErrorMessage
    {
        get => _lastErrorMessage;
        private set => SetField(ref _lastErrorMessage, value);
    }

    public MapDocument? ActiveMapDocument
    {
        get => _activeMapDocument;
        private set => SetField(ref _activeMapDocument, value);
    }

    public WorkspaceViewModel(StarMapNativeClient client)
    {
        _client = client;
        _libraryRevision = client.SessionInfo.LibraryRevision;
        _runtimeAudit = client.RuntimeAudit();
    }

    public static WorkspaceViewModel Open(
        string dbPath,
        string libraryId = DefaultLibraryId,
        uint hostBridgeVersion = 1,
        string distribution = "community")
    {
        var client = StarMapNativeClient.Open(libraryId, dbPath, hostBridgeVersion, distribution);
        var vm = new WorkspaceViewModel(client);
        vm.TryLoadExistingLayer(ArchitectureLayerId);
        return vm;
    }

    public bool TryLoadExistingLayer(string layerId)
    {
        try
        {
            _client.DescribeLayer(layerId);
            ActiveLayerId = layerId;
            if (!LayerIds.Contains(layerId))
            {
                LayerIds.Add(layerId);
            }
            RefreshView();
            if (ActiveMapDocument is null)
            {
                EnsureDefaultMapDocument();
            }
            return true;
        }
        catch (StarMapBridgeException ex) when (ex.ErrorCode == "NOT_FOUND")
        {
            return false;
        }
    }

    /// <summary>
    /// Seeds the 3 synthetic buildings from contracts/v15/fixtures/architecture.json:
    /// Riverbend Library (placed), Timber Pavilion (placed), Northbank Warehouse (unplaced).
    /// </summary>
    public void SeedArchitectureFixture()
    {
        ClearError();

        var layer = new LayerDef
        {
            LayerId = ArchitectureLayerId,
            Name = new Dictionary<string, string>
            {
                ["zh-Hans"] = "建筑观察",
                ["en"] = "Architecture Notes",
            },
            DefinitionRevision = 1,
            SpatialMapping = new SpatialMapping
            {
                Mode = "direct_or_binding",
                PrimaryGeometryField = "f_point",
                FallbackRelation = null,
                AllowUnplaced = true,
            },
            Fields = new List<FieldDef>
            {
                new()
                {
                    Key = "f_title",
                    Label = new Dictionary<string, string> { ["zh-Hans"] = "名称", ["en"] = "Title" },
                    FieldType = "text",
                    Required = true,
                },
                new()
                {
                    Key = "f_material",
                    Label = new Dictionary<string, string> { ["zh-Hans"] = "立面材料", ["en"] = "Facade Material" },
                    FieldType = "single_select",
                    Required = false,
                },
                new()
                {
                    Key = "f_year",
                    Label = new Dictionary<string, string> { ["zh-Hans"] = "建成年份", ["en"] = "Built Year" },
                    FieldType = "number",
                    Required = false,
                },
                new()
                {
                    Key = "f_status",
                    Label = new Dictionary<string, string> { ["zh-Hans"] = "状态", ["en"] = "Status" },
                    FieldType = "single_select",
                    Required = false,
                },
                new()
                {
                    Key = "f_point",
                    Label = new Dictionary<string, string> { ["zh-Hans"] = "主位置", ["en"] = "Location" },
                    FieldType = "point",
                    Required = false,
                },
            },
        };

        _client.CreateLayer(layer);
        ActiveLayerId = layer.LayerId;
        if (!LayerIds.Contains(layer.LayerId))
        {
            LayerIds.Add(layer.LayerId);
        }

        _client.UpsertEntity(new EntityRecord
        {
            EntityId = "ent-01930000-0000-7000-8000-000000000101",
            DisplayName = new Dictionary<string, string>
            {
                ["zh-Hans"] = "河湾图书馆",
                ["en"] = "Riverbend Library",
                ["ja"] = "リバーベンド図書館",
            },
            Memberships = new List<string> { ArchitectureLayerId, "custom:reading_space" },
        });

        _client.UpsertEntity(new EntityRecord
        {
            EntityId = "ent-01930000-0000-7000-8000-000000000102",
            DisplayName = new Dictionary<string, string>
            {
                ["zh-Hans"] = "木屋展亭",
                ["en"] = "Timber Pavilion",
            },
            Memberships = new List<string> { ArchitectureLayerId },
        });

        _client.UpsertEntity(new EntityRecord
        {
            EntityId = "ent-01930000-0000-7000-8000-000000000103",
            DisplayName = new Dictionary<string, string>
            {
                ["zh-Hans"] = "北岸旧仓",
                ["en"] = "Northbank Warehouse",
            },
            Memberships = new List<string> { ArchitectureLayerId },
        });

        _client.SaveEntry(new SaveEntryRequest
        {
            RequestId = NextRequestId("seed-riverbend"),
            LayerId = ArchitectureLayerId,
            EntryId = RiverbendEntryId,
            EntityId = "ent-01930000-0000-7000-8000-000000000101",
            ExpectedRevision = null,
            Patch = new Dictionary<string, object?>
            {
                ["f_title"] = "河湾图书馆",
                ["f_material"] = "concrete",
                ["f_year"] = 2018,
                ["f_status"] = "revisit",
                ["f_point"] = new GeoPoint { Lat = 35.681236, Lon = 139.767125, Precision = "exact" },
            },
            TaskId = null,
        });

        _client.SaveEntry(new SaveEntryRequest
        {
            RequestId = NextRequestId("seed-timber"),
            LayerId = ArchitectureLayerId,
            EntryId = TimberPavilionEntryId,
            EntityId = "ent-01930000-0000-7000-8000-000000000102",
            ExpectedRevision = null,
            Patch = new Dictionary<string, object?>
            {
                ["f_title"] = "木屋展亭",
                ["f_material"] = "timber",
                ["f_year"] = 2021,
                ["f_status"] = "visited",
                ["f_point"] = new GeoPoint { Lat = 47.376887, Lon = 8.541694, Precision = "exact" },
            },
            TaskId = null,
        });

        _client.SaveEntry(new SaveEntryRequest
        {
            RequestId = NextRequestId("seed-northbank"),
            LayerId = ArchitectureLayerId,
            EntryId = NorthbankEntryId,
            EntityId = "ent-01930000-0000-7000-8000-000000000103",
            ExpectedRevision = null,
            Patch = new Dictionary<string, object?>
            {
                ["f_title"] = "北岸旧仓",
                ["f_material"] = "brick",
                ["f_year"] = 1954,
                ["f_status"] = "queued",
                ["f_point"] = null,
            },
            TaskId = null,
        });

        EnsureDefaultMapDocument();
        RefreshView();

        if (SelectedEntryId is null && Entries.Count > 0)
        {
            SelectEntry(Entries[0].EntryId);
        }

        LastStatusMessage = $"Seeded {TotalCount} architecture records ({PlacedCount} placed, {UnplacedCount} unplaced).";
    }

    public QueryViewResponse RefreshView()
    {
        var view = _client.QueryView(ActiveLayerId);
        var preservedSelection = SelectedEntryId;

        Entries.Clear();
        foreach (var entry in view.Entries)
        {
            Entries.Add(WorkspaceEntryRow.FromEntryRecord(entry));
        }

        TotalCount = view.TotalCount;
        PlacedCount = view.PlacedCount;
        UnplacedCount = view.UnplacedCount;
        LibraryRevision = view.LibraryRevision;

        if (preservedSelection is not null)
        {
            var match = Entries.FirstOrDefault(r => r.EntryId == preservedSelection);
            if (match is not null)
            {
                SelectedEntryId = match.EntryId;
                SelectedEntry = match;
            }
            else
            {
                SelectedEntry = null;
            }
        }

        return view;
    }

    public void SelectEntry(string? entryId)
    {
        if (entryId is null)
        {
            SelectedEntryId = null;
            SelectedEntry = null;
            return;
        }

        var match = Entries.FirstOrDefault(r => r.EntryId == entryId);
        SelectedEntryId = match?.EntryId ?? entryId;
        SelectedEntry = match;
    }

    public void SwitchSurface(WorkspaceSurface surface)
    {
        if (surface == WorkspaceSurface.MapCanvas)
        {
            EnsureDefaultMapDocument();
        }
        ActiveSurface = surface;
        LastStatusMessage = surface == WorkspaceSurface.MapCanvas
            ? $"Map view active (selection preserved: {SelectedEntryId ?? "none"})."
            : $"Data table active (selection preserved: {SelectedEntryId ?? "none"}).";
    }

    /// <summary>
    /// Switches from DataTable to MapCanvas and returns to DataTable while preserving
    /// SelectedEntryId without losing row selection or focus (v1.5 S4 / W1).
    /// </summary>
    public string? SwitchToMapAndReturn()
    {
        var beforeId = SelectedEntryId;
        SwitchSurface(WorkspaceSurface.MapCanvas);
        SwitchSurface(WorkspaceSurface.DataTable);
        RefreshView();

        if (beforeId is not null && SelectedEntryId != beforeId)
        {
            SelectEntry(beforeId);
        }

        return SelectedEntryId;
    }

    public SaveEntryReceipt EditField(string entryId, string fieldKey, object? newValue)
    {
        ClearError();
        var current = Entries.FirstOrDefault(r => r.EntryId == entryId);
        var req = new SaveEntryRequest
        {
            RequestId = NextRequestId($"edit-{fieldKey}"),
            LayerId = ActiveLayerId,
            EntryId = entryId,
            EntityId = current?.EntityId,
            ExpectedRevision = current?.Revision,
            Patch = new Dictionary<string, object?>
            {
                [fieldKey] = newValue,
            },
            TaskId = null,
        };

        try
        {
            var receipt = _client.SaveEntry(req);
            RefreshView();
            LastStatusMessage = $"Saved {fieldKey} on {entryId} (rev {receipt.EntryRevision}, {receipt.PositionStatus}).";
            return receipt;
        }
        catch (StarMapBridgeException ex)
        {
            RecordError(ex);
            throw;
        }
    }

    public SaveEntryReceipt PlaceEntry(string entryId, double lat, double lon, string precision = "exact")
    {
        return EditField(entryId, "f_point", new GeoPoint
        {
            Lat = lat,
            Lon = lon,
            Precision = precision,
        });
    }

    /// <summary>
    /// Previews and atomically applies a batch patch. Type errors or invalid targets are
    /// rejected cleanly by Rust Core without mutating any existing rows.
    /// </summary>
    public BatchPatchReceipt PreviewAndApplyBatchEdit(
        IReadOnlyList<string> entryIds,
        string fieldKey,
        object? newValue)
    {
        ClearError();
        var req = new BatchPatchRequest
        {
            LayerId = ActiveLayerId,
            EntryIds = entryIds.ToList(),
            FieldKey = fieldKey,
            NewValue = newValue,
        };

        try
        {
            var preview = _client.PreviewBatchPatch(req);
            var receipt = _client.ApplyBatchPatch(req, preview.PreviewDigest);
            RefreshView();
            LastStatusMessage = $"Batch updated {receipt.UpdatedCount} rows ({fieldKey}).";
            return receipt;
        }
        catch (StarMapBridgeException ex)
        {
            RecordError(ex);
            throw;
        }
    }

    /// <summary>
    /// Handles keyboard Ctrl+Z undo by invoking Rust Core undo and refreshing
    /// placed/unplaced counters and row state.
    /// </summary>
    public UndoReceipt KeyboardUndo()
    {
        ClearError();
        try
        {
            var receipt = _client.Undo();
            RefreshView();
            LastStatusMessage = receipt.Undone
                ? $"Undo applied (placed={PlacedCount}, unplaced={UnplacedCount}, rev={LibraryRevision})."
                : "Nothing to undo.";
            return receipt;
        }
        catch (StarMapBridgeException ex)
        {
            RecordError(ex);
            throw;
        }
    }

    public ExportPortableBackupResponse ExportPortableBackup(string targetPath)
    {
        ClearError();
        try
        {
            var resp = _client.ExportPortableBackup(targetPath);
            LastStatusMessage = $"Exported portable backup to {resp.TargetPath}.";
            return resp;
        }
        catch (StarMapBridgeException ex)
        {
            RecordError(ex);
            throw;
        }
    }

    public UpsertMapDocumentResponse? EnsureDefaultMapDocument()
    {
        if (ActiveMapDocument is not null)
        {
            return null;
        }

        var doc = new MapDocument
        {
            MapId = "map-architecture-overview",
            Title = "Architecture Notes Map",
            Revision = 1,
            ThemeId = "editorial_light",
            LayerRefs = new List<MapLayerRef>
            {
                new()
                {
                    RefId = "ref-architecture",
                    LayerId = ActiveLayerId,
                    PresetId = "pin.architectural.minimal",
                    Visible = true,
                    LabelFieldOverride = "f_title",
                },
            },
            Blocks = new List<MapBlock>
            {
                new()
                {
                    BlockId = "blk-header",
                    Kind = "heading",
                    Order = 1,
                    Text = "Architecture Notes",
                    SourceLayerRef = null,
                },
                new()
                {
                    BlockId = "blk-map",
                    Kind = "map_canvas",
                    Order = 2,
                    Text = null,
                    SourceLayerRef = "ref-architecture",
                },
            },
        };

        var resp = _client.UpsertMapDocument(doc);
        ActiveMapDocument = doc;
        LibraryRevision = resp.LibraryRevision;
        return resp;
    }

    public CloseLibraryResponse Close()
    {
        return _client.Close();
    }

    public void Dispose()
    {
        _client.Dispose();
    }

    private void ClearError()
    {
        LastErrorCode = null;
        LastErrorMessage = null;
    }

    private void RecordError(StarMapBridgeException ex)
    {
        LastErrorCode = ex.ErrorCode;
        LastErrorMessage = ex.Message;
        LastStatusMessage = $"Error ({ex.ErrorCode}): {ex.Message}";
    }

    private static string NextRequestId(string prefix)
    {
        return $"{prefix}-{Guid.NewGuid():N}";
    }

    private void SetField<T>(ref T field, T value, [CallerMemberName] string? propertyName = null)
    {
        if (EqualityComparer<T>.Default.Equals(field, value))
        {
            return;
        }
        field = value;
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(propertyName));
    }
}
