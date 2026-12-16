"""
StarMap v1.5 MIT Independent Community Edition Clean-Build Hygiene & Isolation Gate.

Verifies two independent release gates with zero network access, zero accounts, and zero secrets:
  1. Static Repo Isolation Scan (G-07 / S30 / Decision 1 / Decision 16):
     Scans tracked public source directories (`native/`, `desktop/`, `mobile/`, `contracts/`,
     `interop/`, `src/`, `package.json`, excluding this script and build/VCS outputs) for
     forbidden private/commercial/billing/cloud markers and asserts 0 violations.
  2. Offline Community Runtime Check (S30 / U15):
     Clears cloud/commercial/tile-provider environment variables, loads the compiled
     `starmap_bridge` cdylib in `distribution="community"`, verifies SQLite runtime audit
     (`>= 3.51.3`, `walResetFixVerified=true`, `journal_mode=wal`, `synchronous>=FULL`,
     `foreign_keys=1`), creates a custom layer + placed/unplaced entries + map document,
     exports a sanitized portable backup (`export_portable_backup`), verifies zero external
     tile-provider API keys / credentials / non-portable caches leak into the backup, and
     reopens the portable backup cleanly in an isolated handle.

All fixtures are 100% synthetic and neutral.
"""

from __future__ import annotations

import argparse
import contextlib
import ctypes
import datetime
import hashlib
import json
import os
import pathlib
import platform
import re
import sqlite3
import sys
import tempfile
from typing import Any

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
THIS_FILE = pathlib.Path(__file__).resolve()

SCAN_SCOPES: tuple[str, ...] = (
    "native",
    "desktop",
    "mobile",
    "contracts",
    "interop",
    "src",
    "package.json",
)

SKIP_DIR_NAMES: frozenset[str] = frozenset(
    {
        ".git",
        "target",
        "node_modules",
        "bin",
        "obj",
        "build",
        ".gradle",
        "__pycache__",
        ".pytest_cache",
        ".venv",
        "dist",
        "dist-candidate",
    }
)

BINARY_SUFFIXES: frozenset[str] = frozenset(
    {
        ".dll",
        ".so",
        ".dylib",
        ".exe",
        ".pdb",
        ".lib",
        ".exp",
        ".a",
        ".o",
        ".obj",
        ".class",
        ".jar",
        ".apk",
        ".aab",
        ".dex",
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
        ".gif",
        ".ico",
        ".pdf",
        ".zip",
        ".gz",
        ".tar",
        ".db",
        ".sqlite",
        ".sqlite3",
        ".wasm",
        ".ttf",
        ".otf",
        ".woff",
        ".woff2",
    }
)

FORBIDDEN_TOKENS: tuple[str, ...] = (
    "StarMap-Plus",
    "StarMap-Cloud",
    "StarMap-Commercial",
    "STARMAP_SUPABASE_",
    "STARMAP_CLOUD_MEDIA_SERVER_KEY",
    "STARMAP_STRIPE_",
    "STARMAP_PADDLE_",
    "06_private/",
)

CLOUD_ENV_PREFIXES: tuple[str, ...] = (
    "STARMAP_SUPABASE_",
    "STARMAP_CLOUD_",
    "STARMAP_STRIPE_",
    "STARMAP_PADDLE_",
    "SUPABASE_",
    "STRIPE_",
    "PADDLE_",
    "MAPBOX_",
    "MAPTILER_",
    "STADIA_MAPS_",
    "GOOGLE_MAPS_",
    "AMAP_",
    "TIANDITU_",
    "CLOUDFLARE_",
    "OPENAI_",
)

BACKUP_CREDENTIAL_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("mapbox_token", re.compile(r"pk\.eyJ[A-Za-z0-9._-]{10,}")),
    ("stripe_key", re.compile(r"sk_(?:live|test)_[A-Za-z0-9]{10,}")),
    ("google_api_key", re.compile(r"AIzaSy[A-Za-z0-9_-]{20,}")),
    ("bearer_header", re.compile(r"Authorization:\s*Bearer\s+\S+", re.IGNORECASE)),
    ("supabase_env_marker", re.compile(r"STARMAP_SUPABASE_|SUPABASE_SERVICE_ROLE_KEY")),
    ("tile_api_key_param", re.compile(r"[?&](?:access_token|api_key|apikey|token)=[A-Za-z0-9._-]{12,}", re.IGNORECASE)),
)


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


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_semver_tuple(version: str) -> tuple[int, int, int]:
    parts: list[int] = []
    for raw in version.split(".")[:3]:
        numeric = raw.split("-", 1)[0]
        parts.append(int(numeric))
    while len(parts) < 3:
        parts.append(0)
    return (parts[0], parts[1], parts[2])


def sync_level_name(level: int) -> str:
    return {0: "OFF", 1: "NORMAL", 2: "FULL", 3: "EXTRA"}.get(level, f"UNKNOWN({level})")


class BridgeClient:
    """Minimal ctypes wrapper for the compiled starmap_bridge C-ABI."""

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


# ---------------------------------------------------------------------------
# Gate 1: Static Repo Isolation Scan (G-07 / S30 / Decision 1 / Decision 16)
# ---------------------------------------------------------------------------
def iter_scannable_files(repo_root: pathlib.Path) -> tuple[list[str], list[pathlib.Path]]:
    existing_scopes: list[str] = []
    files: list[pathlib.Path] = []

    for scope in SCAN_SCOPES:
        target = repo_root / scope
        if not target.exists():
            continue
        existing_scopes.append(scope)
        if target.is_file():
            if target.resolve() != THIS_FILE:
                files.append(target)
            continue

        for root_str, dirnames, filenames in os.walk(target):
            dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIR_NAMES)
            root_path = pathlib.Path(root_str)
            for fname in sorted(filenames):
                fpath = root_path / fname
                if fpath.resolve() == THIS_FILE:
                    continue
                if fpath.suffix.lower() in BINARY_SUFFIXES:
                    continue
                files.append(fpath)

    return existing_scopes, files


def run_static_isolation_scan(repo_root: pathlib.Path) -> dict[str, Any]:
    scopes, files = iter_scannable_files(repo_root)
    violations: list[dict[str, Any]] = []
    files_scanned = 0

    for fpath in files:
        try:
            raw = fpath.read_bytes()
        except OSError:
            continue
        if b"\x00" in raw[:4096]:
            continue
        text = raw.decode("utf-8", errors="ignore")
        files_scanned += 1
        rel = fpath.relative_to(repo_root).as_posix()

        for token in FORBIDDEN_TOKENS:
            if token in text:
                line_num = next(
                    (idx for idx, line in enumerate(text.splitlines(), start=1) if token in line),
                    1,
                )
                violations.append(
                    {
                        "file": rel,
                        "line": line_num,
                        "token": token,
                    }
                )

    return {
        "gate": "G-07/S30/static_repo_isolation",
        "passed": len(violations) == 0,
        "scannedScopes": scopes,
        "filesScanned": files_scanned,
        "forbiddenTokenCount": len(FORBIDDEN_TOKENS),
        "violationCount": len(violations),
        "violations": violations,
    }


# ---------------------------------------------------------------------------
# Gate 2: Offline Community Runtime & Sanitized Portable Backup Check (S30/U15)
# ---------------------------------------------------------------------------
def clear_cloud_environment() -> list[str]:
    cleared: list[str] = []
    for key in list(os.environ.keys()):
        upper = key.upper()
        if any(upper.startswith(prefix) for prefix in CLOUD_ENV_PREFIXES):
            del os.environ[key]
            cleared.append(key)
    return sorted(cleared)


def inspect_backup_for_leaks(backup_db: pathlib.Path, forbidden_sentinels: list[str]) -> dict[str, Any]:
    findings: list[dict[str, Any]] = []

    with contextlib.closing(sqlite3.connect(f"{backup_db.resolve().as_uri()}?mode=ro", uri=True)) as conn:
        user_version = int(conn.execute("PRAGMA user_version").fetchone()[0])
        tables = [
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            ).fetchall()
        ]
        change_log_rows = (
            int(conn.execute("SELECT COUNT(*) FROM change_log").fetchone()[0])
            if "change_log" in tables
            else 0
        )

        for table in tables:
            cursor = conn.execute(f'SELECT * FROM "{table}"')
            for row in cursor.fetchall():
                for cell in row:
                    if isinstance(cell, (bytes, bytearray)):
                        text = cell.decode("utf-8", errors="ignore")
                    elif isinstance(cell, str):
                        text = cell
                    else:
                        continue
                    for sentinel in forbidden_sentinels:
                        if sentinel in text:
                            findings.append({"table": table, "kind": "sentinel", "marker": sentinel})
                    for name, pattern in BACKUP_CREDENTIAL_PATTERNS:
                        if pattern.search(text):
                            findings.append({"table": table, "kind": "credential_pattern", "marker": name})

    raw_bytes = backup_db.read_bytes()
    raw_text = raw_bytes.decode("utf-8", errors="ignore")
    for sentinel in forbidden_sentinels:
        if sentinel in raw_text:
            findings.append({"table": "<raw_sqlite_bytes>", "kind": "sentinel", "marker": sentinel})
    for name, pattern in BACKUP_CREDENTIAL_PATTERNS:
        if pattern.search(raw_text):
            findings.append({"table": "<raw_sqlite_bytes>", "kind": "credential_pattern", "marker": name})

    return {
        "storeFormatUserVersion": user_version,
        "tableCount": len(tables),
        "changeLogRows": change_log_rows,
        "leakCount": len(findings),
        "leaks": findings,
    }


def run_offline_community_runtime_check(lib_path: pathlib.Path) -> dict[str, Any]:
    cleared_env = clear_cloud_environment()
    client = BridgeClient(lib_path)
    bridge_version = client.bridge_version()
    if bridge_version != 1:
        raise RuntimeError(f"Expected starmap_bridge_version() == 1, got {bridge_version}")

    layer_id = "custom:community_field_notes"
    non_portable_marker = "SYNTHETIC_NONPORTABLE_ONLINE_CACHE_ONLY_MARKER"

    with tempfile.TemporaryDirectory(prefix="starmap_community_s30_") as tmp_str:
        tmp_dir = pathlib.Path(tmp_str)
        primary_db = tmp_dir / "community_primary_v5.db"
        backup_db = tmp_dir / "community_portable_backup.db"

        opened = client.open_library(
            {
                "libraryId": "lib-community-clean-build-s30",
                "hostBridgeVersion": 1,
                "distribution": "community",
                "dbPath": str(primary_db),
            }
        )
        if not opened.get("ok"):
            raise RuntimeError(f"open_library failed: {opened}")

        session_info = opened["data"]
        if session_info["distribution"] != "community":
            raise RuntimeError(f"Expected distribution='community', got {session_info['distribution']}")
        if session_info["storeFormatVersion"] != 5:
            raise RuntimeError(f"Expected storeFormatVersion=5, got {session_info['storeFormatVersion']}")

        handle = session_info["handle"]
        try:
            audit_resp = client.invoke(handle, {"op": "runtime_audit"})
            if not audit_resp.get("ok") or audit_resp.get("data") is None:
                raise RuntimeError(f"runtime_audit failed: {audit_resp}")
            audit = audit_resp["data"]

            sqlite_version = str(audit["version"])
            sqlite_source_id = str(audit["sourceId"])
            version_ok = parse_semver_tuple(sqlite_version) >= (3, 51, 3)
            wal_reset_ok = bool(audit["walResetFixVerified"])
            journal_mode = str(audit["journalMode"]).lower()
            sync_level = int(audit["synchronousLevel"])
            sync_mode = sync_level_name(sync_level)
            foreign_keys = int(audit["foreignKeys"])

            if not (version_ok and wal_reset_ok):
                raise RuntimeError(f"SQLite WAL-reset guard failed: {audit}")
            if journal_mode != "wal":
                raise RuntimeError(f"Expected journal_mode='wal', got '{journal_mode}'")
            if sync_level < 2:
                raise RuntimeError(f"Expected synchronous>=2 (FULL), got {sync_level}")
            if foreign_keys != 1:
                raise RuntimeError(f"Expected foreign_keys=1, got {foreign_keys}")

            layer_def = {
                "layerId": layer_id,
                "name": {"en": "Community Field Notes"},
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
                        "key": "f_tag",
                        "label": {"en": "Tag"},
                        "type": "text",
                        "required": False,
                    },
                    {
                        "key": "f_point",
                        "label": {"en": "Location"},
                        "type": "point",
                        "required": False,
                    },
                ],
            }
            if not client.invoke(handle, {"op": "create_layer", "layer": layer_def}).get("ok"):
                raise RuntimeError("create_layer failed")

            save_placed = client.invoke(
                handle,
                {
                    "op": "save_entry",
                    "req": {
                        "requestId": "s30-save-01",
                        "layerId": layer_id,
                        "entryId": "comm-entry-001",
                        "entityId": None,
                        "expectedRevision": None,
                        "patch": {
                            "f_title": "Synthetic Harbor Station",
                            "f_tag": "offline-verified",
                            "f_point": {"lat": 35.681236, "lon": 139.767125, "precision": "exact"},
                        },
                        "taskId": None,
                    },
                },
            )
            if not save_placed.get("ok") or save_placed["data"]["positionStatus"] != "placed":
                raise RuntimeError(f"save_entry (placed) failed: {save_placed}")

            save_unplaced = client.invoke(
                handle,
                {
                    "op": "save_entry",
                    "req": {
                        "requestId": "s30-save-02",
                        "layerId": layer_id,
                        "entryId": "comm-entry-002",
                        "entityId": None,
                        "expectedRevision": None,
                        "patch": {
                            "f_title": "Synthetic Draft Note",
                            "f_tag": "unplaced-draft",
                            "f_point": None,
                        },
                        "taskId": None,
                    },
                },
            )
            if not save_unplaced.get("ok") or save_unplaced["data"]["positionStatus"] != "unplaced":
                raise RuntimeError(f"save_entry (unplaced) failed: {save_unplaced}")

            # Insert 1 non-portable online cache snapshot (must be stripped on export)
            # and 1 portable snapshot (must survive export)
            non_portable_snap = {
                "publicPlaceId": "P-S30-NONPORTABLE",
                "placeRevision": 1,
                "worldReleaseId": "W-SYNTH-1",
                "sourcePolicyRevision": "policy-1",
                "restrictionEpoch": 1,
                "status": "partial",
                "verifiedAt": "2026-12-16T00:00:00Z",
                "expiresAt": "2027-01-16T00:00:00Z",
                "fieldMask": ["names", "category"],
                "names": {"en": non_portable_marker},
                "category": "restricted_cache",
                "point": {"lat": 12.34, "lon": 56.78, "precision": "exact"},
                "address": "non-portable-only",
            }
            portable_snap = {
                "publicPlaceId": "P-S30-PORTABLE",
                "placeRevision": 2,
                "worldReleaseId": "W-SYNTH-1",
                "sourcePolicyRevision": "policy-1",
                "restrictionEpoch": 1,
                "status": "partial",
                "verifiedAt": "2026-12-16T00:00:00Z",
                "expiresAt": "2027-01-16T00:00:00Z",
                "fieldMask": ["names", "category"],
                "names": {"en": "Synthetic Portable Landmark"},
                "category": "park",
                "point": None,
                "address": None,
            }
            if not client.invoke(
                handle, {"op": "put_bound_snapshot", "snapshot": non_portable_snap, "portable": False}
            ).get("ok"):
                raise RuntimeError("put_bound_snapshot (non-portable) failed")
            if not client.invoke(
                handle, {"op": "put_bound_snapshot", "snapshot": portable_snap, "portable": True}
            ).get("ok"):
                raise RuntimeError("put_bound_snapshot (portable) failed")

            exp = client.invoke(handle, {"op": "export_portable_backup", "target_path": str(backup_db)})
            if not exp.get("ok") or not exp["data"].get("exported"):
                raise RuntimeError(f"export_portable_backup failed: {exp}")
        finally:
            close_resp = client.close_library(handle)
            if not close_resp.get("ok"):
                raise RuntimeError(f"close_library(primary) failed: {close_resp}")

        if not backup_db.exists() or backup_db.stat().st_size == 0:
            raise RuntimeError("Portable backup file missing or empty")

        leak_audit = inspect_backup_for_leaks(
            backup_db,
            forbidden_sentinels=[non_portable_marker, "P-S30-NONPORTABLE"],
        )
        if leak_audit["storeFormatUserVersion"] != 5:
            raise RuntimeError(f"Expected portable backup user_version=5, got {leak_audit}")
        if leak_audit["changeLogRows"] != 0:
            raise RuntimeError(f"Expected sanitized change_log=0 rows, got {leak_audit}")
        if leak_audit["leakCount"] != 0:
            raise RuntimeError(f"Credential or non-portable cache leaked into portable backup: {leak_audit}")

        # Reopen portable backup in a completely isolated community handle
        bak_opened = client.open_library(
            {
                "libraryId": "lib-community-portable-reopen-s30",
                "hostBridgeVersion": 1,
                "distribution": "community",
                "dbPath": str(backup_db),
            }
        )
        if not bak_opened.get("ok"):
            raise RuntimeError(f"Reopening portable backup failed: {bak_opened}")

        bak_handle = bak_opened["data"]["handle"]
        try:
            bak_audit = client.invoke(bak_handle, {"op": "runtime_audit"})
            if not bak_audit.get("ok") or not bak_audit["data"]["walResetFixVerified"]:
                raise RuntimeError(f"Reopened portable backup runtime_audit failed: {bak_audit}")

            view = client.invoke(bak_handle, {"op": "query_view", "layer_id": layer_id})
            if not view.get("ok"):
                raise RuntimeError(f"query_view on reopened portable backup failed: {view}")
            vdata = view["data"]
            if vdata["totalCount"] != 2 or vdata["placedCount"] != 1 or vdata["unplacedCount"] != 1:
                raise RuntimeError(f"Unexpected entry counts in reopened portable backup: {vdata}")

            # Non-portable snapshot must be gone; portable snapshot must remain readable
            stripped_probe = client.invoke(
                bak_handle,
                {
                    "op": "read_bound_place",
                    "public_place_id": "P-S30-NONPORTABLE",
                    "locale_chain": ["en"],
                },
            )
            if stripped_probe.get("ok"):
                raise RuntimeError(f"Non-portable snapshot should have been stripped: {stripped_probe}")

            portable_probe = client.invoke(
                bak_handle,
                {
                    "op": "read_bound_place",
                    "public_place_id": "P-S30-PORTABLE",
                    "locale_chain": ["en"],
                },
            )
            if not portable_probe.get("ok"):
                raise RuntimeError(f"Portable snapshot missing in reopened backup: {portable_probe}")
        finally:
            if not client.close_library(bak_handle).get("ok"):
                raise RuntimeError("close_library(backup) failed")

    return {
        "gate": "S30/U15/offline_community_runtime",
        "passed": True,
        "bridgeLibraryPath": str(lib_path),
        "bridgeLibrarySha256": sha256_file(lib_path),
        "bridgeContractVersion": bridge_version,
        "distribution": "community",
        "clearedCloudEnvVars": cleared_env,
        "sqliteVersion": sqlite_version,
        "sqliteSourceId": sqlite_source_id,
        "walResetGuardPassed": version_ok and wal_reset_ok,
        "journalMode": journal_mode,
        "synchronousLevel": sync_level,
        "synchronousMode": sync_mode,
        "foreignKeys": foreign_keys,
        "portableBackupSanitized": True,
        "portableBackupReopenVerified": True,
        "nonPortableSnapshotStripped": True,
        "portableSnapshotPreserved": True,
        "backupLeakAudit": leak_audit,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="StarMap MIT Community Edition Clean-Build Hygiene & Offline Isolation Gate"
    )
    parser.add_argument(
        "--report-json",
        help="Optional path to write the JSON verification report.",
        default=None,
    )
    parser.add_argument(
        "--lib-path",
        help="Optional explicit path to compiled starmap_bridge shared library.",
        default=None,
    )
    args = parser.parse_args(argv)

    failures: list[str] = []
    static_report = run_static_isolation_scan(REPO_ROOT)
    if not static_report["passed"]:
        failures.append(
            f"Static isolation scan found {static_report['violationCount']} forbidden marker(s)."
        )

    runtime_report: dict[str, Any]
    try:
        lib_path = discover_bridge_library(args.lib_path)
        runtime_report = run_offline_community_runtime_check(lib_path)
    except BaseException as exc:
        runtime_report = {
            "gate": "S30/U15/offline_community_runtime",
            "passed": False,
            "error": f"{type(exc).__name__}: {exc}",
        }
        failures.append(f"Offline community runtime check failed: {exc}")

    overall_ok = static_report["passed"] and runtime_report.get("passed", False) and not failures
    report = {
        "ok": overall_ok,
        "platform": platform.platform(),
        "machine": platform.machine(),
        "pythonVersion": platform.python_version(),
        "auditedAtUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "staticIsolation": static_report,
        "offlineCommunityRuntime": runtime_report,
        "failures": failures,
    }

    encoded = json.dumps(report, indent=2, ensure_ascii=False)
    if args.report_json:
        out_path = pathlib.Path(args.report_json).resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(encoded + "\n", encoding="utf-8")

    print(encoded)
    return 0 if overall_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
