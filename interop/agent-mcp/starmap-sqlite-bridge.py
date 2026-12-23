#!/usr/bin/env python3
"""
StarMap Core Offline SQLite v5 Bridge Helper for Local Agent MCP / CLI (MIT Public Core).

Calls the compiled Rust `starmap_bridge` C-ABI (`starmap_open_library`, `starmap_invoke`,
`starmap_close_library`) directly with zero external packages and zero network/account dependencies,
preserving Format v5 WAL + synchronous=FULL + revision checks + change_log parity.

Usage:
  python starmap-sqlite-bridge.py read --db <library.db> [--scope local] [--bridge <lib>]
  python starmap-sqlite-bridge.py write --db <library.db> [--scope local] [--bridge <lib>] < change.json
  python starmap-sqlite-bridge.py audit --db <library.db> [--bridge <lib>]
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import pathlib
import sys
from typing import Any

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]


def discover_bridge_library(explicit_path: str | None = None) -> pathlib.Path:
    raw = explicit_path or os.environ.get("STARMAP_BRIDGE_PATH")
    if raw:
        p = pathlib.Path(raw).resolve()
        if not p.exists():
            raise FileNotFoundError(f"STARMAP_BRIDGE_NOT_FOUND: {p}")
        return p

    if sys.platform == "win32":
        names = ["starmap_bridge.dll"]
    elif sys.platform == "darwin":
        names = ["libstarmap_bridge.dylib"]
    else:
        names = ["libstarmap_bridge.so"]

    for profile in ("release", "debug"):
        for name in names:
            candidate = REPO_ROOT / "native" / "target" / profile / name
            if candidate.exists():
                return candidate

    raise FileNotFoundError(
        "STARMAP_BRIDGE_NOT_FOUND: compile native/bridge (`cargo build --manifest-path native/Cargo.toml`) "
        "or pass --bridge <path> / STARMAP_BRIDGE_PATH"
    )


class RustBridgeClient:
    def __init__(self, lib_path: pathlib.Path) -> None:
        self.lib_path = lib_path
        lib = ctypes.CDLL(str(lib_path))
        lib.starmap_string_free.argtypes = [ctypes.c_void_p]
        lib.starmap_string_free.restype = None
        lib.starmap_open_library.argtypes = [ctypes.c_char_p]
        lib.starmap_open_library.restype = ctypes.c_void_p
        lib.starmap_invoke.argtypes = [ctypes.c_uint64, ctypes.c_char_p]
        lib.starmap_invoke.restype = ctypes.c_void_p
        lib.starmap_close_library.argtypes = [ctypes.c_uint64]
        lib.starmap_close_library.restype = ctypes.c_void_p
        self._lib = lib

    def _consume(self, ptr: int) -> dict[str, Any]:
        if not ptr:
            raise RuntimeError("STARMAP_BRIDGE_NULL_RESPONSE")
        try:
            raw = ctypes.cast(ptr, ctypes.c_char_p).value.decode("utf-8")
            return json.loads(raw)
        finally:
            self._lib.starmap_string_free(ptr)

    def open_library(self, db_path: pathlib.Path) -> dict[str, Any]:
        payload = {
            "libraryId": "local-mcp",
            "hostBridgeVersion": 1,
            "distribution": "community",
            "dbPath": str(db_path),
        }
        return self._consume(
            self._lib.starmap_open_library(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
        )

    def invoke(self, handle: int, cmd: dict[str, Any]) -> dict[str, Any]:
        return self._consume(
            self._lib.starmap_invoke(handle, json.dumps(cmd, separators=(",", ":")).encode("utf-8"))
        )

    def close_library(self, handle: int) -> dict[str, Any]:
        return self._consume(self._lib.starmap_close_library(handle))


def main() -> int:
    parser = argparse.ArgumentParser(description="StarMap Core offline SQLite v5 Rust bridge helper")
    parser.add_argument("action", choices=["read", "write", "audit"])
    parser.add_argument("--db", required=True, help="Path to Format v5 SQLite library (.db)")
    parser.add_argument("--scope", default="local", help="Workspace scope (default: local)")
    parser.add_argument("--bridge", default=None, help="Optional explicit path to starmap_bridge library")
    args = parser.parse_args()

    try:
        lib_path = discover_bridge_library(args.bridge)
        db_path = pathlib.Path(args.db).resolve()
        db_path.parent.mkdir(parents=True, exist_ok=True)
        client = RustBridgeClient(lib_path)
        opened = client.open_library(db_path)
        if not opened.get("ok"):
            print(json.dumps({"ok": False, "errorCode": "STARMAP_SQLITE_OPEN_FAILED", "detail": opened}))
            return 1
        handle = int(opened["data"]["handle"])
        try:
            if args.action == "audit":
                res = client.invoke(handle, {"op": "runtime_audit"})
                print(json.dumps(res, ensure_ascii=False))
                return 0 if res.get("ok") else 1

            if args.action == "read":
                res = client.invoke(handle, {"op": "workspace", "scope": args.scope})
                if not res.get("ok"):
                    print(json.dumps({"ok": False, "errorCode": "STARMAP_SQLITE_READ_FAILED", "detail": res}))
                    return 1
                data = res["data"]
                print(
                    json.dumps(
                        {
                            "ok": True,
                            "version": data.get("version", 0),
                            "layers": data.get("layers", []),
                            "entries": data.get("entries", []),
                            "state": data.get("state", {}),
                        },
                        ensure_ascii=False,
                    )
                )
                return 0

            # action == "write"
            raw_stdin = sys.stdin.read()
            change = json.loads(raw_stdin) if raw_stdin.strip() else {}
            res = client.invoke(handle, {"op": "workspace", "scope": args.scope, "change": change})
            if not res.get("ok"):
                print(json.dumps({"ok": False, "errorCode": "STARMAP_SQLITE_WRITE_FAILED", "detail": res}))
                return 1
            print(json.dumps({"ok": True, "version": res["data"].get("version")}, ensure_ascii=False))
            return 0
        finally:
            client.close_library(handle)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "errorCode": "STARMAP_SQLITE_BRIDGE_ERROR", "message": str(exc)}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
