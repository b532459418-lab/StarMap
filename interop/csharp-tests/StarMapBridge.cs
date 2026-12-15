using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace StarMap.Interop;

public static class NativeMethods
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

public sealed class StarMapBridgeSession : IDisposable
{
    private ulong _handle;
    private bool _disposed;

    public ulong Handle => _handle;

    private StarMapBridgeSession(ulong handle) => _handle = handle;

    private static string CallWithUtf8(Func<nint, nint> fn, string json)
    {
        var bytes = Encoding.UTF8.GetBytes(json + '\0');
        var inPtr = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, inPtr, bytes.Length);
            var outPtr = fn(inPtr);
            try
            {
                return Marshal.PtrToStringUTF8(outPtr) ?? "{\"ok\":false}";
            }
            finally
            {
                NativeMethods.starmap_string_free(outPtr);
            }
        }
        finally
        {
            Marshal.FreeHGlobal(inPtr);
        }
    }

    public static JsonDocument OpenRaw(string libraryId, uint hostBridgeVersion = 1, string distribution = "community")
    {
        var req = JsonSerializer.Serialize(new { libraryId, hostBridgeVersion, distribution });
        var raw = CallWithUtf8(NativeMethods.starmap_open_library, req);
        return JsonDocument.Parse(raw);
    }

    public static StarMapBridgeSession Open(string libraryId, uint hostBridgeVersion = 1, string distribution = "community")
    {
        using var doc = OpenRaw(libraryId, hostBridgeVersion, distribution);
        if (!doc.RootElement.GetProperty("ok").GetBoolean())
        {
            var code = doc.RootElement.GetProperty("error").GetProperty("code").GetString();
            throw new InvalidOperationException($"OpenLibrary failed: {code}");
        }
        return new StarMapBridgeSession(doc.RootElement.GetProperty("data").GetProperty("handle").GetUInt64());
    }

    public JsonDocument InvokeRaw(object command)
    {
        var json = JsonSerializer.Serialize(command);
        var raw = CallWithUtf8(ptr => NativeMethods.starmap_invoke(_handle, ptr), json);
        return JsonDocument.Parse(raw);
    }

    public JsonDocument CloseRaw()
    {
        var outPtr = NativeMethods.starmap_close_library(_handle);
        try
        {
            _disposed = true;
            return JsonDocument.Parse(Marshal.PtrToStringUTF8(outPtr) ?? "{\"ok\":false}");
        }
        finally
        {
            NativeMethods.starmap_string_free(outPtr);
        }
    }

    public void Dispose()
    {
        if (!_disposed)
        {
            using var _ = CloseRaw();
        }
    }
}
