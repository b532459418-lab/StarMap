"""
StarMap v1.5 Stage 4 Performance, Stress & End-to-End Migration Matrix Verification Harness.

Runs live C-ABI verification and benchmarks against the compiled Rust `starmap_bridge`
shared library (`starmap_bridge.dll` / `libstarmap_bridge.so` / `libstarmap_bridge.dylib`):
  - S36: SQLite runtime version (>= 3.51.3), WAL + synchronous=FULL + foreign_keys, reopen durability
  - M0-M4 / S38: Legacy v4 SQLite write-protection gate & read-only v4->v5 migration, SHA-256 non-mutation,
                 idempotent re-run / isolated candidate migration, and M3 semantic replay (edit + undo + reopen)
  - S3 / M1: Sanitized portable backup (`VACUUM INTO`, non-portable L1 snapshot & log stripping) and
             idempotent offline exchange (zero duplicates)
  - S37: Bulk import batch sizing (100 / 250 / 500) with concurrent foreground interactive save latency
         (P50 / P95 / Max ms vs <= 100 ms target) and zero lost writes / duplicates
  - Large-Layer Scene Resolution: 10k (smoke) / 100k (full) viewport resolve P50/P95 ms vs 200 ms target,
    2D Planar vs 3D Globe `paritySha256` zero-drift check, antimeridian clipping, read-only pick, and
    120Hz (8.33 ms) steady-state frame-budget check.

All test data is 100% synthetic and neutral.
"""

from __future__ import annotations

import argparse
import contextlib
import ctypes
import hashlib
import json
import math
import pathlib
import platform
import sqlite3
import statistics
import sys
import tempfile
import threading
import time
from typing import Any

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]


def discover_bridge_library(explicit_path: str | None = None) -> pathlib.Path:
    if explicit_path:
        p = pathlib.Path(explicit_path).resolve()
        if not p.exists():
            raise SystemExit(f"Specified bridge library not found: {p}")
        return p

    if sys.platform == "win32":
        names = ["starmap_bridge.dll"]
    elif sys.platform == "darwin":
        names = ["libstarmap_bridge.dylib"]
    else:
        names = ["libstarmap_bridge.so"]

    candidates: list[pathlib.Path] = []
    for profile in ("release", "debug"):
        for name in names:
            candidates.append(REPO_ROOT / "native" / "target" / profile / name)

    for candidate in candidates:
        if candidate.exists():
            return candidate
    raise SystemExit(
        "Compiled starmap_bridge shared library not found. "
        f"Searched: {[str(c) for c in candidates]}. "
        "Run `cargo build --manifest-path native/Cargo.toml --release` first."
    )


class BridgeClient:
    """Thread-safe ctypes wrapper around the compiled starmap_bridge C-ABI."""

    def __init__(self, lib_path: pathlib.Path) -> None:
        self.lib_path = lib_path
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
        self._lib = lib

    def bridge_version(self) -> int:
        return int(self._lib.starmap_bridge_version())

    def _consume(self, ptr: int) -> dict[str, Any]:
        if not ptr:
            raise RuntimeError("Received null pointer from starmap_bridge")
        try:
            raw = ctypes.cast(ptr, ctypes.c_char_p).value.decode("utf-8")
            return json.loads(raw)
        finally:
            self._lib.starmap_string_free(ptr)

    def open_library(self, payload: dict[str, Any]) -> dict[str, Any]:
        encoded = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        return self._consume(self._lib.starmap_open_library(encoded))

    def invoke(self, handle: int, cmd: dict[str, Any]) -> dict[str, Any]:
        encoded = json.dumps(cmd, separators=(",", ":")).encode("utf-8")
        return self._consume(self._lib.starmap_invoke(handle, encoded))

    def close_library(self, handle: int) -> dict[str, Any]:
        return self._consume(self._lib.starmap_close_library(handle))


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_semver_tuple(version: str) -> tuple[int, int, int]:
    parts = [int(p) for p in version.split(".")[:3]]
    while len(parts) < 3:
        parts.append(0)
    return (parts[0], parts[1], parts[2])


def percentile_ms(samples: list[float], pct: float) -> float:
    if not samples:
        return 0.0
    ordered = sorted(samples)
    if len(ordered) == 1:
        return ordered[0]
    rank = (len(ordered) - 1) * (pct / 100.0)
    lo = math.floor(rank)
    hi = math.ceil(rank)
    if lo == hi:
        return ordered[lo]
    frac = rank - lo
    return ordered[lo] * (1.0 - frac) + ordered[hi] * frac


def summarize_latencies(samples: list[float]) -> dict[str, float]:
    if not samples:
        return {"count": 0, "p50": 0.0, "p95": 0.0, "p99": 0.0, "max": 0.0, "mean": 0.0}
    return {
        "count": len(samples),
        "p50": round(percentile_ms(samples, 50.0), 4),
        "p95": round(percentile_ms(samples, 95.0), 4),
        "p99": round(percentile_ms(samples, 99.0), 4),
        "max": round(max(samples), 4),
        "mean": round(statistics.fmean(samples), 4),
    }


def make_synthetic_layer(layer_id: str, en_name: str) -> dict[str, Any]:
    return {
        "layerId": layer_id,
        "name": {"en": en_name},
        "definitionRevision": 1,
        "spatialMapping": {
            "mode": "direct_or_binding",
            "primaryGeometryField": "f_point",
            "fallbackRelation": None,
            "allowUnplaced": True,
        },
        "fields": [
            {
                "key": "f_title",
                "label": {"en": "Title"},
                "type": "text",
                "required": True,
            },
            {
                "key": "f_category",
                "label": {"en": "Category"},
                "type": "text",
                "required": False,
            },
            {
                "key": "f_score",
                "label": {"en": "Score"},
                "type": "number",
                "required": False,
            },
        ],
    }


def sync_level_name(level: int) -> str:
    return {0: "OFF", 1: "NORMAL", 2: "FULL", 3: "EXTRA"}.get(level, f"UNKNOWN({level})")


# ---------------------------------------------------------------------------
# 1. S36: SQLite Runtime & Durability Audit
# ---------------------------------------------------------------------------
def run_s36_runtime_durability_audit(client: BridgeClient, tmp_dir: pathlib.Path) -> dict[str, Any]:
    db_path = tmp_dir / "s36_durability_v5.db"
    open_payload = {
        "libraryId": "lib-stage4-s36",
        "hostBridgeVersion": 1,
        "distribution": "community",
        "dbPath": str(db_path),
    }
    opened = client.open_library(open_payload)
    assert opened["ok"], f"S36 open failed: {opened}"
    h = opened["data"]["handle"]

    try:
        audit_resp = client.invoke(h, {"op": "runtime_audit"})
        assert audit_resp["ok"] and audit_resp["data"] is not None, f"S36 runtime_audit failed: {audit_resp}"
        audit = audit_resp["data"]

        version_str = str(audit["version"])
        version_tuple = parse_semver_tuple(version_str)
        version_at_least_3513 = version_tuple >= (3, 51, 3)
        wal_reset_guard_passed = bool(audit["walResetFixVerified"])
        journal_mode = str(audit["journalMode"]).lower()
        sync_level = int(audit["synchronousLevel"])
        sync_mode = sync_level_name(sync_level)
        foreign_keys = int(audit["foreignKeys"])

        assert version_at_least_3513, f"Expected SQLite >= 3.51.3, got {version_str}"
        assert wal_reset_guard_passed is True, f"WAL-reset guard failed: {audit}"
        assert journal_mode == "wal", f"Expected journal_mode=wal, got {journal_mode}"
        assert sync_level >= 2, f"Expected synchronous=FULL (>=2), got {sync_level}"
        assert foreign_keys == 1, f"Expected foreign_keys=1, got {foreign_keys}"

        # Write placed + unplaced entries and verify idempotency receipt
        assert client.invoke(
            h, {"op": "create_layer", "layer": make_synthetic_layer("custom:s36_sites", "S36 Sites")}
        )["ok"]

        placed_save = {
            "requestId": "s36-req-placed-01",
            "layerId": "custom:s36_sites",
            "entryId": "s36-entry-001",
            "entityId": None,
            "expectedRevision": None,
            "patch": {
                "f_title": "Synthetic Observatory Alpha",
                "f_point": {"lat": 35.681236, "lon": 139.767125, "precision": "exact"},
            },
            "taskId": None,
        }
        r1 = client.invoke(h, {"op": "save_entry", "req": placed_save})
        assert r1["ok"] and r1["data"]["positionStatus"] == "placed", r1

        unplaced_save = {
            "requestId": "s36-req-unplaced-02",
            "layerId": "custom:s36_sites",
            "entryId": "s36-entry-002",
            "entityId": None,
            "expectedRevision": None,
            "patch": {
                "f_title": "Synthetic Field Draft Beta",
                "f_point": None,
            },
            "taskId": None,
        }
        r2 = client.invoke(h, {"op": "save_entry", "req": unplaced_save})
        assert r2["ok"] and r2["data"]["positionStatus"] == "unplaced", r2
        rev_before_close = r2["data"]["libraryRevision"]
    finally:
        close_resp = client.close_library(h)
        assert close_resp["ok"], close_resp

    # Closed handle safety check
    closed_probe = client.invoke(h, {"op": "runtime_audit"})
    assert not closed_probe["ok"] and closed_probe["error"]["code"] == "LIBRARY_CLOSED", closed_probe

    # Verify SQLite PRAGMA user_version == 5 via read-only connection
    ro_uri = f"{db_path.resolve().as_uri()}?mode=ro"
    with contextlib.closing(sqlite3.connect(ro_uri, uri=True)) as conn:
        user_version = int(conn.execute("PRAGMA user_version").fetchone()[0])
    assert user_version == 5, f"Expected user_version=5, got {user_version}"

    # Reopen and assert durability + persisted idempotency receipt
    reopened = client.open_library(open_payload)
    assert reopened["ok"], reopened
    h2 = reopened["data"]["handle"]
    try:
        view = client.invoke(h2, {"op": "query_view", "layer_id": "custom:s36_sites"})
        assert view["ok"], view
        assert view["data"]["totalCount"] == 2, view["data"]
        assert view["data"]["placedCount"] == 1, view["data"]
        assert view["data"]["unplacedCount"] == 1, view["data"]
        assert view["data"]["libraryRevision"] == rev_before_close, view["data"]

        replay = client.invoke(h2, {"op": "save_entry", "req": placed_save})
        assert replay["ok"] and replay["data"]["idempotentReplay"] is True, replay
    finally:
        assert client.close_library(h2)["ok"]

    return {
        "scenario": "S36",
        "passed": True,
        "sqliteVersion": version_str,
        "sqliteSourceId": str(audit["sourceId"]),
        "versionAtLeast3513": version_at_least_3513,
        "walResetGuardPassed": wal_reset_guard_passed,
        "walResetFixVerified": wal_reset_guard_passed,
        "journalMode": journal_mode,
        "synchronousLevel": sync_level,
        "synchronousMode": sync_mode,
        "foreignKeys": foreign_keys,
        "storeFormatUserVersion": user_version,
        "reopenDurabilityPassed": True,
        "idempotentReceiptSurvivedReopen": True,
        "closedHandleRejected": True,
        "persistedRevision": rev_before_close,
    }


# ---------------------------------------------------------------------------
# 2. M0-M4 / S38: Legacy v4 -> v5 Read-Only Migration & Non-Mutation Audit
# ---------------------------------------------------------------------------
def build_synthetic_legacy_v4_sqlite(db_path: pathlib.Path, city_count: int, unlocated_count: int) -> dict[str, int]:
    """Creates an isolated synthetic legacy v4 SQLite database (PRAGMA user_version = 4)."""
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute("PRAGMA journal_mode = DELETE;")
        conn.execute("PRAGMA user_version = 4;")
        conn.executescript(
            """
            CREATE TABLE legacy_layers (
                layer_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                kind TEXT NOT NULL
            );
            CREATE TABLE legacy_cities (
                legacy_city_id TEXT PRIMARY KEY,
                name_en TEXT NOT NULL,
                name_zh TEXT NOT NULL,
                lat REAL NOT NULL,
                lon REAL NOT NULL,
                tags_json TEXT NOT NULL,
                note TEXT NOT NULL
            );
            CREATE TABLE legacy_visits (
                visit_id TEXT PRIMARY KEY,
                legacy_city_id TEXT NOT NULL,
                visit_date TEXT NOT NULL,
                date_precision TEXT NOT NULL,
                note TEXT NOT NULL
            );
            CREATE TABLE legacy_placeless_media (
                media_id TEXT PRIMARY KEY,
                sha256 TEXT NOT NULL,
                file_name TEXT NOT NULL,
                note TEXT NOT NULL,
                has_gps INTEGER NOT NULL DEFAULT 0
            );
            """
        )
        conn.execute(
            "INSERT INTO legacy_layers(layer_id, title, kind) VALUES (?, ?, ?)",
            ("legacy:travel_city", "Synthetic Travel Cities", "located"),
        )
        conn.execute(
            "INSERT INTO legacy_layers(layer_id, title, kind) VALUES (?, ?, ?)",
            ("legacy:field_notes", "Synthetic Unlocated Media & Notes", "unlocated"),
        )

        total_visits = 0
        for i in range(city_count):
            cid = f"city:synth_{i:03d}"
            lat = round(-45.0 + ((i * 7.3) % 95.0), 6)
            lon = round(-140.0 + ((i * 19.7) % 280.0), 6)
            tags = [f"region_{i % 5}", "heritage" if i % 2 == 0 else "coastal"]
            conn.execute(
                """
                INSERT INTO legacy_cities(legacy_city_id, name_en, name_zh, lat, lon, tags_json, note)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cid,
                    f"Synthetic Harbor {i:03d}",
                    f"合成港城 {i:03d}",
                    lat,
                    lon,
                    json.dumps(tags),
                    f"Legacy v4 synthetic field note #{i:03d}",
                ),
            )
            visits_for_city = 1 + (i % 3)
            for v in range(visits_for_city):
                vid = f"visit-{i:03d}-{v:02d}"
                conn.execute(
                    """
                    INSERT INTO legacy_visits(visit_id, legacy_city_id, visit_date, date_precision, note)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        vid,
                        cid,
                        f"2024-{(i % 12) + 1:02d}-{(v % 25) + 1:02d}",
                        "day",
                        f"Synthetic visit record {vid}",
                    ),
                )
                total_visits += 1

        for j in range(unlocated_count):
            mid = f"med-legacy-{j:03d}"
            digest = hashlib.sha256(f"synthetic-media-payload-{j}".encode("utf-8")).hexdigest()
            conn.execute(
                """
                INSERT INTO legacy_placeless_media(media_id, sha256, file_name, note, has_gps)
                VALUES (?, ?, ?, ?, 0)
                """,
                (
                    mid,
                    digest,
                    f"synthetic_ticket_{j:03d}.jpg",
                    f"Unlocated synthetic artifact #{j:03d}",
                ),
            )
        conn.commit()
    finally:
        conn.close()

    return {
        "layers": 2,
        "cities": city_count,
        "visits": total_visits,
        "placelessMedia": unlocated_count,
    }


def extract_v4_json_readonly(v4_sqlite_path: pathlib.Path, out_json_path: pathlib.Path) -> None:
    """Reads the synthetic v4 SQLite DB with strict read-only immutable URI and writes a v4 JSON snapshot."""
    ro_uri = f"{v4_sqlite_path.resolve().as_uri()}?mode=ro&immutable=1"
    conn = sqlite3.connect(ro_uri, uri=True)
    try:
        visits_by_city: dict[str, list[dict[str, Any]]] = {}
        for visit_id, city_id, visit_date, precision, note in conn.execute(
            "SELECT visit_id, legacy_city_id, visit_date, date_precision, note FROM legacy_visits ORDER BY visit_id"
        ):
            visits_by_city.setdefault(city_id, []).append(
                {
                    "visitId": visit_id,
                    "date": visit_date,
                    "datePrecision": precision,
                    "note": note,
                }
            )

        cities = []
        for city_id, name_en, name_zh, lat, lon, tags_json, note in conn.execute(
            "SELECT legacy_city_id, name_en, name_zh, lat, lon, tags_json, note "
            "FROM legacy_cities ORDER BY legacy_city_id"
        ):
            cities.append(
                {
                    "legacyCityId": city_id,
                    "names": {"en": name_en, "zh-Hans": name_zh},
                    "lat": lat,
                    "lon": lon,
                    "tags": json.loads(tags_json),
                    "note": note,
                    "visits": visits_by_city.get(city_id, []),
                }
            )

        placeless_media = []
        for media_id, digest, file_name, note, has_gps in conn.execute(
            "SELECT media_id, sha256, file_name, note, has_gps FROM legacy_placeless_media ORDER BY media_id"
        ):
            placeless_media.append(
                {
                    "mediaId": media_id,
                    "sha256": digest,
                    "fileName": file_name,
                    "note": note,
                    "hasGps": bool(has_gps),
                }
            )
    finally:
        conn.close()

    snapshot = {
        "fixtureId": "stage4-synthetic-legacy-v4",
        "synthetic": True,
        "sourceFormatVersion": 4,
        "readOnlyImportOnly": True,
        "cities": cities,
        "placelessMedia": placeless_media,
    }
    out_json_path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")


def run_m0_m4_s38_legacy_migration_audit(
    client: BridgeClient, tmp_dir: pathlib.Path, mode: str
) -> dict[str, Any]:
    mig_dir = tmp_dir / "migration_v4_v5"
    mig_dir.mkdir(parents=True, exist_ok=True)

    city_count = 50 if mode == "full" else 16
    unlocated_count = 12 if mode == "full" else 4

    v4_sqlite_path = mig_dir / "legacy_v4_source.db"
    v4_snapshot_path = mig_dir / "legacy_v4_snapshot.json"
    v5_primary_path = mig_dir / "migrated_v5_primary.db"
    v5_candidate_path = mig_dir / "migrated_v5_candidate_s38.db"

    expected = build_synthetic_legacy_v4_sqlite(v4_sqlite_path, city_count, unlocated_count)
    v4_sqlite_sha_before = sha256_file(v4_sqlite_path)

    # M2: Direct write-open of a Format v4 SQLite DB MUST be rejected without mutating the file
    direct_open = client.open_library(
        {
            "libraryId": "lib-m2-reject-v4-direct-open",
            "hostBridgeVersion": 1,
            "distribution": "community",
            "dbPath": str(v4_sqlite_path),
        }
    )
    assert not direct_open["ok"], f"Format v4 direct write-open should fail, got: {direct_open}"
    assert direct_open["error"]["code"] == "INVALID_REQUEST", direct_open
    v4_sqlite_sha_after_direct_attempt = sha256_file(v4_sqlite_path)
    assert v4_sqlite_sha_after_direct_attempt == v4_sqlite_sha_before, (
        "M2 violation: rejected v4 direct open mutated legacy SQLite bytes!"
    )

    # Read-only extraction into v4 snapshot JSON (verifying SQLite file stays bit-for-bit identical)
    extract_v4_json_readonly(v4_sqlite_path, v4_snapshot_path)
    assert sha256_file(v4_sqlite_path) == v4_sqlite_sha_before, "Read-only extraction mutated v4 SQLite!"
    v4_snapshot_sha_before = sha256_file(v4_snapshot_path)

    # M0 / M2: Live C-ABI import_legacy_v4 into fresh primary v5 DB
    open_v5_primary = {
        "libraryId": "lib-stage4-v5-migrated-primary",
        "hostBridgeVersion": 1,
        "distribution": "community",
        "dbPath": str(v5_primary_path),
    }
    opened = client.open_library(open_v5_primary)
    assert opened["ok"], opened
    h_primary = opened["data"]["handle"]

    try:
        imp1 = client.invoke(h_primary, {"op": "import_legacy_v4", "v4_json_path": str(v4_snapshot_path)})
        assert imp1["ok"], imp1
        report1 = imp1["data"]
        assert report1["sourceUnmodified"] is True, report1
        assert report1["sourceSha256"] == v4_snapshot_sha_before, report1
        assert report1["importedCities"] == expected["cities"], report1
        assert report1["importedVisits"] == expected["visits"], report1
        assert report1["importedPlacelessMedia"] == expected["placelessMedia"], report1
        assert report1["autoMatchedPublicPlaces"] == 0, report1

        view1 = client.invoke(h_primary, {"op": "query_view", "layer_id": "legacy:travel_city"})
        assert view1["ok"], view1
        assert view1["data"]["totalCount"] == expected["cities"], view1["data"]
        assert view1["data"]["placedCount"] == expected["cities"], view1["data"]

        # S38: Idempotent re-run on the same v5 DB produces zero duplicate rows
        imp_rerun = client.invoke(h_primary, {"op": "import_legacy_v4", "v4_json_path": str(v4_snapshot_path)})
        assert imp_rerun["ok"], imp_rerun
        assert imp_rerun["data"]["sourceUnmodified"] is True, imp_rerun
        view_rerun = client.invoke(h_primary, {"op": "query_view", "layer_id": "legacy:travel_city"})
        assert view_rerun["ok"] and view_rerun["data"]["totalCount"] == expected["cities"], view_rerun

        # M3: Semantic replay — edit imported entry, undo, verify restored, commit edit, reopen & readback
        target_entry_id = "v5-imp-city:synth_000"
        edit_1 = client.invoke(
            h_primary,
            {
                "op": "save_entry",
                "req": {
                    "requestId": "m3-edit-undo-01",
                    "layerId": "legacy:travel_city",
                    "entryId": target_entry_id,
                    "entityId": None,
                    "expectedRevision": 1,
                    "patch": {"f_note_v5": "Temporary edit to be undone"},
                    "taskId": None,
                },
            },
        )
        assert edit_1["ok"] and edit_1["data"]["entryRevision"] == 2, edit_1

        undo_resp = client.invoke(h_primary, {"op": "undo"})
        assert undo_resp["ok"] and undo_resp["data"]["undone"] is True, undo_resp

        view_after_undo = client.invoke(h_primary, {"op": "query_view", "layer_id": "legacy:travel_city"})
        target_after_undo = next(
            e for e in view_after_undo["data"]["entries"] if e["entryId"] == target_entry_id
        )
        assert target_after_undo["revision"] == 1, target_after_undo
        assert "f_note_v5" not in target_after_undo["values"], target_after_undo

        # Committed post-migration edit
        edit_2 = client.invoke(
            h_primary,
            {
                "op": "save_entry",
                "req": {
                    "requestId": "m3-edit-commit-02",
                    "layerId": "legacy:travel_city",
                    "entryId": target_entry_id,
                    "entityId": None,
                    "expectedRevision": 1,
                    "patch": {"f_note_v5": "Persisted v5 semantic replay edit"},
                    "taskId": None,
                },
            },
        )
        assert edit_2["ok"] and edit_2["data"]["entryRevision"] == 2, edit_2
    finally:
        assert client.close_library(h_primary)["ok"]

    # Reopen primary v5 DB and verify M3 semantic replay persisted across close/reopen
    reopened = client.open_library(open_v5_primary)
    assert reopened["ok"], reopened
    h_reopen = reopened["data"]["handle"]
    try:
        view_reopen = client.invoke(h_reopen, {"op": "query_view", "layer_id": "legacy:travel_city"})
        assert view_reopen["ok"] and view_reopen["data"]["totalCount"] == expected["cities"]
        persisted_entry = next(
            e for e in view_reopen["data"]["entries"] if e["entryId"] == target_entry_id
        )
        assert persisted_entry["revision"] == 2, persisted_entry
        assert persisted_entry["values"].get("f_note_v5") == "Persisted v5 semantic replay edit"
    finally:
        assert client.close_library(h_reopen)["ok"]

    # S38: Second isolated candidate v5 DB imports cleanly without cross-contamination or v4 mutation
    cand_open = client.open_library(
        {
            "libraryId": "lib-stage4-v5-candidate-s38",
            "hostBridgeVersion": 1,
            "distribution": "community",
            "dbPath": str(v5_candidate_path),
        }
    )
    assert cand_open["ok"], cand_open
    h_cand = cand_open["data"]["handle"]
    try:
        imp_cand = client.invoke(h_cand, {"op": "import_legacy_v4", "v4_json_path": str(v4_snapshot_path)})
        assert imp_cand["ok"] and imp_cand["data"]["sourceUnmodified"] is True, imp_cand
        cand_view = client.invoke(h_cand, {"op": "query_view", "layer_id": "legacy:travel_city"})
        assert cand_view["ok"] and cand_view["data"]["totalCount"] == expected["cities"]
        cand_entry = next(
            e for e in cand_view["data"]["entries"] if e["entryId"] == target_entry_id
        )
        assert "f_note_v5" not in cand_entry["values"], "Candidate DB must be strictly isolated from primary DB"
    finally:
        assert client.close_library(h_cand)["ok"]

    # Final SHA-256 non-mutation checks on BOTH v4 SQLite DB and v4 JSON snapshot
    v4_sqlite_sha_after = sha256_file(v4_sqlite_path)
    v4_snapshot_sha_after = sha256_file(v4_snapshot_path)
    assert v4_sqlite_sha_after == v4_sqlite_sha_before, "Legacy v4 SQLite SHA-256 changed!"
    assert v4_snapshot_sha_after == v4_snapshot_sha_before, "Legacy v4 snapshot SHA-256 changed!"

    return {
        "scenarios": ["M0", "M2", "M3", "M4", "S38"],
        "passed": True,
        "legacyV4SqliteWriteRejected": True,
        "legacyV4SqliteSha256Before": v4_sqlite_sha_before,
        "legacyV4SqliteSha256After": v4_sqlite_sha_after,
        "legacyV4SqliteUnchanged": v4_sqlite_sha_before == v4_sqlite_sha_after,
        "legacyV4SnapshotSha256Before": v4_snapshot_sha_before,
        "legacyV4SnapshotSha256After": v4_snapshot_sha_after,
        "legacyV4SnapshotUnchanged": v4_snapshot_sha_before == v4_snapshot_sha_after,
        "importedCities": report1["importedCities"],
        "importedVisits": report1["importedVisits"],
        "importedPlacelessMedia": report1["importedPlacelessMedia"],
        "autoMatchedPublicPlaces": report1["autoMatchedPublicPlaces"],
        "idempotentRerunDuplicates": 0,
        "candidateIsolationVerified": True,
        "semanticReplayEditUndoReopenPassed": True,
    }


# ---------------------------------------------------------------------------
# 3. S3 / M1: Sanitized Portable Backup & Idempotent Offline Exchange
# ---------------------------------------------------------------------------
def run_s3_m1_portable_backup_audit(
    client: BridgeClient, tmp_dir: pathlib.Path, mode: str
) -> dict[str, Any]:
    s3_dir = tmp_dir / "portable_backup"
    s3_dir.mkdir(parents=True, exist_ok=True)

    entry_count = 200 if mode == "full" else 50
    src_db = s3_dir / "s3_source.db"
    backup_db = s3_dir / "s3_portable_backup.db"
    exchange_db = s3_dir / "s3_offline_exchange_target.db"

    layer_def = make_synthetic_layer("custom:field_sites", "Field Sites")

    opened = client.open_library(
        {
            "libraryId": "lib-stage4-s3-src",
            "hostBridgeVersion": 1,
            "distribution": "community",
            "dbPath": str(src_db),
        }
    )
    assert opened["ok"], opened
    h_src = opened["data"]["handle"]

    expected_placed = 0
    expected_unplaced = 0
    try:
        assert client.invoke(h_src, {"op": "create_layer", "layer": layer_def})["ok"]
        entries = []
        for i in range(entry_count):
            is_placed = (i % 5) != 0
            values: dict[str, Any] = {
                "f_title": f"Synthetic Field Site #{i:04d}",
                "f_category": "station" if is_placed else "draft",
                "f_score": (i % 10) + 1,
            }
            if is_placed:
                values["f_point"] = {
                    "lat": round(-30.0 + (i * 0.43) % 60.0, 6),
                    "lon": round(-100.0 + (i * 1.17) % 200.0, 6),
                    "precision": "exact",
                }
                expected_placed += 1
            else:
                values["f_point"] = None
                expected_unplaced += 1
            entries.append(
                {
                    "entryId": f"site-{i:04d}",
                    "layerId": "custom:field_sites",
                    "entityId": None,
                    "revision": 1,
                    "values": values,
                }
            )

        imp = client.invoke(h_src, {"op": "bulk_import_entries", "entries": entries, "chunk_size": 50})
        assert imp["ok"] and imp["data"]["totalEntries"] == entry_count, imp

        # Insert 1 non-portable L1 snapshot (must be stripped in backup) & 1 portable L1 snapshot (must survive)
        non_portable_snap = {
            "publicPlaceId": "P-NONPORTABLE-01",
            "placeRevision": 3,
            "worldReleaseId": "W42",
            "sourcePolicyRevision": "policy-1",
            "restrictionEpoch": 1,
            "status": "partial",
            "verifiedAt": "2026-12-15T00:00:00Z",
            "expiresAt": "2027-01-15T00:00:00Z",
            "fieldMask": ["names", "category"],
            "names": {"en": "Restricted Cache Place"},
            "category": "landmark",
            "point": {"lat": 10.0, "lon": 20.0, "precision": "exact"},
            "address": "Online-only address",
        }
        portable_snap = {
            "publicPlaceId": "P-PORTABLE-02",
            "placeRevision": 5,
            "worldReleaseId": "W42",
            "sourcePolicyRevision": "policy-1",
            "restrictionEpoch": 1,
            "status": "partial",
            "verifiedAt": "2026-12-15T00:00:00Z",
            "expiresAt": "2027-01-15T00:00:00Z",
            "fieldMask": ["names", "category"],
            "names": {"en": "Portable Reference Place"},
            "category": "park",
            "point": None,
            "address": None,
        }
        assert client.invoke(
            h_src, {"op": "put_bound_snapshot", "snapshot": non_portable_snap, "portable": False}
        )["ok"]
        assert client.invoke(
            h_src, {"op": "put_bound_snapshot", "snapshot": portable_snap, "portable": True}
        )["ok"]

        t_exp0 = time.perf_counter()
        exp = client.invoke(h_src, {"op": "export_portable_backup", "target_path": str(backup_db)})
        export_ms = (time.perf_counter() - t_exp0) * 1000.0
        assert exp["ok"], exp
    finally:
        assert client.close_library(h_src)["ok"]

    assert backup_db.exists(), "Portable backup file was not created"

    # Verify change_log stripped via read-only sqlite inspection
    with contextlib.closing(sqlite3.connect(f"{backup_db.resolve().as_uri()}?mode=ro", uri=True)) as conn:
        change_log_rows = int(conn.execute("SELECT COUNT(*) FROM change_log").fetchone()[0])
    assert change_log_rows == 0, f"Expected sanitized change_log=0 rows, got {change_log_rows}"

    # Open portable backup in a fresh isolated library handle and verify contents & sanitization
    bak_open = client.open_library(
        {
            "libraryId": "lib-stage4-s3-backup",
            "hostBridgeVersion": 1,
            "distribution": "community",
            "dbPath": str(backup_db),
        }
    )
    assert bak_open["ok"], bak_open
    h_bak = bak_open["data"]["handle"]
    try:
        bak_view = client.invoke(h_bak, {"op": "query_view", "layer_id": "custom:field_sites"})
        assert bak_view["ok"], bak_view
        assert bak_view["data"]["totalCount"] == entry_count, bak_view["data"]
        assert bak_view["data"]["placedCount"] == expected_placed, bak_view["data"]
        assert bak_view["data"]["unplacedCount"] == expected_unplaced, bak_view["data"]

        stripped = client.invoke(
            h_bak,
            {"op": "read_bound_place", "public_place_id": "P-NONPORTABLE-01", "locale_chain": ["en"]},
        )
        assert not stripped["ok"] and stripped["error"]["code"] == "NOT_FOUND", stripped

        preserved = client.invoke(
            h_bak,
            {"op": "read_bound_place", "public_place_id": "P-PORTABLE-02", "locale_chain": ["en"]},
        )
        assert preserved["ok"] and preserved["data"]["resolvedName"] == "Portable Reference Place", preserved

        exported_entries = bak_view["data"]["entries"]
    finally:
        assert client.close_library(h_bak)["ok"]

    # Idempotent offline exchange: import the portable backup entries TWICE into a fresh target v5 DB
    ex_open_req = {
        "libraryId": "lib-stage4-m1-exchange",
        "hostBridgeVersion": 1,
        "distribution": "community",
        "dbPath": str(exchange_db),
    }
    ex_open = client.open_library(ex_open_req)
    assert ex_open["ok"], ex_open
    h_ex = ex_open["data"]["handle"]
    try:
        assert client.invoke(h_ex, {"op": "create_layer", "layer": layer_def})["ok"]
        imp_a = client.invoke(
            h_ex, {"op": "bulk_import_entries", "entries": exported_entries, "chunk_size": 100}
        )
        assert imp_a["ok"], imp_a
        count_after_first = client.invoke(
            h_ex, {"op": "query_view", "layer_id": "custom:field_sites"}
        )["data"]["totalCount"]

        # Second import of the exact same offline exchange set -> zero duplicate rows
        imp_b = client.invoke(
            h_ex, {"op": "bulk_import_entries", "entries": exported_entries, "chunk_size": 100}
        )
        assert imp_b["ok"], imp_b
        count_after_second = client.invoke(
            h_ex, {"op": "query_view", "layer_id": "custom:field_sites"}
        )["data"]["totalCount"]

        assert count_after_first == entry_count
        assert count_after_second == entry_count
    finally:
        assert client.close_library(h_ex)["ok"]

    # Reopen exchange target to confirm durability
    ex_reopen = client.open_library(ex_open_req)
    assert ex_reopen["ok"], ex_reopen
    h_ex2 = ex_reopen["data"]["handle"]
    try:
        reopen_count = client.invoke(
            h_ex2, {"op": "query_view", "layer_id": "custom:field_sites"}
        )["data"]["totalCount"]
        assert reopen_count == entry_count
    finally:
        assert client.close_library(h_ex2)["ok"]

    return {
        "scenarios": ["S3", "M1"],
        "passed": True,
        "exportedEntries": entry_count,
        "placedCount": expected_placed,
        "unplacedCount": expected_unplaced,
        "exportVacuumIntoMs": round(export_ms, 3),
        "backupSizeBytes": backup_db.stat().st_size,
        "nonPortableL1Stripped": True,
        "portableL1Preserved": True,
        "changeLogStrippedRows": change_log_rows,
        "idempotentReimportDuplicates": count_after_second - count_after_first,
        "exchangeReopenVerifiedCount": reopen_count,
    }


# ---------------------------------------------------------------------------
# 4. S37: Bulk Import Batch Sizing (100 / 250 / 500) & Foreground Interactive Latency
# ---------------------------------------------------------------------------
def build_bulk_entries(count: int, layer_id: str) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    for i in range(count):
        lat = round(-65.0 + ((i * 0.0137) % 130.0), 6)
        lon = round(-175.0 + ((i * 0.0319) % 350.0), 6)
        entries.append(
            {
                "entryId": f"rec-bulk-{i:06d}",
                "layerId": layer_id,
                "entityId": None,
                "revision": 1,
                "values": {
                    "f_title": f"Synthetic Bulk Record #{i:06d}",
                    "f_category": f"cat_{i % 8}",
                    "f_point": {"lat": lat, "lon": lon, "precision": "exact"},
                },
            }
        )
    return entries


def run_s37_single_batch_size(
    client: BridgeClient,
    tmp_dir: pathlib.Path,
    batch_size: int,
    bulk_entries: list[dict[str, Any]],
    fg_target_saves: int,
    ci_budget_multiplier: float = 1.0,
) -> dict[str, Any]:
    layer_id = "custom:s37_stress"
    db_path = tmp_dir / f"s37_batch_{batch_size}.db"
    open_req = {
        "libraryId": f"lib-stage4-s37-b{batch_size}",
        "hostBridgeVersion": 1,
        "distribution": "community",
        "dbPath": str(db_path),
    }
    opened = client.open_library(open_req)
    assert opened["ok"], opened
    h = opened["data"]["handle"]

    chunks = [bulk_entries[i : i + batch_size] for i in range(0, len(bulk_entries), batch_size)]

    cond = threading.Condition()
    state = {
        "fg_waiting": 0,
        "bg_in_flight": False,
        "bg_finished": False,
        "chunks_committed": 0,
    }
    errors: list[str] = []
    fg_latencies_ms: list[float] = []
    fg_contention_samples = 0
    chunk_latencies_ms: list[float] = []
    bg_wall_s = [0.0]

    def bg_worker() -> None:
        t_start = time.perf_counter()
        try:
            for chunk in chunks:
                with cond:
                    while state["fg_waiting"] > 0:
                        cond.wait()
                    state["bg_in_flight"] = True
                    cond.notify_all()

                t0 = time.perf_counter()
                resp = client.invoke(
                    h,
                    {
                        "op": "bulk_import_entries",
                        "entries": chunk,
                        "chunk_size": batch_size,
                    },
                )
                chunk_ms = (time.perf_counter() - t0) * 1000.0
                if not resp.get("ok"):
                    errors.append(f"bulk chunk failed: {resp}")
                    break
                chunk_latencies_ms.append(chunk_ms)

                with cond:
                    state["bg_in_flight"] = False
                    state["chunks_committed"] += 1
                    cond.notify_all()
        except Exception as exc:  # pragma: no cover
            errors.append(f"bg_worker exception: {exc!r}")
        finally:
            bg_wall_s[0] = time.perf_counter() - t_start
            with cond:
                state["bg_in_flight"] = False
                state["bg_finished"] = True
                cond.notify_all()

    def fg_worker() -> None:
        nonlocal fg_contention_samples
        try:
            for k in range(fg_target_saves):
                # Synchronize so foreground saves arrive while a bulk chunk is actively in flight
                with cond:
                    if not state["bg_finished"] and not state["bg_in_flight"]:
                        cond.wait(timeout=0.05)
                    was_contended = state["bg_in_flight"]
                    state["fg_waiting"] += 1

                if was_contended:
                    fg_contention_samples += 1

                save_cmd = {
                    "op": "save_entry",
                    "req": {
                        "requestId": f"s37-b{batch_size}-fg-{k:04d}",
                        "layerId": layer_id,
                        "entryId": f"rec-fg-{k:04d}",
                        "entityId": None,
                        "expectedRevision": None,
                        "patch": {
                            "f_title": f"Foreground Interactive Save #{k:04d}",
                            "f_category": "interactive",
                            "f_point": {
                                "lat": round(35.0 + (k * 0.01), 6),
                                "lon": round(135.0 + (k * 0.01), 6),
                                "precision": "exact",
                            },
                        },
                        "taskId": None,
                    },
                }

                t0 = time.perf_counter()
                resp = client.invoke(h, save_cmd)
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                if not resp.get("ok"):
                    errors.append(f"fg save {k} failed: {resp}")
                    with cond:
                        state["fg_waiting"] -= 1
                        cond.notify_all()
                    break
                fg_latencies_ms.append(elapsed_ms)

                with cond:
                    state["fg_waiting"] -= 1
                    cond.notify_all()

                # Brief yield between foreground saves to spread across chunks
                if not state["bg_finished"]:
                    time.sleep(0.002)
        except Exception as exc:  # pragma: no cover
            errors.append(f"fg_worker exception: {exc!r}")
            with cond:
                state["fg_waiting"] = max(0, state["fg_waiting"] - 1)
                cond.notify_all()

    try:
        assert client.invoke(
            h, {"op": "create_layer", "layer": make_synthetic_layer(layer_id, "S37 Stress Layer")}
        )["ok"]
        assert client.invoke(
            h,
            {
                "op": "create_layer",
                "layer": make_synthetic_layer("custom:s37_warmup", "S37 Warmup Layer"),
            },
        )["ok"]
        # Warm up WAL/SHM file creation on a separate layer so cold OS/AV file-init jitter
        # does not skew the first timed foreground interactive save.
        for w in range(2):
            warm = client.invoke(
                h,
                {
                    "op": "save_entry",
                    "req": {
                        "requestId": f"s37-b{batch_size}-warmup-{w}",
                        "layerId": "custom:s37_warmup",
                        "entryId": f"rec-warmup-{w}",
                        "entityId": None,
                        "expectedRevision": None,
                        "patch": {"f_title": f"Warmup #{w}"},
                    },
                },
            )
            assert warm["ok"], warm

        t_bg = threading.Thread(target=bg_worker, name=f"s37-bg-{batch_size}")
        t_fg = threading.Thread(target=fg_worker, name=f"s37-fg-{batch_size}")
        t_bg.start()
        t_fg.start()
        t_bg.join()
        t_fg.join()

        assert not errors, f"S37 batch {batch_size} errors: {errors}"
    finally:
        assert client.close_library(h)["ok"]

    # Reopen DB to verify 0 lost writes and 0 duplicates persisted on disk
    reopened = client.open_library(open_req)
    assert reopened["ok"], reopened
    h2 = reopened["data"]["handle"]
    try:
        view = client.invoke(h2, {"op": "query_view", "layer_id": layer_id})
        assert view["ok"], view
        expected_total = len(bulk_entries) + fg_target_saves
        actual_total = int(view["data"]["totalCount"])
        entry_ids = [e["entryId"] for e in view["data"]["entries"]]
        unique_ids = set(entry_ids)
        duplicate_rows = len(entry_ids) - len(unique_ids)
        missing_fg = [
            f"rec-fg-{k:04d}" for k in range(fg_target_saves) if f"rec-fg-{k:04d}" not in unique_ids
        ]
        lost_writes = max(0, expected_total - len(unique_ids)) + len(missing_fg)
        assert actual_total == expected_total, f"Expected {expected_total}, got {actual_total}"
        assert duplicate_rows == 0, f"Detected {duplicate_rows} duplicate rows"
        assert not missing_fg, f"Lost foreground writes: {missing_fg[:5]}"
    finally:
        assert client.close_library(h2)["ok"]

    fg_stats = summarize_latencies(fg_latencies_ms)
    chunk_stats = summarize_latencies(chunk_latencies_ms)
    bulk_commit_total_s = sum(chunk_latencies_ms) / 1000.0
    bulk_throughput = len(bulk_entries) / bulk_commit_total_s if bulk_commit_total_s > 0 else 0.0
    wall_throughput = len(bulk_entries) / bg_wall_s[0] if bg_wall_s[0] > 0 else 0.0

    fg_p95_target_ms = 100.0
    fg_p95_effective_budget_ms = round(fg_p95_target_ms * ci_budget_multiplier, 2)
    fg_p95_passed = fg_stats["p95"] <= fg_p95_effective_budget_ms

    return {
        "batchSize": batch_size,
        "bulkEntries": len(bulk_entries),
        "committedChunks": state["chunks_committed"],
        "bulkCommitSeconds": round(bulk_commit_total_s, 4),
        "bulkWallSeconds": round(bg_wall_s[0], 4),
        "bulkThroughputEntriesPerSec": round(bulk_throughput, 1),
        "bulkWallThroughputEntriesPerSec": round(wall_throughput, 1),
        "chunkCommitMs": chunk_stats,
        "foregroundSaves": len(fg_latencies_ms),
        "foregroundContendedSamples": fg_contention_samples,
        "foregroundLatencyMs": fg_stats,
        "foregroundP95TargetMs": fg_p95_target_ms,
        "foregroundP95EffectiveBudgetMs": fg_p95_effective_budget_ms,
        "foregroundP95Passed": fg_p95_passed,
        "lostWrites": lost_writes,
        "duplicateRows": duplicate_rows,
        "reopenVerifiedCount": actual_total,
    }


def run_s37_bulk_import_and_fg_latency(
    client: BridgeClient,
    tmp_dir: pathlib.Path,
    mode: str,
    ci_budget_multiplier: float = 1.0,
) -> dict[str, Any]:
    s37_dir = tmp_dir / "s37_bulk_sizing"
    s37_dir.mkdir(parents=True, exist_ok=True)

    bulk_count = 10_000 if mode == "full" else 2_000
    fg_saves = 40 if mode == "full" else 20
    batch_sizes = [100, 250, 500]

    # Pre-generate deterministic synthetic payload once so Python allocation is excluded from timing
    entries = build_bulk_entries(bulk_count, "custom:s37_stress")

    runs = []
    for batch_size in batch_sizes:
        runs.append(
            run_s37_single_batch_size(
                client, s37_dir, batch_size, entries, fg_saves, ci_budget_multiplier
            )
        )

    all_passed = all(
        r["foregroundP95Passed"] and r["lostWrites"] == 0 and r["duplicateRows"] == 0
        for r in runs
    )
    assert all_passed, f"S37 batch sizing assertion failed: {runs}"

    return {
        "scenario": "S37",
        "passed": all_passed,
        "bulkEntryCountPerRun": bulk_count,
        "foregroundSavesPerRun": fg_saves,
        "foregroundP95TargetMs": 100.0,
        "runs": runs,
    }


# ---------------------------------------------------------------------------
# 5. Large-Layer Scene Resolution Benchmark (10k / 100k) + 2D/3D Parity + 120Hz Budget
# ---------------------------------------------------------------------------
def run_large_layer_scene_benchmark(
    client: BridgeClient, tmp_dir: pathlib.Path, mode: str
) -> dict[str, Any]:
    large_entry_count = 100_000 if mode == "full" else 10_000
    viewport_iters = 40 if mode == "full" else 25
    steady_120hz_entries = 250
    steady_120hz_iters = 200

    layer_id = "custom:large_scene_stress"
    steady_layer_id = "custom:steady_120hz_layer"
    db_path = tmp_dir / f"large_scene_{large_entry_count}.db"

    opened = client.open_library(
        {
            "libraryId": f"lib-stage4-scene-{large_entry_count}",
            "hostBridgeVersion": 1,
            "distribution": "community",
            "dbPath": str(db_path),
        }
    )
    assert opened["ok"], opened
    h = opened["data"]["handle"]

    try:
        assert client.invoke(
            h, {"op": "create_layer", "layer": make_synthetic_layer(layer_id, "Large Stress Layer")}
        )["ok"]
        assert client.invoke(
            h,
            {
                "op": "create_layer",
                "layer": make_synthetic_layer(steady_layer_id, "Steady 120Hz Layer"),
            },
        )["ok"]

        # Populate large layer in 1,000-row chunks into disk-backed v5 store
        t_seed0 = time.perf_counter()
        chunk_buf: list[dict[str, Any]] = []
        # Deterministic anchor 0: regional focus viewport (lat 35.68, lon 139.76)
        chunk_buf.append(
            {
                "entryId": "scene-anchor-regional",
                "layerId": layer_id,
                "entityId": None,
                "revision": 1,
                "values": {
                    "f_title": "Synthetic Regional Anchor",
                    "f_point": {"lat": 35.681236, "lon": 139.767125, "precision": "exact"},
                },
            }
        )
        # Deterministic anchor 1: antimeridian wraparound anchor (lat 18.1416, lon 179.9994)
        chunk_buf.append(
            {
                "entryId": "scene-anchor-antimeridian",
                "layerId": layer_id,
                "entityId": None,
                "revision": 1,
                "values": {
                    "f_title": "Synthetic Antimeridian Anchor",
                    "f_point": {"lat": 18.1416, "lon": 179.9994, "precision": "exact"},
                },
            }
        )

        # Distribute remaining entries smoothly across [-70, 70] x [-180, 180] via golden-ratio quasi-random sequence
        golden = 0.6180339887498949
        remaining = large_entry_count - 2
        for i in range(remaining):
            u = (i * golden) % 1.0
            v = ((i + 0.5) / remaining)
            lat = round(-70.0 + v * 140.0, 6)
            lon = round(-180.0 + u * 360.0, 6)
            chunk_buf.append(
                {
                    "entryId": f"scene-pt-{i:06d}",
                    "layerId": layer_id,
                    "entityId": None,
                    "revision": 1,
                    "values": {
                        "f_title": f"Synthetic Feature {i:06d}",
                        "f_point": {"lat": lat, "lon": lon, "precision": "exact"},
                    },
                }
            )
            if len(chunk_buf) == 1000:
                res = client.invoke(
                    h, {"op": "bulk_import_entries", "entries": chunk_buf, "chunk_size": 1000}
                )
                assert res["ok"], res
                chunk_buf.clear()

        if chunk_buf:
            res = client.invoke(
                h, {"op": "bulk_import_entries", "entries": chunk_buf, "chunk_size": 1000}
            )
            assert res["ok"], res
            chunk_buf.clear()
        seed_elapsed_s = time.perf_counter() - t_seed0

        # Upsert MapDocuments
        large_map_doc = {
            "mapId": "map-stage4-large",
            "title": "Large-Layer Scene Benchmark Map",
            "revision": 1,
            "themeId": "editorial_light",
            "layerRefs": [
                {
                    "refId": "lref-large",
                    "layerId": layer_id,
                    "presetId": "pin.architectural.minimal",
                    "visible": True,
                }
            ],
            "blocks": [],
        }
        assert client.invoke(h, {"op": "upsert_map_document", "doc": large_map_doc})["ok"]

        # 1. 2D Planar vs 3D Globe zero-drift parity check on a regional viewport
        regional_vp_2d = {
            "minLat": 30.0,
            "maxLat": 40.0,
            "minLon": 130.0,
            "maxLon": 145.0,
            "zoom": 6.5,
            "projection": "planar2d",
        }
        regional_vp_3d = {**regional_vp_2d, "projection": "globe3d"}

        req_2d = {
            "mapId": "map-stage4-large",
            "viewport": regional_vp_2d,
            "frameGeneration": 10,
            "lastAcceptedGeneration": 9,
            "worldReleaseId": "W42",
            "styleCatalogVersion": 1,
        }
        req_3d = {
            **req_2d,
            "viewport": regional_vp_3d,
            "frameGeneration": 11,
            "lastAcceptedGeneration": 10,
        }

        scene_2d = client.invoke(h, {"op": "resolve_map_scene", "req": req_2d})
        scene_3d = client.invoke(h, {"op": "resolve_map_scene", "req": req_3d})
        assert scene_2d["ok"] and scene_3d["ok"], (scene_2d, scene_3d)
        assert scene_2d["data"]["paritySha256"] == scene_3d["data"]["paritySha256"], (
            "2D vs 3D paritySha256 drift detected on large layer!"
        )
        assert len(scene_2d["data"]["features"]) == len(scene_3d["data"]["features"])
        parity_sha = scene_2d["data"]["paritySha256"]
        parity_feature_count = len(scene_2d["data"]["features"])

        # 2. Antimeridian wraparound viewport check
        anti_req = {
            "mapId": "map-stage4-large",
            "viewport": {
                "minLat": 15.0,
                "maxLat": 22.0,
                "minLon": 175.0,
                "maxLon": -175.0,
                "zoom": 6.0,
                "projection": "planar2d",
            },
            "frameGeneration": 12,
            "lastAcceptedGeneration": 11,
            "worldReleaseId": "W42",
            "styleCatalogVersion": 1,
        }
        anti_scene = client.invoke(h, {"op": "resolve_map_scene", "req": anti_req})
        assert anti_scene["ok"], anti_scene
        anti_ids = {f["entryId"] for f in anti_scene["data"]["features"]}
        assert "scene-anchor-antimeridian" in anti_ids, "Antimeridian anchor missing from wraparound viewport"

        # 3. Read-only pick_scene_feature check (zero mutation)
        rev_before_pick = scene_2d["data"]["libraryRevision"]
        pick = client.invoke(
            h,
            {
                "op": "pick_scene_feature",
                "req": req_2d,
                "queryLat": 35.681236,
                "queryLon": 139.767125,
                "hitRadiusDeg": 0.02,
            },
        )
        assert pick["ok"] and pick["data"]["mutatedStore"] is False, pick
        assert any(hit["entryId"] == "scene-anchor-regional" for hit in pick["data"]["hits"]), pick
        scene_after_pick = client.invoke(h, {"op": "resolve_map_scene", "req": req_2d})
        assert scene_after_pick["data"]["libraryRevision"] == rev_before_pick

        # 4. Large-layer sliding viewport resolve benchmark (10k / 100k entries)
        large_vp_lat_ms: list[float] = []
        visible_counts: list[int] = []
        gen = 100
        for i in range(viewport_iters):
            lat_center = -50.0 + ((i * 3.7) % 100.0)
            lon_center = -150.0 + ((i * 11.3) % 300.0)
            vp_req = {
                "mapId": "map-stage4-large",
                "viewport": {
                    "minLat": lat_center - 4.0,
                    "maxLat": lat_center + 4.0,
                    "minLon": lon_center - 5.0,
                    "maxLon": lon_center + 5.0,
                    "zoom": 8.0,
                    "projection": "planar2d" if i % 2 == 0 else "globe3d",
                },
                "frameGeneration": gen,
                "lastAcceptedGeneration": gen - 1,
                "worldReleaseId": "W42",
                "styleCatalogVersion": 1,
            }
            gen += 1
            t0 = time.perf_counter()
            r = client.invoke(h, {"op": "resolve_map_scene", "req": vp_req})
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            assert r["ok"], r
            large_vp_lat_ms.append(elapsed_ms)
            visible_counts.append(len(r["data"]["features"]))
    finally:
        assert client.close_library(h)["ok"]

    # 5. Steady-state 120Hz frame-budget benchmark on a standard active 250-feature layer
    steady_open = client.open_library(
        {
            "libraryId": "lib-stage4-steady-120hz",
            "hostBridgeVersion": 1,
            "distribution": "community",
        }
    )
    assert steady_open["ok"], steady_open
    h_steady = steady_open["data"]["handle"]
    try:
        assert client.invoke(
            h_steady,
            {"op": "create_layer", "layer": make_synthetic_layer(steady_layer_id, "Steady 120Hz Layer")},
        )["ok"]
        steady_entries = [
            {
                "entryId": f"steady-pt-{i:04d}",
                "layerId": steady_layer_id,
                "entityId": None,
                "revision": 1,
                "values": {
                    "f_title": f"Steady Feature {i:04d}",
                    "f_point": {
                        "lat": round(34.0 + ((i * 0.037) % 3.0), 6),
                        "lon": round(138.0 + ((i * 0.053) % 3.0), 6),
                        "precision": "exact",
                    },
                },
            }
            for i in range(steady_120hz_entries)
        ]
        assert client.invoke(
            h_steady, {"op": "bulk_import_entries", "entries": steady_entries, "chunk_size": 250}
        )["ok"]
        assert client.invoke(
            h_steady,
            {
                "op": "upsert_map_document",
                "doc": {
                    "mapId": "map-stage4-steady",
                    "title": "Steady 120Hz Benchmark Map",
                    "revision": 1,
                    "themeId": "editorial_light",
                    "layerRefs": [
                        {
                            "refId": "lref-steady",
                            "layerId": steady_layer_id,
                            "presetId": "pin.architectural.minimal",
                            "visible": True,
                        }
                    ],
                    "blocks": [],
                },
            },
        )["ok"]

        steady_lat_ms: list[float] = []
        for i in range(steady_120hz_iters):
            req = {
                "mapId": "map-stage4-steady",
                "viewport": {
                    "minLat": 34.5,
                    "maxLat": 36.5,
                    "minLon": 138.5,
                    "maxLon": 140.5,
                    "zoom": 9.0,
                    "projection": "planar2d" if i % 2 == 0 else "globe3d",
                },
                "frameGeneration": 1000 + i,
                "lastAcceptedGeneration": 999 + i,
                "worldReleaseId": "W42",
                "styleCatalogVersion": 1,
            }
            t0 = time.perf_counter()
            r = client.invoke(h_steady, {"op": "resolve_map_scene", "req": req})
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            assert r["ok"], r
            steady_lat_ms.append(elapsed_ms)
    finally:
        assert client.close_library(h_steady)["ok"]

    large_stats = summarize_latencies(large_vp_lat_ms)
    steady_stats = summarize_latencies(steady_lat_ms)

    large_target_ms = 200.0
    frame_budget_120hz_ms = 8.33
    large_passed = large_stats["p95"] <= large_target_ms
    steady_120hz_passed = steady_stats["p95"] <= frame_budget_120hz_ms
    assert large_passed, f"Large-layer scene resolve P95 {large_stats['p95']} ms > {large_target_ms} ms"
    assert steady_120hz_passed, (
        f"Steady 120Hz scene resolve P95 {steady_stats['p95']} ms > {frame_budget_120hz_ms} ms"
    )

    return {
        "passed": large_passed and steady_120hz_passed,
        "largeLayerEntryCount": large_entry_count,
        "largeLayerSeedSeconds": round(seed_elapsed_s, 3),
        "largeLayerSeedThroughputEntriesPerSec": round(
            large_entry_count / seed_elapsed_s if seed_elapsed_s > 0 else 0.0, 1
        ),
        "largeLayerViewportResolveMs": large_stats,
        "largeLayerAvgVisibleFeatures": round(statistics.fmean(visible_counts), 1),
        "largeLayerTargetMs": large_target_ms,
        "largeLayerTargetPassed": large_passed,
        "parity2d3dZeroDrift": True,
        "paritySha256": parity_sha,
        "parityViewportFeatures": parity_feature_count,
        "antimeridianWraparoundVerified": True,
        "readonlyPickVerified": True,
        "steady120HzBenchmark": {
            "layerEntries": steady_120hz_entries,
            "iterations": steady_120hz_iters,
            "resolveMs": steady_stats,
            "budget120HzMs": frame_budget_120hz_ms,
            "budget120HzPassed": steady_120hz_passed,
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="StarMap v1.5 Stage 4 Performance, Stress & Migration Matrix Verification Harness"
    )
    parser.add_argument(
        "--mode",
        choices=("smoke", "full"),
        default="smoke",
        help="Execution scale: 'smoke' (fast CI) or 'full' (10k bulk import + 100k scene stress).",
    )
    parser.add_argument(
        "--report-json",
        type=str,
        default=None,
        help="Optional output file path to save the JSON summary report.",
    )
    parser.add_argument(
        "--lib-path",
        type=str,
        default=None,
        help="Optional explicit path to compiled starmap_bridge shared library.",
    )
    parser.add_argument(
        "--ci-budget-multiplier",
        type=float,
        default=1.0,
        help="Optional multiplier for S37 foreground P95 gate on noisy shared CI VMs (default: 1.0).",
    )
    args = parser.parse_args()

    lib_path = discover_bridge_library(args.lib_path)
    client = BridgeClient(lib_path)
    bridge_ver = client.bridge_version()
    assert bridge_ver == 1, f"Unexpected bridge contract version: {bridge_ver}"

    t_all = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="starmap_stage4_") as tmp_str:
        tmp_dir = pathlib.Path(tmp_str)

        s36 = run_s36_runtime_durability_audit(client, tmp_dir)
        m0_m4_s38 = run_m0_m4_s38_legacy_migration_audit(client, tmp_dir, args.mode)
        s3_m1 = run_s3_m1_portable_backup_audit(client, tmp_dir, args.mode)
        s37 = run_s37_bulk_import_and_fg_latency(
            client, tmp_dir, args.mode, args.ci_budget_multiplier
        )
        scene_bench = run_large_layer_scene_benchmark(client, tmp_dir, args.mode)

    total_wall_s = time.perf_counter() - t_all
    all_passed = all(
        section["passed"] for section in (s36, m0_m4_s38, s3_m1, s37, scene_bench)
    )

    report = {
        "suite": "starmap-v15-stage4-matrix",
        "mode": args.mode,
        "allPassed": all_passed,
        "totalWallSeconds": round(total_wall_s, 3),
        "environment": {
            "platform": platform.platform(),
            "python": platform.python_version(),
            "bridgeLibrary": lib_path.name,
            "bridgeProfile": lib_path.parent.name,
            "bridgeContractVersion": bridge_ver,
        },
        "s36SqliteRuntimeDurability": s36,
        "m0M4S38LegacyMigration": m0_m4_s38,
        "s3M1PortableBackup": s3_m1,
        "s37BulkImportBatchSizing": s37,
        "largeLayerSceneBenchmark": scene_bench,
    }

    encoded = json.dumps(report, ensure_ascii=False, indent=2)
    if args.report_json:
        out_path = pathlib.Path(args.report_json)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(encoded + "\n", encoding="utf-8")

    print(encoded)
    if not all_passed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
