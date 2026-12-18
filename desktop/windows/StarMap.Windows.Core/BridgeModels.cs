using System.Text.Json;
using System.Text.Json.Serialization;

namespace StarMap.Windows.Core;

public sealed class StarMapBridgeException : Exception
{
    public string ErrorCode { get; }
    public string? DetailJson { get; }

    public StarMapBridgeException(string errorCode, string? detailJson, string message)
        : base(message)
    {
        ErrorCode = errorCode;
        DetailJson = detailJson;
    }
}

public sealed class BridgeError
{
    [JsonPropertyName("code")]
    public string Code { get; init; } = "UNKNOWN";

    [JsonPropertyName("detail")]
    public JsonElement? Detail { get; init; }
}

public sealed class BridgeEnvelope<T>
{
    [JsonPropertyName("ok")]
    public bool Ok { get; init; }

    [JsonPropertyName("data")]
    public T? Data { get; init; }

    [JsonPropertyName("error")]
    public BridgeError? Error { get; init; }
}

public sealed class OpenLibraryRequest
{
    [JsonPropertyName("libraryId")]
    public required string LibraryId { get; init; }

    [JsonPropertyName("hostBridgeVersion")]
    public uint HostBridgeVersion { get; init; } = 1;

    [JsonPropertyName("distribution")]
    public string Distribution { get; init; } = "community";

    [JsonPropertyName("dbPath")]
    public string? DbPath { get; init; }
}

public sealed class OpenLibraryResponse
{
    [JsonPropertyName("handle")]
    public ulong Handle { get; init; }

    [JsonPropertyName("libraryId")]
    public string LibraryId { get; init; } = string.Empty;

    [JsonPropertyName("bridgeContractVersion")]
    public uint BridgeContractVersion { get; init; }

    [JsonPropertyName("storeFormatVersion")]
    public uint StoreFormatVersion { get; init; }

    [JsonPropertyName("definitionSchemaVersion")]
    public uint DefinitionSchemaVersion { get; init; }

    [JsonPropertyName("styleCatalogVersion")]
    public uint StyleCatalogVersion { get; init; }

    [JsonPropertyName("libraryRevision")]
    public ulong LibraryRevision { get; init; }

    [JsonPropertyName("distribution")]
    public string Distribution { get; init; } = "community";
}

public sealed class CloseLibraryResponse
{
    [JsonPropertyName("closed")]
    public bool Closed { get; init; }

    [JsonPropertyName("handle")]
    public ulong Handle { get; init; }
}

public sealed class LibraryRevisionResponse
{
    [JsonPropertyName("libraryRevision")]
    public ulong LibraryRevision { get; init; }
}

public sealed class SqliteRuntimeAudit
{
    [JsonPropertyName("version")]
    public string Version { get; init; } = string.Empty;

    [JsonPropertyName("sourceId")]
    public string SourceId { get; init; } = string.Empty;

    [JsonPropertyName("walResetFixVerified")]
    public bool WalResetFixVerified { get; init; }

    [JsonPropertyName("journalMode")]
    public string JournalMode { get; init; } = string.Empty;

    [JsonPropertyName("synchronousLevel")]
    public long SynchronousLevel { get; init; }

    [JsonPropertyName("foreignKeys")]
    public long ForeignKeys { get; init; }
}

public sealed class GeoPoint
{
    [JsonPropertyName("lat")]
    public double Lat { get; init; }

    [JsonPropertyName("lon")]
    public double Lon { get; init; }

    [JsonPropertyName("precision")]
    public string Precision { get; init; } = "exact";
}

public sealed class SpatialMapping
{
    [JsonPropertyName("mode")]
    public string Mode { get; init; } = "direct_or_binding";

    [JsonPropertyName("primaryGeometryField")]
    public string? PrimaryGeometryField { get; init; }

    [JsonPropertyName("fallbackRelation")]
    public string? FallbackRelation { get; init; }

    [JsonPropertyName("allowUnplaced")]
    public bool AllowUnplaced { get; init; } = true;
}

public sealed class FieldDef
{
    [JsonPropertyName("key")]
    public required string Key { get; init; }

    [JsonPropertyName("label")]
    public Dictionary<string, string> Label { get; init; } = new();

    [JsonPropertyName("type")]
    public required string FieldType { get; init; }

    [JsonPropertyName("required")]
    public bool Required { get; init; }
}

public sealed class LayerDef
{
    [JsonPropertyName("layerId")]
    public required string LayerId { get; init; }

    [JsonPropertyName("name")]
    public Dictionary<string, string> Name { get; init; } = new();

    [JsonPropertyName("definitionRevision")]
    public ulong DefinitionRevision { get; init; } = 1;

    [JsonPropertyName("spatialMapping")]
    public required SpatialMapping SpatialMapping { get; init; }

    [JsonPropertyName("fields")]
    public List<FieldDef> Fields { get; init; } = new();
}

public sealed class EntityRecord
{
    [JsonPropertyName("entityId")]
    public required string EntityId { get; init; }

    [JsonPropertyName("displayName")]
    public Dictionary<string, string> DisplayName { get; init; } = new();

    [JsonPropertyName("memberships")]
    public List<string> Memberships { get; init; } = new();
}

public sealed class EntryRecord
{
    [JsonPropertyName("entryId")]
    public string EntryId { get; init; } = string.Empty;

    [JsonPropertyName("layerId")]
    public string LayerId { get; init; } = string.Empty;

    [JsonPropertyName("entityId")]
    public string? EntityId { get; init; }

    [JsonPropertyName("revision")]
    public ulong Revision { get; init; }

    [JsonPropertyName("values")]
    public Dictionary<string, JsonElement> Values { get; init; } = new();
}

public sealed class SaveEntryRequest
{
    [JsonPropertyName("requestId")]
    public required string RequestId { get; init; }

    [JsonPropertyName("layerId")]
    public required string LayerId { get; init; }

    [JsonPropertyName("entryId")]
    public required string EntryId { get; init; }

    [JsonPropertyName("entityId")]
    public string? EntityId { get; init; }

    [JsonPropertyName("expectedRevision")]
    public ulong? ExpectedRevision { get; init; }

    [JsonPropertyName("patch")]
    public required Dictionary<string, object?> Patch { get; init; }

    [JsonPropertyName("taskId")]
    public string? TaskId { get; init; }
}

public sealed class SaveEntryReceipt
{
    [JsonPropertyName("requestId")]
    public string RequestId { get; init; } = string.Empty;

    [JsonPropertyName("entryId")]
    public string EntryId { get; init; } = string.Empty;

    [JsonPropertyName("entryRevision")]
    public ulong EntryRevision { get; init; }

    [JsonPropertyName("libraryRevision")]
    public ulong LibraryRevision { get; init; }

    [JsonPropertyName("idempotentReplay")]
    public bool IdempotentReplay { get; init; }

    [JsonPropertyName("positionStatus")]
    public string PositionStatus { get; init; } = string.Empty;
}

public sealed class ResolvedPosition
{
    [JsonPropertyName("entryId")]
    public string EntryId { get; init; } = string.Empty;

    [JsonPropertyName("status")]
    public string Status { get; init; } = string.Empty;

    [JsonPropertyName("points")]
    public List<GeoPoint> Points { get; init; } = new();
}

public sealed class QueryViewResponse
{
    [JsonPropertyName("layerId")]
    public string LayerId { get; init; } = string.Empty;

    [JsonPropertyName("libraryRevision")]
    public ulong LibraryRevision { get; init; }

    [JsonPropertyName("totalCount")]
    public int TotalCount { get; init; }

    [JsonPropertyName("placedCount")]
    public int PlacedCount { get; init; }

    [JsonPropertyName("unplacedCount")]
    public int UnplacedCount { get; init; }

    [JsonPropertyName("entries")]
    public List<EntryRecord> Entries { get; init; } = new();
}

public sealed class UndoReceipt
{
    [JsonPropertyName("undone")]
    public bool Undone { get; init; }

    [JsonPropertyName("libraryRevision")]
    public ulong LibraryRevision { get; init; }
}

public sealed class ListLayersResponse
{
    [JsonPropertyName("libraryRevision")]
    public ulong LibraryRevision { get; init; }

    [JsonPropertyName("layers")]
    public List<LayerDef> Layers { get; init; } = new();
}

public sealed class DeleteEntryReceipt
{
    [JsonPropertyName("entryId")]
    public string EntryId { get; init; } = string.Empty;

    [JsonPropertyName("deleted")]
    public bool Deleted { get; init; }

    [JsonPropertyName("libraryRevision")]
    public ulong LibraryRevision { get; init; }
}

public sealed class BatchPatchRequest
{
    [JsonPropertyName("layerId")]
    public required string LayerId { get; init; }

    [JsonPropertyName("entryIds")]
    public required List<string> EntryIds { get; init; }

    [JsonPropertyName("fieldKey")]
    public required string FieldKey { get; init; }

    [JsonPropertyName("newValue")]
    public object? NewValue { get; init; }
}

public sealed class BatchPatchPreview
{
    [JsonPropertyName("layerId")]
    public string LayerId { get; init; } = string.Empty;

    [JsonPropertyName("fieldKey")]
    public string FieldKey { get; init; } = string.Empty;

    [JsonPropertyName("affectedCount")]
    public int AffectedCount { get; init; }

    [JsonPropertyName("invalidEntryIds")]
    public List<string> InvalidEntryIds { get; init; } = new();

    [JsonPropertyName("previewDigest")]
    public string PreviewDigest { get; init; } = string.Empty;
}

public sealed class BatchPatchReceipt
{
    [JsonPropertyName("updatedCount")]
    public int UpdatedCount { get; init; }

    [JsonPropertyName("libraryRevision")]
    public ulong LibraryRevision { get; init; }
}

public sealed class MapLayerRef
{
    [JsonPropertyName("refId")]
    public required string RefId { get; init; }

    [JsonPropertyName("layerId")]
    public required string LayerId { get; init; }

    [JsonPropertyName("presetId")]
    public string PresetId { get; init; } = "pin.default.neutral";

    [JsonPropertyName("visible")]
    public bool Visible { get; init; } = true;

    [JsonPropertyName("labelFieldOverride")]
    public string? LabelFieldOverride { get; init; }
}

public sealed class MapBlock
{
    [JsonPropertyName("blockId")]
    public required string BlockId { get; init; }

    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    [JsonPropertyName("order")]
    public long Order { get; init; }

    [JsonPropertyName("text")]
    public string? Text { get; init; }

    [JsonPropertyName("sourceLayerRef")]
    public string? SourceLayerRef { get; init; }
}

public sealed class MapDocument
{
    [JsonPropertyName("mapId")]
    public required string MapId { get; init; }

    [JsonPropertyName("title")]
    public required string Title { get; init; }

    [JsonPropertyName("revision")]
    public ulong Revision { get; init; } = 1;

    [JsonPropertyName("themeId")]
    public string ThemeId { get; init; } = "editorial_light";

    [JsonPropertyName("layerRefs")]
    public List<MapLayerRef> LayerRefs { get; init; } = new();

    [JsonPropertyName("blocks")]
    public List<MapBlock> Blocks { get; init; } = new();
}

public sealed class MapStyleDiagnostic
{
    [JsonPropertyName("targetId")]
    public string TargetId { get; init; } = string.Empty;

    [JsonPropertyName("requested")]
    public string Requested { get; init; } = string.Empty;

    [JsonPropertyName("effective")]
    public string Effective { get; init; } = string.Empty;

    [JsonPropertyName("fallbackApplied")]
    public bool FallbackApplied { get; init; }
}

public sealed class UpsertMapDocumentResponse
{
    [JsonPropertyName("libraryRevision")]
    public ulong LibraryRevision { get; init; }

    [JsonPropertyName("diagnostics")]
    public List<MapStyleDiagnostic> Diagnostics { get; init; } = new();
}

public sealed class ExportPortableBackupResponse
{
    [JsonPropertyName("exported")]
    public bool Exported { get; init; }

    [JsonPropertyName("targetPath")]
    public string TargetPath { get; init; } = string.Empty;
}

public sealed class ViewportBbox
{
    [JsonPropertyName("minLat")]
    public double MinLat { get; init; } = -85.0;

    [JsonPropertyName("maxLat")]
    public double MaxLat { get; init; } = 85.0;

    [JsonPropertyName("minLon")]
    public double MinLon { get; init; } = -180.0;

    [JsonPropertyName("maxLon")]
    public double MaxLon { get; init; } = 180.0;

    [JsonPropertyName("zoom")]
    public double Zoom { get; init; } = 2.2;

    [JsonPropertyName("projection")]
    public string Projection { get; init; } = "planar2d";

    public static ViewportBbox World(string projection = "planar2d", double zoom = 2.2) => new()
    {
        MinLat = -85.0,
        MaxLat = 85.0,
        MinLon = -180.0,
        MaxLon = 180.0,
        Zoom = zoom,
        Projection = projection,
    };

    public ViewportBbox WithProjection(string projection) => new()
    {
        MinLat = MinLat,
        MaxLat = MaxLat,
        MinLon = MinLon,
        MaxLon = MaxLon,
        Zoom = Zoom,
        Projection = projection,
    };
}

public sealed class ResolveSceneRequest
{
    [JsonPropertyName("mapId")]
    public required string MapId { get; init; }

    [JsonPropertyName("viewport")]
    public required ViewportBbox Viewport { get; init; }

    [JsonPropertyName("frameGeneration")]
    public ulong FrameGeneration { get; init; }

    [JsonPropertyName("lastAcceptedGeneration")]
    public ulong LastAcceptedGeneration { get; init; }

    [JsonPropertyName("worldReleaseId")]
    public string WorldReleaseId { get; init; } = "W42";

    [JsonPropertyName("styleCatalogVersion")]
    public uint StyleCatalogVersion { get; init; } = 1;
}

public sealed class SceneFeature
{
    [JsonPropertyName("featureId")]
    public string FeatureId { get; init; } = string.Empty;

    [JsonPropertyName("entryId")]
    public string EntryId { get; init; } = string.Empty;

    [JsonPropertyName("layerId")]
    public string LayerId { get; init; } = string.Empty;

    [JsonPropertyName("layerRefId")]
    public string LayerRefId { get; init; } = string.Empty;

    [JsonPropertyName("lat")]
    public double Lat { get; init; }

    [JsonPropertyName("lon")]
    public double Lon { get; init; }

    [JsonPropertyName("precision")]
    public string Precision { get; init; } = "exact";

    [JsonPropertyName("effectivePresetId")]
    public string EffectivePresetId { get; init; } = string.Empty;

    [JsonPropertyName("requestedPresetId")]
    public string RequestedPresetId { get; init; } = string.Empty;

    [JsonPropertyName("fallbackApplied")]
    public bool FallbackApplied { get; init; }

    [JsonPropertyName("shape")]
    public string Shape { get; init; } = "circle";

    [JsonPropertyName("colorRole")]
    public string ColorRole { get; init; } = "neutral";

    [JsonPropertyName("label")]
    public string Label { get; init; } = string.Empty;
}

public sealed class ResolvedMapScene
{
    [JsonPropertyName("mapId")]
    public string MapId { get; init; } = string.Empty;

    [JsonPropertyName("mapRevision")]
    public ulong MapRevision { get; init; }

    [JsonPropertyName("libraryRevision")]
    public ulong LibraryRevision { get; init; }

    [JsonPropertyName("frameGeneration")]
    public ulong FrameGeneration { get; init; }

    [JsonPropertyName("worldReleaseId")]
    public string WorldReleaseId { get; init; } = string.Empty;

    [JsonPropertyName("projection")]
    public string Projection { get; init; } = "planar2d";

    [JsonPropertyName("requestedThemeId")]
    public string RequestedThemeId { get; init; } = string.Empty;

    [JsonPropertyName("effectiveThemeId")]
    public string EffectiveThemeId { get; init; } = string.Empty;

    [JsonPropertyName("themeFallbackApplied")]
    public bool ThemeFallbackApplied { get; init; }

    [JsonPropertyName("features")]
    public List<SceneFeature> Features { get; init; } = new();

    [JsonPropertyName("diagnostics")]
    public List<MapStyleDiagnostic> Diagnostics { get; init; } = new();

    [JsonPropertyName("paritySha256")]
    public string ParitySha256 { get; init; } = string.Empty;
}

public sealed class PickCandidate
{
    [JsonPropertyName("featureId")]
    public string FeatureId { get; init; } = string.Empty;

    [JsonPropertyName("entryId")]
    public string EntryId { get; init; } = string.Empty;

    [JsonPropertyName("layerId")]
    public string LayerId { get; init; } = string.Empty;

    [JsonPropertyName("label")]
    public string Label { get; init; } = string.Empty;

    [JsonPropertyName("distanceDeg")]
    public double DistanceDeg { get; init; }
}

public sealed class PickSceneResult
{
    [JsonPropertyName("frameGeneration")]
    public ulong FrameGeneration { get; init; }

    [JsonPropertyName("hits")]
    public List<PickCandidate> Hits { get; init; } = new();

    [JsonPropertyName("mutatedStore")]
    public bool MutatedStore { get; init; }
}
