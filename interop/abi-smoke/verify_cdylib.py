"""
Live C-ABI verification & throughput harness for native/bridge (starmap_bridge.dll/.so/.dylib).
Runs A1 fixtures + F1 cross-language contract assertions directly against the compiled Rust cdylib.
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
lib.starmap_bridge_version.argtypes = []
lib.starmap_bridge_version.restype = ctypes.c_uint32

lib.starmap_string_free.argtypes = [ctypes.c_void_p]
lib.starmap_string_free.restype = None

lib.starmap_open_library.argtypes = [ctypes.c_char_p]
lib.starmap_open_library.restype = ctypes.c_void_p

lib.starmap_invoke.argtypes = [ctypes.c_uint64, ctypes.c_char_p]
lib.starmap_invoke.restype = ctypes.c_void_p

lib.starmap_close_library.argtypes = [ctypes.c_uint64]
lib.starmap_close_library.restype = ctypes.c_void_p


def consume_json(ptr: int) -> dict:
    assert ptr, "received null pointer from bridge"
    try:
        raw = ctypes.cast(ptr, ctypes.c_char_p).value.decode("utf-8")
        return json.loads(raw)
    finally:
        lib.starmap_string_free(ptr)


def open_lib(payload: dict) -> dict:
    return consume_json(lib.starmap_open_library(json.dumps(payload).encode("utf-8")))


def invoke(handle: int, cmd: dict) -> dict:
    return consume_json(lib.starmap_invoke(handle, json.dumps(cmd).encode("utf-8")))


def close_lib(handle: int) -> dict:
    return consume_json(lib.starmap_close_library(handle))


def main() -> None:
    # 1. Version handshake & mismatch guard
    assert lib.starmap_bridge_version() == 1
    bad = open_lib({"libraryId": "lib-bad", "hostBridgeVersion": 999, "distribution": "community"})
    assert not bad["ok"] and bad["error"]["code"] == "VERSION_MISMATCH"

    # 2. Load A1 architecture fixture through C ABI (S0 / S4)
    arch = json.loads((FIXTURES / "architecture.json").read_text("utf-8"))
    opened = open_lib({"libraryId": arch["libraryId"], "hostBridgeVersion": 1, "distribution": "community"})
    assert opened["ok"], opened
    h = opened["data"]["handle"]

    for layer in arch["layers"]:
        r = invoke(h, {"op": "create_layer", "layer": layer})
        assert r["ok"], r
    for ent in arch["entities"]:
        r = invoke(h, {"op": "upsert_entity", "entity": ent})
        assert r["ok"], r
    for idx, entry in enumerate(arch["entries"], 1):
        r = invoke(h, {
            "op": "save_entry",
            "req": {
                "requestId": f"a1-seed-{idx}",
                "layerId": entry["layerId"],
                "entryId": entry["entryId"],
                "entityId": entry["entityId"],
                "expectedRevision": None,
                "patch": entry["values"],
                "taskId": None,
            },
        })
        assert r["ok"], r

    view = invoke(h, {"op": "query_view", "layer_id": "custom:architecture"})
    assert view["ok"]
    assert view["data"]["totalCount"] == 3
    assert view["data"]["placedCount"] == 2
    assert view["data"]["unplacedCount"] == 1

    # S4: place Northbank Warehouse -> 3 placed, then undo -> back to 2 placed
    place_nb = invoke(h, {
        "op": "save_entry",
        "req": {
            "requestId": "s4-place-nb",
            "layerId": "custom:architecture",
            "entryId": "rec-01930000-0000-7000-8000-000000000203",
            "entityId": None,
            "expectedRevision": 1,
            "patch": {"f_point": {"lat": 35.681236, "lon": 139.767125, "precision": "exact"}},
            "taskId": None,
        },
    })
    assert place_nb["ok"] and place_nb["data"]["positionStatus"] == "placed"
    assert invoke(h, {"op": "query_view", "layer_id": "custom:architecture"})["data"]["placedCount"] == 3

    # Idempotent replay & digest mismatch
    replay = invoke(h, {
        "op": "save_entry",
        "req": {
            "requestId": "s4-place-nb",
            "layerId": "custom:architecture",
            "entryId": "rec-01930000-0000-7000-8000-000000000203",
            "entityId": None,
            "expectedRevision": 1,
            "patch": {"f_point": {"lat": 35.681236, "lon": 139.767125, "precision": "exact"}},
            "taskId": None,
        },
    })
    assert replay["ok"] and replay["data"]["idempotentReplay"] is True

    tampered = invoke(h, {
        "op": "save_entry",
        "req": {
            "requestId": "s4-place-nb",
            "layerId": "custom:architecture",
            "entryId": "rec-01930000-0000-7000-8000-000000000203",
            "entityId": None,
            "expectedRevision": 1,
            "patch": {"f_title": "Tampered"},
            "taskId": None,
        },
    })
    assert not tampered["ok"] and tampered["error"]["code"] == "IDEMPOTENCY_DIGEST_MISMATCH"

    # Undo back to 2 placed
    assert invoke(h, {"op": "undo"})["data"]["undone"] is True
    assert invoke(h, {"op": "query_view", "layer_id": "custom:architecture"})["data"]["placedCount"] == 2

    # S7: relation cycle rejection & missing spatial source rejection
    cyc = invoke(h, {"op": "validate_relation_acyclic", "edges": [["A", "B"], ["B", "C"], ["C", "A"]]})
    assert not cyc["ok"] and cyc["error"]["code"] == "SCHEMA_CYCLE_DETECTED"

    # S32/S33/S34: L1 offline snapshot field_mask stripping + restriction_epoch revocation + BCP-47
    pub = json.loads((FIXTURES / "map-documents-and-styles.json").read_text("utf-8"))["publicCatalogSample"]
    p17 = pub["places"][0]
    snap_ok = invoke(h, {
        "op": "put_bound_snapshot",
        "snapshot": {
            "publicPlaceId": p17["publicPlaceId"],
            "placeRevision": p17["placeRevision"],
            "worldReleaseId": pub["worldReleaseId"],
            "sourcePolicyRevision": pub["sourcePolicyRevision"],
            "restrictionEpoch": pub["restrictionEpoch"],
            "status": "partial",
            "verifiedAt": "2026-12-16T00:00:00Z",
            "expiresAt": "2027-01-15T00:00:00Z",
            "fieldMask": p17["offlineAllowedFields"],
            "names": p17["names"],
            "category": p17["category"],
            "point": p17["point"],
            "address": p17["address"],
        },
    })
    assert snap_ok["ok"]

    read_tw = invoke(h, {"op": "read_bound_place", "public_place_id": "P17", "locale_chain": ["zh-Hant-TW", "zh-Hant", "en"]})
    assert read_tw["ok"]
    assert read_tw["data"]["resolvedName"] == "河灣圖書館"
    assert read_tw["data"]["address"] is None  # online-only stripped!
    assert read_tw["data"]["point"] is None    # excluded from fieldMask!

    # Bump restriction epoch -> immediately revoked offline
    assert invoke(h, {"op": "bump_restriction_epoch", "epoch": 13})["ok"]
    revoked = invoke(h, {"op": "read_bound_place", "public_place_id": "P17", "locale_chain": ["en"]})
    assert revoked["data"]["status"] == "restricted" and revoked["data"]["resolvedName"] is None

    # Cancellation before commit
    assert invoke(h, {"op": "cancel_task", "task_id": "t-99"})["ok"]
    cancelled = invoke(h, {
        "op": "save_entry",
        "req": {
            "requestId": "req-cancel-99",
            "layerId": "custom:architecture",
            "entryId": "rec-cancel-99",
            "entityId": None,
            "expectedRevision": None,
            "patch": {"f_title": "Should Cancel"},
            "taskId": "t-99",
        },
    })
    assert not cancelled["ok"] and cancelled["error"]["code"] == "CANCELLED"

    # Throughput benchmark: 1,000 FFI roundtrips across C ABI boundary
    lat_us = []
    t_start = time.perf_counter()
    for _ in range(1000):
        t0 = time.perf_counter()
        q = invoke(h, {"op": "query_view", "layer_id": "custom:architecture"})
        assert q["ok"]
        lat_us.append((time.perf_counter() - t0) * 1e6)
    total_ms = (time.perf_counter() - t_start) * 1e3
    lat_us.sort()
    p50 = statistics.median(lat_us)
    p95 = lat_us[int(len(lat_us) * 0.95)]

    # Close handle & verify LIBRARY_CLOSED
    assert close_lib(h)["ok"]
    after_close = invoke(h, {"op": "undo"})
    assert not after_close["ok"] and after_close["error"]["code"] == "LIBRARY_CLOSED"

    print(f"ABI SMOKE PASSED ({lib_path.name})")
    print(f"  1,000 C-ABI roundtrips: total={total_ms:.2f} ms | P50={p50:.1f} us | P95={p95:.1f} us")


if __name__ == "__main__":
    main()
