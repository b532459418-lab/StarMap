using System.Diagnostics;
using System.Text.Json;
using StarMap.Interop;

static void Assert(bool cond, string msg)
{
    if (!cond) throw new Exception($"Assertion failed: {msg}");
}

Assert(NativeMethods.starmap_bridge_version() == 1, "bridge version must be 1");

// 1. Incompatible version must fail before opening write session
using (var bad = StarMapBridgeSession.OpenRaw("lib-cs-bad", hostBridgeVersion: 999))
{
    Assert(!bad.RootElement.GetProperty("ok").GetBoolean(), "version 999 must fail");
    Assert(bad.RootElement.GetProperty("error").GetProperty("code").GetString() == "VERSION_MISMATCH", "expected VERSION_MISMATCH");
}

// 2. Full F1 roundtrip: unplaced -> placed -> undo -> close -> reject after close
var session = StarMapBridgeSession.Open("lib-cs-f1", hostBridgeVersion: 1, distribution: "community");

using (var r = session.InvokeRaw(new
{
    op = "create_layer",
    layer = new
    {
        layerId = "custom:architecture",
        name = new Dictionary<string, string> { ["zh-Hans"] = "建筑观察", ["en"] = "Architecture" },
        definitionRevision = 1,
        spatialMapping = new { mode = "direct_or_binding", primaryGeometryField = "f_point", fallbackRelation = (string?)null, allowUnplaced = true },
        fields = Array.Empty<object>()
    }
}))
{
    Assert(r.RootElement.GetProperty("ok").GetBoolean(), "create_layer must succeed");
}

using (var r = session.InvokeRaw(new
{
    op = "save_entry",
    req = new
    {
        requestId = "cs-req-1",
        layerId = "custom:architecture",
        entryId = "rec-northbank",
        entityId = "ent-northbank",
        expectedRevision = (ulong?)null,
        patch = new Dictionary<string, object?> { ["f_title"] = "北岸旧仓 · مكتبة", ["f_point"] = null },
        taskId = (string?)null
    }
}))
{
    Assert(r.RootElement.GetProperty("ok").GetBoolean(), "save unplaced entry must succeed");
    Assert(r.RootElement.GetProperty("data").GetProperty("positionStatus").GetString() == "unplaced", "must start unplaced");
}

using (var r = session.InvokeRaw(new
{
    op = "save_entry",
    req = new
    {
        requestId = "cs-req-2",
        layerId = "custom:architecture",
        entryId = "rec-northbank",
        entityId = (string?)null,
        expectedRevision = 1UL,
        patch = new Dictionary<string, object?>
        {
            ["f_point"] = new { lat = 35.681236, lon = 139.767125, precision = "exact" }
        },
        taskId = (string?)null
    }
}))
{
    Assert(r.RootElement.GetProperty("ok").GetBoolean(), "place patch must succeed");
    Assert(r.RootElement.GetProperty("data").GetProperty("positionStatus").GetString() == "placed", "must become placed");
}

using (var r = session.InvokeRaw(new { op = "undo" }))
{
    Assert(r.RootElement.GetProperty("data").GetProperty("undone").GetBoolean(), "undo must succeed");
}

using (var r = session.InvokeRaw(new { op = "resolve_entry_position", entry_id = "rec-northbank" }))
{
    Assert(r.RootElement.GetProperty("data").GetProperty("status").GetString() == "unplaced", "undo must revert to unplaced");
}

// 3. Throughput check (500 bridge roundtrips)
var sw = Stopwatch.StartNew();
for (int i = 0; i < 500; i++)
{
    using var q = session.InvokeRaw(new { op = "query_view", layer_id = "custom:architecture" });
    Assert(q.RootElement.GetProperty("ok").GetBoolean(), "query_view ok");
}
sw.Stop();
Console.WriteLine($"C# F1 interop OK: 500 roundtrips in {sw.ElapsedMilliseconds} ms");

// 4. Close and verify closed handle returns LIBRARY_CLOSED
using (var c = session.CloseRaw())
{
    Assert(c.RootElement.GetProperty("ok").GetBoolean(), "close ok");
}
using (var after = session.InvokeRaw(new { op = "undo" }))
{
    Assert(!after.RootElement.GetProperty("ok").GetBoolean(), "after close must fail");
    Assert(after.RootElement.GetProperty("error").GetProperty("code").GetString() == "LIBRARY_CLOSED", "expected LIBRARY_CLOSED");
}
Console.WriteLine("C# F1 interop suite PASSED.");
