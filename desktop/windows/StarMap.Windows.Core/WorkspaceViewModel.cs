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
    public string Note { get; init; } = string.Empty;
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
            Note = ReadString(record.Values, "f_note"),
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
    private string _activeProjection = "planar2d";
    private ViewportBbox _currentViewport = ViewportBbox.World("planar2d", 2.2);
    private ResolvedMapScene? _currentScene;
    private string _currentSceneJson = string.Empty;
    private string _lastParitySha256 = string.Empty;
    private ulong _frameGeneration;
    private bool _pickLocationMode;
    private string _searchQuery = string.Empty;

    public event PropertyChangedEventHandler? PropertyChanged;

    public StarMapNativeClient Client => _client;
    public string LibraryId => _client.SessionInfo.LibraryId;
    public string? DbPath => _client.DbPath;
    public ObservableCollection<string> LayerIds { get; } = new();
    public Dictionary<string, string> LayerDisplayNames { get; } = new();
    public ObservableCollection<WorkspaceEntryRow> Entries { get; } = new();

    public string SearchQuery
    {
        get => _searchQuery;
        set => SetField(ref _searchQuery, value ?? string.Empty);
    }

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

    public string ActiveProjection
    {
        get => _activeProjection;
        private set => SetField(ref _activeProjection, value);
    }

    public ViewportBbox CurrentViewport
    {
        get => _currentViewport;
        private set => SetField(ref _currentViewport, value);
    }

    public ResolvedMapScene? CurrentScene
    {
        get => _currentScene;
        private set => SetField(ref _currentScene, value);
    }

    public string CurrentSceneJson
    {
        get => _currentSceneJson;
        private set => SetField(ref _currentSceneJson, value);
    }

    public string LastParitySha256
    {
        get => _lastParitySha256;
        private set => SetField(ref _lastParitySha256, value);
    }

    public ulong FrameGeneration
    {
        get => _frameGeneration;
        private set => SetField(ref _frameGeneration, value);
    }

    public bool PickLocationMode
    {
        get => _pickLocationMode;
        private set => SetField(ref _pickLocationMode, value);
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
        vm.LoadPersistedLayers();
        return vm;
    }

    public IReadOnlyList<LayerDef> ListLayers()
    {
        return _client.ListLayers();
    }

    public int LoadPersistedLayers()
    {
        var layers = _client.ListLayers();
        if (layers.Count == 0)
        {
            return 0;
        }

        LayerIds.Clear();
        LayerDisplayNames.Clear();

        foreach (var layer in layers)
        {
            RegisterLayerDisplayName(layer);
            if (!LayerIds.Contains(layer.LayerId))
            {
                LayerIds.Add(layer.LayerId);
            }
        }

        ActiveLayerId = LayerIds.Contains(ArchitectureLayerId)
            ? ArchitectureLayerId
            : LayerIds[0];

        if (ActiveMapDocument is null)
        {
            EnsureDefaultMapDocument();
        }
        RefreshView();
        return layers.Count;
    }

    public bool TryLoadExistingLayer(string layerId)
    {
        try
        {
            var layer = _client.DescribeLayer(layerId);
            RegisterLayerDisplayName(layer);
            ActiveLayerId = layerId;
            if (!LayerIds.Contains(layerId))
            {
                LayerIds.Add(layerId);
            }
            if (ActiveMapDocument is null)
            {
                EnsureDefaultMapDocument();
            }
            RefreshView();
            return true;
        }
        catch (StarMapBridgeException ex) when (ex.ErrorCode == "NOT_FOUND")
        {
            return false;
        }
    }

    public string GetLayerDisplayName(string layerId)
    {
        if (LayerDisplayNames.TryGetValue(layerId, out var displayName) &&
            !string.IsNullOrWhiteSpace(displayName))
        {
            return displayName;
        }

        return layerId;
    }

    public int GetLayerEntryCount(string layerId)
    {
        if (string.Equals(layerId, ActiveLayerId, StringComparison.Ordinal))
        {
            return TotalCount;
        }

        try
        {
            return _client.QueryView(layerId).TotalCount;
        }
        catch (StarMapBridgeException)
        {
            return 0;
        }
    }

    public IReadOnlyList<WorkspaceEntryRow> GetFilteredEntries(string? query)
    {
        if (string.IsNullOrWhiteSpace(query))
        {
            return Entries.ToList();
        }

        var needle = query.Trim();
        return Entries
            .Where(r =>
                r.Title.Contains(needle, StringComparison.OrdinalIgnoreCase) ||
                r.Material.Contains(needle, StringComparison.OrdinalIgnoreCase) ||
                r.Status.Contains(needle, StringComparison.OrdinalIgnoreCase) ||
                r.EntryId.Contains(needle, StringComparison.OrdinalIgnoreCase))
            .ToList();
    }

    /// <summary>
    /// Creates a new custom free layer from a domain template ("architecture", "birding",
    /// "cinema", "travel", or "blank"), switches to it, registers it in the active MapDocument
    /// with a matching pin preset, and refreshes the table + map scene.
    /// </summary>
    public LayerDef CreateFreeLayer(string layerId, string displayName, string templateKey = "architecture")
    {
        ClearError();
        var normalizedLayerId = string.IsNullOrWhiteSpace(layerId)
            ? $"custom:layer_{Guid.NewGuid():N}"[..21]
            : layerId.Trim();
        var resolvedDisplayName = string.IsNullOrWhiteSpace(displayName)
            ? normalizedLayerId
            : displayName.Trim();
        var normalizedTemplate = string.IsNullOrWhiteSpace(templateKey)
            ? "architecture"
            : templateKey.Trim().ToLowerInvariant();

        var (presetId, categoryZh, categoryEn) = normalizedTemplate switch
        {
            "architecture" => ("pin.architectural.minimal", "立面材料", "Facade Material"),
            "birding" => ("pin.birding.amber", "鸟类科属", "Species Category"),
            "cinema" => ("pin.cinema.slate", "题材类型", "Genre"),
            "travel" => ("pin.reading.warm", "地点类型", "Place Category"),
            "blank" => ("pin.default.neutral", "分类", "Category"),
            _ => ("pin.default.neutral", "分类", "Category"),
        };

        var layer = new LayerDef
        {
            LayerId = normalizedLayerId,
            Name = new Dictionary<string, string>
            {
                ["zh-Hans"] = resolvedDisplayName,
                ["en"] = resolvedDisplayName,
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
                    Label = new Dictionary<string, string> { ["zh-Hans"] = categoryZh, ["en"] = categoryEn },
                    FieldType = "single_select",
                    Required = false,
                },
                new()
                {
                    Key = "f_year",
                    Label = new Dictionary<string, string> { ["zh-Hans"] = "年份", ["en"] = "Year" },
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
                new()
                {
                    Key = "f_note",
                    Label = new Dictionary<string, string> { ["zh-Hans"] = "打卡手记", ["en"] = "Note" },
                    FieldType = "text",
                    Required = false,
                },
            },
        };

        try
        {
            var rev = _client.CreateLayer(layer);
            LibraryRevision = rev;

            var described = _client.DescribeLayer(normalizedLayerId);
            RegisterLayerDisplayName(described);

            if (!LayerIds.Contains(normalizedLayerId))
            {
                LayerIds.Add(normalizedLayerId);
            }

            if (ActiveMapDocument is null && LayerIds.Count > 1)
            {
                EnsureDefaultMapDocument();
            }

            ActiveLayerId = normalizedLayerId;
            EnsureLayerRegisteredInMapDocument(normalizedLayerId, presetId);

            RefreshView();
            LastStatusMessage = $"已创建图层「{resolvedDisplayName}」({normalizedLayerId})。";
            return described;
        }
        catch (StarMapBridgeException ex)
        {
            RecordError(ex);
            throw;
        }
    }

    /// <summary>
    /// Creates a new record in ActiveLayerId (placed if lat/lon are provided, otherwise unplaced),
    /// refreshes the view and map scene, and selects the newly created record.
    /// </summary>
    public SaveEntryReceipt CreateRecord(
        string title,
        string material = "",
        int? year = null,
        string status = "draft",
        double? lat = null,
        double? lon = null,
        string? note = null,
        string? entryId = null)
    {
        ClearError();
        var trimmedTitle = string.IsNullOrWhiteSpace(title) ? "未命名记录" : title.Trim();
        var resolvedEntryId = !string.IsNullOrWhiteSpace(entryId)
            ? entryId.Trim()
            : Guid.NewGuid().ToString("D");
        var patch = new Dictionary<string, object?>
        {
            ["f_title"] = trimmedTitle,
            ["f_material"] = material?.Trim() ?? string.Empty,
            ["f_status"] = string.IsNullOrWhiteSpace(status) ? "draft" : status.Trim(),
            ["f_point"] = (lat.HasValue && lon.HasValue)
                ? new GeoPoint { Lat = lat.Value, Lon = lon.Value, Precision = "exact" }
                : null,
        };
        if (year.HasValue)
        {
            patch["f_year"] = year.Value;
        }
        if (!string.IsNullOrWhiteSpace(note))
        {
            patch["f_note"] = note.Trim();
        }

        var req = new SaveEntryRequest
        {
            RequestId = NextRequestId("create-record"),
            LayerId = ActiveLayerId,
            EntryId = resolvedEntryId,
            EntityId = null,
            ExpectedRevision = null,
            Patch = patch,
            TaskId = null,
        };

        try
        {
            var receipt = _client.SaveEntry(req);
            RefreshView();
            SelectEntry(receipt.EntryId);
            LastStatusMessage = $"已新建记录「{trimmedTitle}」({receipt.PositionStatus})。";
            return receipt;
        }
        catch (StarMapBridgeException ex)
        {
            RecordError(ex);
            throw;
        }
    }

    public DeleteEntryReceipt DeleteEntry(string entryId)
    {
        ClearError();
        try
        {
            var receipt = _client.DeleteEntry(entryId);
            if (string.Equals(SelectedEntryId, entryId, StringComparison.Ordinal))
            {
                SelectedEntryId = null;
                SelectedEntry = null;
            }
            RefreshView();
            LastStatusMessage = $"已删除记录 ({entryId})。";
            return receipt;
        }
        catch (StarMapBridgeException ex)
        {
            RecordError(ex);
            throw;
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
                new()
                {
                    Key = "f_note",
                    Label = new Dictionary<string, string> { ["zh-Hans"] = "打卡手记", ["en"] = "Note" },
                    FieldType = "text",
                    Required = false,
                },
            },
        };

        _client.CreateLayer(layer);
        RegisterLayerDisplayName(_client.DescribeLayer(layer.LayerId));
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

        if (ActiveMapDocument is not null)
        {
            RefreshMapScene();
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
            RefreshMapScene();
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

    /// <summary>
    /// Atomically applies multiple field updates (including optional f_point coordinates)
    /// to an existing record in a single SaveEntry call (1 SQLite transaction and 1 Undo step).
    /// </summary>
    public SaveEntryReceipt UpdateRecordFields(string entryId, IDictionary<string, object?> fieldPatch)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(entryId);
        ArgumentNullException.ThrowIfNull(fieldPatch);

        ClearError();
        var current = Entries.FirstOrDefault(r => r.EntryId == entryId);
        var patchCopy = new Dictionary<string, object?>(fieldPatch);
        var req = new SaveEntryRequest
        {
            RequestId = NextRequestId("update-record"),
            LayerId = ActiveLayerId,
            EntryId = entryId,
            EntityId = current?.EntityId,
            ExpectedRevision = current?.Revision,
            Patch = patchCopy,
            TaskId = null,
        };

        try
        {
            var receipt = _client.SaveEntry(req);
            RefreshView();
            SelectEntry(entryId);
            LastStatusMessage = $"Updated {patchCopy.Count} field(s) on {entryId} (rev {receipt.EntryRevision}, {receipt.PositionStatus}).";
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

        // R1: Never fabricate a default MapDocument referencing a non-existent
        // layer when opening a genuinely empty database (0 layers).
        if (LayerIds.Count == 0)
        {
            return null;
        }

        var layerIdsToRegister = LayerIds.ToList();
        var layerRefs = new List<MapLayerRef>();
        foreach (var layerId in layerIdsToRegister)
        {
            var refId = string.Equals(layerId, ArchitectureLayerId, StringComparison.Ordinal)
                ? "ref-architecture"
                : BuildUniqueLayerRefId(layerId, layerRefs);
            layerRefs.Add(new MapLayerRef
            {
                RefId = refId,
                LayerId = layerId,
                PresetId = GuessPresetForLayerId(layerId),
                Visible = true,
                LabelFieldOverride = "f_title",
            });
        }

        var primaryRefId = layerRefs[0].RefId;
        var doc = new MapDocument
        {
            MapId = "map-architecture-overview",
            Title = "Architecture Notes Map",
            Revision = 1,
            ThemeId = "editorial_light",
            LayerRefs = layerRefs,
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
                    SourceLayerRef = primaryRefId,
                },
            },
        };

        var resp = _client.UpsertMapDocument(doc);
        ActiveMapDocument = doc;
        LibraryRevision = resp.LibraryRevision;
        return resp;
    }

    private static string GuessPresetForLayerId(string layerId)
    {
        var lower = layerId.ToLowerInvariant();
        if (lower.Contains("bird")) return "pin.birding.amber";
        if (lower.Contains("cinema") || lower.Contains("film")) return "pin.cinema.slate";
        if (lower.Contains("travel") || lower.Contains("reading") || lower.Contains("coffee")) return "pin.reading.warm";
        if (lower.Contains("architecture") || lower.Contains("arch")) return "pin.architectural.minimal";
        return "pin.default.neutral";
    }

    public static string NormalizeProjection(string? projection)
    {
        return string.Equals(projection, "globe3d", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(projection, "globe_3d", StringComparison.OrdinalIgnoreCase)
            ? "globe3d"
            : "planar2d";
    }

    public void SetPickLocationMode(bool enabled)
    {
        PickLocationMode = enabled;
        LastStatusMessage = enabled
            ? $"Pick-location mode active — click on map to set coordinates for {SelectedEntry?.Title ?? SelectedEntryId ?? "selected row"}."
            : "Pick-location mode disabled.";
    }

    /// <summary>
    /// Resolves the active MapDocument into a deterministic G1 scene snapshot via Rust Core
    /// and updates CurrentScene, CurrentSceneJson, LastParitySha256, and monotonic FrameGeneration.
    /// </summary>
    public ResolvedMapScene? RefreshMapScene(ViewportBbox? viewport = null)
    {
        if (ActiveMapDocument is null)
        {
            if (LayerIds.Count == 0)
            {
                return null;
            }
            EnsureDefaultMapDocument();
        }

        if (ActiveMapDocument is null)
        {
            return null;
        }

        var effectiveViewport = viewport is not null
            ? viewport.WithProjection(NormalizeProjection(viewport.Projection))
            : CurrentViewport.WithProjection(ActiveProjection);

        CurrentViewport = effectiveViewport;
        ActiveProjection = effectiveViewport.Projection;

        var previousGeneration = FrameGeneration;
        var nextGeneration = previousGeneration + 1;
        var styleCatalogVersion = _client.SessionInfo.StyleCatalogVersion > 0
            ? _client.SessionInfo.StyleCatalogVersion
            : 1u;

        var req = new ResolveSceneRequest
        {
            MapId = ActiveMapDocument.MapId,
            Viewport = effectiveViewport,
            FrameGeneration = nextGeneration,
            LastAcceptedGeneration = previousGeneration,
            WorldReleaseId = "W42",
            StyleCatalogVersion = styleCatalogVersion,
        };

        var scene = _client.ResolveMapScene(req);
        FrameGeneration = scene.FrameGeneration;
        CurrentScene = scene;
        CurrentSceneJson = JsonSerializer.Serialize(scene);
        LastParitySha256 = scene.ParitySha256;
        return scene;
    }

    public ResolvedMapScene? SetProjection(string projection)
    {
        ClearError();
        var normalized = NormalizeProjection(projection);
        ActiveProjection = normalized;
        CurrentViewport = CurrentViewport.WithProjection(normalized);

        try
        {
            var scene = RefreshMapScene(CurrentViewport);
            if (scene is not null)
            {
                var shortHash = scene.ParitySha256.Length >= 12 ? scene.ParitySha256[..12] : scene.ParitySha256;
                LastStatusMessage = $"Map projection: {normalized} ({scene.Features.Count} features, parity {shortHash}).";
            }
            return scene;
        }
        catch (StarMapBridgeException ex)
        {
            RecordError(ex);
            throw;
        }
    }

    /// <summary>
    /// Executes a read-only G1 spatial pick via Rust Core, verifies mutatedStore == false,
    /// and synchronizes the matched row selection on WorkspaceViewModel.
    /// </summary>
    public PickSceneResult HandleMapPick(
        double lat,
        double lon,
        double toleranceDeg,
        string? hintEntryId = null)
    {
        ClearError();
        EnsureDefaultMapDocument();
        if (ActiveMapDocument is null)
        {
            throw new InvalidOperationException("No active MapDocument available for spatial pick.");
        }

        var generation = FrameGeneration == 0 ? 1UL : FrameGeneration;
        var styleCatalogVersion = _client.SessionInfo.StyleCatalogVersion > 0
            ? _client.SessionInfo.StyleCatalogVersion
            : 1u;

        try
        {
            var result = _client.PickSceneFeature(
                ActiveMapDocument.MapId,
                CurrentViewport.WithProjection(ActiveProjection),
                lat,
                lon,
                toleranceDeg,
                generation,
                lastAcceptedGeneration: 0,
                worldReleaseId: "W42",
                styleCatalogVersion: styleCatalogVersion);

            if (result.MutatedStore)
            {
                throw new InvalidOperationException("Rust pick_scene_feature violated read-only contract (mutatedStore=true).");
            }

            if (result.Hits.Count > 0)
            {
                var picked = !string.IsNullOrEmpty(hintEntryId)
                    ? result.Hits.FirstOrDefault(h => string.Equals(h.EntryId, hintEntryId, StringComparison.Ordinal)) ?? result.Hits[0]
                    : result.Hits[0];

                if (!string.IsNullOrWhiteSpace(picked.LayerId) &&
                    !string.Equals(picked.LayerId, ActiveLayerId, StringComparison.Ordinal))
                {
                    TryLoadExistingLayer(picked.LayerId);
                }

                SelectEntry(picked.EntryId);
                LastStatusMessage = $"Picked {picked.Label} ({picked.EntryId}, d={picked.DistanceDeg:F4}°).";
            }
            else if (!string.IsNullOrEmpty(hintEntryId) &&
                     Entries.Any(r => string.Equals(r.EntryId, hintEntryId, StringComparison.Ordinal)))
            {
                SelectEntry(hintEntryId);
                LastStatusMessage = $"Selected {SelectedEntry?.Title ?? hintEntryId} from map canvas.";
            }
            else
            {
                LastStatusMessage = $"No feature hit at ({lat:F4}, {lon:F4}).";
            }

            return result;
        }
        catch (StarMapBridgeException ex)
        {
            RecordError(ex);
            throw;
        }
    }

    /// <summary>
    /// Assigns direct geometry (f_point) to the currently selected entry via SaveEntry,
    /// refreshing both the data table and the resolved G1 map scene.
    /// </summary>
    public SaveEntryReceipt PlaceSelectedEntryAt(double lat, double lon, string precision = "exact")
    {
        var targetEntryId = SelectedEntryId;
        if (string.IsNullOrWhiteSpace(targetEntryId))
        {
            throw new InvalidOperationException("Select a record before placing coordinates on the map.");
        }

        PickLocationMode = false;
        return PlaceEntry(targetEntryId, lat, lon, precision);
    }

    public CloseLibraryResponse Close()
    {
        return _client.Close();
    }

    public void Dispose()
    {
        _client.Dispose();
    }

    private void RegisterLayerDisplayName(LayerDef layer)
    {
        string? resolved = null;
        if (layer.Name.TryGetValue("zh-Hans", out var zh) && !string.IsNullOrWhiteSpace(zh))
        {
            resolved = zh;
        }
        else if (layer.Name.TryGetValue("en", out var en) && !string.IsNullOrWhiteSpace(en))
        {
            resolved = en;
        }
        else
        {
            resolved = layer.Name.Values.FirstOrDefault(v => !string.IsNullOrWhiteSpace(v));
        }

        LayerDisplayNames[layer.LayerId] = string.IsNullOrWhiteSpace(resolved) ? layer.LayerId : resolved;
    }

    private void EnsureLayerRegisteredInMapDocument(string layerId, string presetId)
    {
        if (ActiveMapDocument is null)
        {
            var refId = BuildUniqueLayerRefId(layerId, Array.Empty<MapLayerRef>());
            var doc = new MapDocument
            {
                MapId = "map-architecture-overview",
                Title = "StarMap Atlas",
                Revision = 1,
                ThemeId = "editorial_light",
                LayerRefs = new List<MapLayerRef>
                {
                    new()
                    {
                        RefId = refId,
                        LayerId = layerId,
                        PresetId = presetId,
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
                        Text = "StarMap Atlas",
                        SourceLayerRef = null,
                    },
                    new()
                    {
                        BlockId = "blk-map",
                        Kind = "map_canvas",
                        Order = 2,
                        Text = null,
                        SourceLayerRef = refId,
                    },
                },
            };

            var resp = _client.UpsertMapDocument(doc);
            ActiveMapDocument = doc;
            LibraryRevision = resp.LibraryRevision;
            return;
        }

        if (ActiveMapDocument.LayerRefs.Any(r => string.Equals(r.LayerId, layerId, StringComparison.Ordinal)))
        {
            return;
        }

        var updatedRefs = new List<MapLayerRef>(ActiveMapDocument.LayerRefs)
        {
            new()
            {
                RefId = BuildUniqueLayerRefId(layerId, ActiveMapDocument.LayerRefs),
                LayerId = layerId,
                PresetId = presetId,
                Visible = true,
                LabelFieldOverride = "f_title",
            },
        };

        var updatedDoc = new MapDocument
        {
            MapId = ActiveMapDocument.MapId,
            Title = ActiveMapDocument.Title,
            Revision = ActiveMapDocument.Revision + 1,
            ThemeId = ActiveMapDocument.ThemeId,
            LayerRefs = updatedRefs,
            Blocks = new List<MapBlock>(ActiveMapDocument.Blocks),
        };

        var updateResp = _client.UpsertMapDocument(updatedDoc);
        ActiveMapDocument = updatedDoc;
        LibraryRevision = updateResp.LibraryRevision;
    }

    private static string BuildUniqueLayerRefId(string layerId, IReadOnlyCollection<MapLayerRef> existingRefs)
    {
        var sanitized = new string(layerId
            .Select(ch => char.IsLetterOrDigit(ch) ? char.ToLowerInvariant(ch) : '-')
            .ToArray())
            .Trim('-');
        if (string.IsNullOrEmpty(sanitized))
        {
            sanitized = "layer";
        }

        var candidate = $"ref-{sanitized}";
        var suffix = 2;
        while (existingRefs.Any(r => string.Equals(r.RefId, candidate, StringComparison.Ordinal)))
        {
            candidate = $"ref-{sanitized}-{suffix}";
            suffix++;
        }

        return candidate;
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
