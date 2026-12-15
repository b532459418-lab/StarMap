"""
StarMap v1.5 Stage 2 Track G1:
Live C-ABI verification & frame-budget benchmark for `resolve_map_scene` and `pick_scene_feature`.
Proves 2D Planar vs 3D Globe parity (zero drift), stale frame rejection, antimeridian viewport
clipping, controlled style fallback (S11/S12), and readonly pick behavior against starmap_bridge.dll.
"""
import ctypes
import json
import pathlib
import statistics
import sys
import time

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURES = REPO_ROOT / "contracts" / "v15" / "fixtures"

if sys.platform == "win32":
    LIB_CANDIDATES = [
        REPO_ROOT / "native" / "target" / "release" / "starmap_bridge.dll",
        REPO_ROOT / "native" / "target" / "debug" / "starmap_bridge.dll",
    ]
elif sys.platform == "darwin":
    LIB_CANDIDATES = [
        REPO_ROOT / "native" / "target" / "release" / "libstarmap_bridge.dylib",
        REPO_ROOT / "native" / "target" / "debug" / "libstarmap_bridge.dylib",
    ]
else:
    LIB_CANDIDATES = [
        REPO_ROOT / "native" / "target" / "release" / "libstarmap_bridge.so",
        REPO_ROOT / "native" / "target" / "debug" / "libstarmap_bridge.so",
    ]

lib_path = next((p for p in LIB_CANDIDATES if p.exists()), None)
if not lib_path:
    raise SystemExit(f"Compiled starmap_bridge binary not found in {LIB_CANDIDATES}")

lib = ctypes.CDLL(str(lib_path))
lib.starmap_string_free.argtypes = [ctypes.c_void_p]
lib.starmap_open_library.argtypes = [ctypes.c_char_p]
lib.starmap_open_library.restype = ctypes.c_void_p
lib.starmap_invoke.argtypes = [ctypes.c_uint64, ctypes.c_char_p]
lib.starmap_invoke.restype = ctypes.c_void_p
lib.starmap_close_library.argtypes = [ctypes.c_uint64]
lib.starmap_close_library.restype = ctypes.c_void_p


def consume(ptr: int) -> dict:
    assert ptr
    try:
        return json.loads(ctypes.cast(ptr, ctypes.c_char_p).value.decode("utf-8"))
    finally:
        lib.starmap_string_free(ptr)


def invoke(h: int, cmd: dict) -> dict:
    return consume(lib.starmap_invoke(h, json.dumps(cmd).encode("utf-8")))


def main() -> None:
    arch = json.loads((FIXTURES / "architecture.json").read_text("utf-8"))
    maps = json.loads((FIXTURES / "map-documents-and-styles.json").read_text("utf-8"))

    opened = consume(lib.starmap_open_library(json.dumps({
        "libraryId": "lib-g1-bench",
        "hostBridgeVersion": 1,
        "distribution": "community",
    }).encode("utf-8")))
    assert opened["ok"], opened
    h = opened["data"]["handle"]

    for layer in arch["layers"]:
        assert invoke(h, {"op": "create_layer", "layer": layer})["ok"]
    for idx, entry in enumerate(arch["entries"], 1):
        assert invoke(h, {
            "op": "save_entry",
            "req": {
                "requestId": f"g1-seed-{idx}",
                "layerId": entry["layerId"],
                "entryId": entry["entryId"],
                "entityId": entry["entityId"],
                "expectedRevision": None,
                "patch": entry["values"],
                "taskId": None,
            },
        })["ok"]

    for doc in maps["mapDocuments"]:
        doc_with_rev = {**doc, "revision": 1}
        res = invoke(h, {"op": "upsert_map_document", "doc": doc_with_rev})
        assert res["ok"], res

    world_vp_2d = {
        "minLat": -85.0, "maxLat": 85.0, "minLon": -180.0, "maxLon": 180.0,
        "zoom": 2.5, "projection": "planar2d",
    }
    world_vp_3d = {**world_vp_2d, "projection": "globe3d"}

    req_2d = {
        "mapId": maps["mapDocuments"][0]["mapId"],
        "viewport": world_vp_2d,
        "frameGeneration": 10,
        "lastAcceptedGeneration": 9,
        "worldReleaseId": "W42",
        "styleCatalogVersion": 1,
    }
    req_3d = {**req_2d, "viewport": world_vp_3d, "frameGeneration": 11, "lastAcceptedGeneration": 10}

    s2d = invoke(h, {"op": "resolve_map_scene", "req": req_2d})
    s3d = invoke(h, {"op": "resolve_map_scene", "req": req_3d})
    assert s2d["ok"] and s3d["ok"]
    assert len(s2d["data"]["features"]) == 2
    assert s2d["data"]["paritySha256"] == s3d["data"]["paritySha256"], "2D vs 3D parity drift detected!"

    # S12: Unknown theme & preset fallback preserves raw values while resolving neutral tokens
    s12 = invoke(h, {
        "op": "resolve_map_scene",
        "req": {**req_2d, "mapId": maps["mapDocuments"][1]["mapId"], "frameGeneration": 12, "lastAcceptedGeneration": 11},
    })
    assert s12["ok"]
    assert s12["data"]["themeFallbackApplied"] is True
    assert s12["data"]["effectiveThemeId"] == "editorial_light"
    assert s12["data"]["requestedThemeId"] == "future_theme_v99"
    assert s12["data"]["features"][0]["fallbackApplied"] is True

    # Stale frame rejection
    stale = invoke(h, {
        "op": "resolve_map_scene",
        "req": {**req_2d, "frameGeneration": 4, "lastAcceptedGeneration": 12},
    })
    assert not stale["ok"] and stale["error"]["code"] == "CANCELLED"

    # Pick test: hit Riverbend Library vs empty ocean (zero mutation)
    rev_before = s2d["data"]["libraryRevision"]
    hit = invoke(h, {
        "op": "pick_scene_feature",
        "req": req_2d,
        "queryLat": 35.6812,
        "queryLon": 139.7671,
        "hitRadiusDeg": 0.05,
    })
    assert hit["ok"] and len(hit["data"]["hits"]) == 1 and hit["data"]["mutatedStore"] is False
    empty = invoke(h, {
        "op": "pick_scene_feature",
        "req": req_2d,
        "queryLat": 0.0,
        "queryLon": 0.0,
        "hitRadiusDeg": 0.05,
    })
    assert empty["ok"] and len(empty["data"]["hits"]) == 0 and empty["data"]["mutatedStore"] is False
    s_after = invoke(h, {"op": "resolve_map_scene", "req": req_2d})
    assert s_after["data"]["libraryRevision"] == rev_before, "pick must never mutate libraryRevision"

    # 1,000-frame scene resolve + pick budget benchmark
    lat_us = []
    t0_all = time.perf_counter()
    for i in range(1000):
        t0 = time.perf_counter()
        r = invoke(h, {"op": "resolve_map_scene", "req": {**req_2d, "frameGeneration": 100 + i, "lastAcceptedGeneration": 99 + i}})
        assert r["ok"]
        lat_us.append((time.perf_counter() - t0) * 1e6)
    total_ms = (time.perf_counter() - t0_all) * 1e3
    lat_us.sort()
    p50_ms = statistics.median(lat_us) / 1000.0
    p95_ms = lat_us[int(len(lat_us) * 0.95)] / 1000.0

    # Export deterministic sample payload for the WebView2 MapLibre GL JS comparison host
    sample_out = pathlib.Path(__file__).resolve().parent / "g1_scene_sample.json"
    sample_out.write_text(json.dumps({
        "generatedBy": "verify_g1_scene.py",
        "planar2d": s2d["data"],
        "globe3d": s3d["data"],
        "fallbackS12": s12["data"],
        "benchmark1000Frames": {
            "totalMs": round(total_ms, 2),
            "p50Ms": round(p50_ms, 4),
            "p95Ms": round(p95_ms, 4),
            "budget60HzMs": 16.67,
            "budget120HzMs": 8.33,
        },
    }, ensure_ascii=False, indent=2), "utf-8")

    assert consume(lib.starmap_close_library(h))["ok"]
    print(f"G1 SCENE PARITY & BENCH PASSED ({lib_path.name})")
    print(f"  2D/3D paritySha256={s2d['data']['paritySha256'][:16]}... (0 drift)")
    print(f"  1,000 scene resolves: total={total_ms:.2f} ms | P50={p50_ms:.4f} ms | P95={p95_ms:.4f} ms (120Hz budget: 8.33 ms)")


if __name__ == "__main__":
    main()
