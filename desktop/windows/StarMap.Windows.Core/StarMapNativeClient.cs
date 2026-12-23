using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace StarMap.Windows.Core;

public static class NativeBridgeMethods
{
    private const string LibName = "starmap_bridge";

    [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
    public static extern uint starmap_bridge_version();

    [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
    public static extern void starmap_string_free(nint ptr);

    [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
    public static extern nint starmap_open_library(nint reqJsonUtf8);

    [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
    public static extern nint starmap_invoke(ulong handle, nint cmdJsonUtf8);

    [DllImport(LibName, CallingConvention = CallingConvention.Cdecl)]
    public static extern nint starmap_close_library(ulong handle);
}

/// <summary>
/// Strongly-typed P/Invoke client wrapping starmap_bridge.dll (Format v5 SQLite + Rust Core).
/// </summary>
public sealed class StarMapNativeClient : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNameCaseInsensitive = false,
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    };

    private readonly ulong _handle;
    private bool _closed;

    public ulong Handle => _handle;
    public OpenLibraryResponse SessionInfo { get; }
    public string? DbPath { get; }
    public bool IsClosed => _closed;

    private StarMapNativeClient(ulong handle, OpenLibraryResponse sessionInfo, string? dbPath)
    {
        _handle = handle;
        SessionInfo = sessionInfo;
        DbPath = dbPath;
    }

    public static uint BridgeVersion() => NativeBridgeMethods.starmap_bridge_version();

    public static StarMapNativeClient Open(
        string libraryId,
        string? dbPath = null,
        uint hostBridgeVersion = 1,
        string distribution = "community")
    {
        var req = new OpenLibraryRequest
        {
            LibraryId = libraryId,
            HostBridgeVersion = hostBridgeVersion,
            Distribution = distribution,
            DbPath = dbPath,
        };
        var raw = CallWithUtf8(NativeBridgeMethods.starmap_open_library, JsonSerializer.Serialize(req, JsonOptions));
        var opened = UnwrapRequired<OpenLibraryResponse>(raw, "starmap_open_library");
        return new StarMapNativeClient(opened.Handle, opened, dbPath);
    }

    public string WorkspacePage(string scope, JsonElement page) =>
        CallInvokeRaw(new { op = "workspace_page", scope, page });

    public string Workspace(string scope, JsonElement? change) =>
        CallInvokeRaw(new { op = "workspace", scope, change });

    public SqliteRuntimeAudit? RuntimeAudit()
    {
        return InvokeNullable<SqliteRuntimeAudit>(new { op = "runtime_audit" }, "runtime_audit");
    }

    public ulong CreateLayer(LayerDef layer)
    {
        var resp = InvokeRequired<LibraryRevisionResponse>(
            new { op = "create_layer", layer },
            "create_layer");
        return resp.LibraryRevision;
    }

    public LayerDef DescribeLayer(string layerId)
    {
        return InvokeRequired<LayerDef>(
            new { op = "describe_layer", layer_id = layerId },
            "describe_layer");
    }

    public IReadOnlyList<LayerDef> ListLayers()
    {
        var resp = InvokeRequired<ListLayersResponse>(
            new { op = "list_layers" },
            "list_layers");
        return resp.Layers;
    }

    public ulong UpsertEntity(EntityRecord entity)
    {
        var resp = InvokeRequired<LibraryRevisionResponse>(
            new { op = "upsert_entity", entity },
            "upsert_entity");
        return resp.LibraryRevision;
    }

    public SaveEntryReceipt SaveEntry(SaveEntryRequest request)
    {
        return InvokeRequired<SaveEntryReceipt>(
            new { op = "save_entry", req = request },
            "save_entry");
    }

    public DeleteEntryReceipt DeleteEntry(string entryId)
    {
        return InvokeRequired<DeleteEntryReceipt>(
            new { op = "delete_entry", entry_id = entryId },
            "delete_entry");
    }

    public ResolvedPosition ResolveEntryPosition(string entryId)
    {
        return InvokeRequired<ResolvedPosition>(
            new { op = "resolve_entry_position", entry_id = entryId },
            "resolve_entry_position");
    }

    public QueryViewResponse QueryView(string layerId)
    {
        return InvokeRequired<QueryViewResponse>(
            new { op = "query_view", layer_id = layerId },
            "query_view");
    }

    public BatchPatchPreview PreviewBatchPatch(BatchPatchRequest request)
    {
        return InvokeRequired<BatchPatchPreview>(
            new { op = "preview_batch_patch", req = request },
            "preview_batch_patch");
    }

    public BatchPatchReceipt ApplyBatchPatch(BatchPatchRequest request, string expectedPreviewDigest)
    {
        return InvokeRequired<BatchPatchReceipt>(
            new
            {
                op = "apply_batch_patch",
                req = request,
                expected_preview_digest = expectedPreviewDigest,
            },
            "apply_batch_patch");
    }

    public UndoReceipt Undo()
    {
        return InvokeRequired<UndoReceipt>(new { op = "undo" }, "undo");
    }

    public UpsertMapDocumentResponse UpsertMapDocument(MapDocument document)
    {
        return InvokeRequired<UpsertMapDocumentResponse>(
            new { op = "upsert_map_document", doc = document },
            "upsert_map_document");
    }

    public ExportPortableBackupResponse ExportPortableBackup(string targetPath)
    {
        return InvokeRequired<ExportPortableBackupResponse>(
            new { op = "export_portable_backup", target_path = targetPath },
            "export_portable_backup");
    }

    public ResolvedMapScene ResolveMapScene(ResolveSceneRequest request)
    {
        return InvokeRequired<ResolvedMapScene>(
            new { op = "resolve_map_scene", req = request },
            "resolve_map_scene");
    }

    public PickSceneResult PickSceneFeature(
        string mapId,
        ViewportBbox viewport,
        double lat,
        double lon,
        double toleranceDeg,
        ulong frameGeneration,
        ulong lastAcceptedGeneration = 0,
        string worldReleaseId = "W42",
        uint styleCatalogVersion = 1)
    {
        var req = new ResolveSceneRequest
        {
            MapId = mapId,
            Viewport = viewport,
            FrameGeneration = frameGeneration,
            LastAcceptedGeneration = lastAcceptedGeneration,
            WorldReleaseId = worldReleaseId,
            StyleCatalogVersion = styleCatalogVersion,
        };
        return InvokeRequired<PickSceneResult>(
            new
            {
                op = "pick_scene_feature",
                req,
                query_lat = lat,
                query_lon = lon,
                hit_radius_deg = toleranceDeg,
            },
            "pick_scene_feature");
    }

    public CloseLibraryResponse Close()
    {
        var outPtr = NativeBridgeMethods.starmap_close_library(_handle);
        string raw;
        try
        {
            raw = outPtr == nint.Zero
                ? "{\"ok\":false,\"error\":{\"code\":\"INVALID_RESPONSE\"}}"
                : Marshal.PtrToStringUTF8(outPtr) ?? "{\"ok\":false,\"error\":{\"code\":\"INVALID_RESPONSE\"}}";
        }
        finally
        {
            if (outPtr != nint.Zero)
            {
                NativeBridgeMethods.starmap_string_free(outPtr);
            }
        }

        _closed = true;
        return UnwrapRequired<CloseLibraryResponse>(raw, "starmap_close_library");
    }

    public void Dispose()
    {
        if (!_closed)
        {
            try
            {
                Close();
            }
            catch (StarMapBridgeException ex) when (ex.ErrorCode == "LIBRARY_CLOSED")
            {
                _closed = true;
            }
        }
    }

    private T InvokeRequired<T>(object command, string operationName)
    {
        var raw = CallInvokeRaw(command);
        return UnwrapRequired<T>(raw, operationName);
    }

    private T? InvokeNullable<T>(object command, string operationName)
    {
        var raw = CallInvokeRaw(command);
        return UnwrapNullable<T>(raw, operationName);
    }

    private string CallInvokeRaw(object command)
    {
        var json = JsonSerializer.Serialize(command, JsonOptions);
        return CallWithUtf8(ptr => NativeBridgeMethods.starmap_invoke(_handle, ptr), json);
    }

    private static string CallWithUtf8(Func<nint, nint> nativeCall, string json)
    {
        var bytes = Encoding.UTF8.GetBytes(json + '\0');
        var inPtr = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, inPtr, bytes.Length);
            var outPtr = nativeCall(inPtr);
            try
            {
                if (outPtr == nint.Zero)
                {
                    return "{\"ok\":false,\"error\":{\"code\":\"INVALID_RESPONSE\"}}";
                }
                return Marshal.PtrToStringUTF8(outPtr) ?? "{\"ok\":false,\"error\":{\"code\":\"INVALID_RESPONSE\"}}";
            }
            finally
            {
                if (outPtr != nint.Zero)
                {
                    NativeBridgeMethods.starmap_string_free(outPtr);
                }
            }
        }
        finally
        {
            Marshal.FreeHGlobal(inPtr);
        }
    }

    private static T UnwrapRequired<T>(string rawJson, string operationName)
    {
        var data = UnwrapNullable<T>(rawJson, operationName);
        if (data is null)
        {
            throw new StarMapBridgeException(
                "INVALID_RESPONSE",
                rawJson,
                $"Bridge operation '{operationName}' returned ok=true with null data.");
        }
        return data;
    }

    private static T? UnwrapNullable<T>(string rawJson, string operationName)
    {
        BridgeEnvelope<T>? envelope;
        try
        {
            envelope = JsonSerializer.Deserialize<BridgeEnvelope<T>>(rawJson, JsonOptions);
        }
        catch (JsonException ex)
        {
            throw new StarMapBridgeException(
                "DESERIALIZATION_ERROR",
                rawJson,
                $"Bridge operation '{operationName}' returned unparseable JSON: {ex.Message}");
        }

        if (envelope is null)
        {
            throw new StarMapBridgeException(
                "INVALID_RESPONSE",
                rawJson,
                $"Bridge operation '{operationName}' returned an empty envelope.");
        }

        if (!envelope.Ok)
        {
            var code = envelope.Error?.Code ?? "UNKNOWN";
            var detail = envelope.Error?.Detail?.GetRawText();
            var detailSuffix = string.IsNullOrEmpty(detail) ? string.Empty : $" ({detail})";
            throw new StarMapBridgeException(
                code,
                detail,
                $"Bridge operation '{operationName}' failed with {code}{detailSuffix}");
        }

        return envelope.Data;
    }
}
