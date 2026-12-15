# StarMap v1.5 Stage 4 Performance, Stress & Migration Matrix Harness

Self-contained live C-ABI verification and benchmark suite exercising the compiled Rust `starmap_bridge` shared library (`starmap_bridge.dll` / `libstarmap_bridge.so` / `libstarmap_bridge.dylib`) with 100% synthetic neutral data.

## What It Verifies

1. **`S36` SQLite Runtime & Durability Audit**:
   - Calls `runtime_audit` on a file-backed Format v5 SQLite library.
   - Asserts bundled SQLite version `>= 3.51.3`, `walResetFixVerified == true`, `journalMode == "wal"`, `synchronous == FULL` (`>= 2`), `foreignKeys == 1`, and `PRAGMA user_version == 5`.
   - Verifies closed-handle safety (`LIBRARY_CLOSED`), reopen durability, and persisted idempotent request receipts across close/reopen.
2. **`M0–M4` / `S38` Legacy v4 → v5 Read-Only Migration & Non-Mutation Audit**:
   - Builds an isolated synthetic legacy v4 SQLite database (`PRAGMA user_version = 4`) with layers, located cities, visits, notes/tags, and unlocated media.
   - Asserts direct write-open of the v4 SQLite file is rejected (`INVALID_REQUEST`) without mutating a single byte.
   - Performs strictly read-only extraction and calls `import_legacy_v4` into a fresh v5 database, asserting lossless counts, `autoMatchedPublicPlaces == 0`, and 100% SHA-256 non-mutation of source artifacts.
   - Verifies idempotent re-run (zero duplicates), isolated candidate migration (`S38`), and `M3` semantic replay (edit → undo → committed edit → close/reopen readback).
3. **`S3` / `M1` Sanitized Portable Backup & Idempotent Offline Exchange**:
   - Exports a sanitized portable SQLite backup via `export_portable_backup` (`VACUUM INTO`).
   - Verifies exact entry readback in an isolated handle, non-portable L1 snapshot and `change_log` stripping, portable L1 preservation, and idempotent re-import producing zero duplicate rows.
4. **`S37` Bulk Import Batch Sizing (`100` / `250` / `500`) & Foreground Interactive Latency**:
   - Runs `bulk_import_entries` across batch sizes `100`, `250`, and `500` concurrently interleaved with foreground interactive `save_entry` commits on a WAL+FULL file-backed database.
   - Records foreground P50 / P95 / Max latency (asserting P95 `<= 100 ms`), bulk throughput (entries/sec), and verifies `0` lost writes and `0` duplicates after close/reopen.
5. **Large-Layer Scene Resolution Benchmark (`10k` / `100k`) & 2D/3D Parity**:
   - Populates a synthetic `10,000`-entry (smoke) or `100,000`-entry (full) layer, benchmarks `resolve_map_scene` sliding viewport queries against the `<= 200 ms` large-layer target, checks `planar2d` vs `globe3d` `paritySha256` zero-drift, antimeridian wraparound clipping, read-only `pick_scene_feature`, and steady-state `120Hz` (`<= 8.33 ms`) frame-budget resolution.

## Prerequisites

Build the native Rust bridge in release mode first:

```powershell
cargo build --manifest-path native/Cargo.toml --release
```

## Running the Harness

### Fast CI Smoke Mode (default)

Runs 2,000-row bulk batch sizing per batch size and 10,000-entry large-layer scene resolution:

```powershell
python interop/stage4-verify/verify_stage4_matrix.py --mode smoke
```

### Full Stress & Benchmark Mode

Runs 10,000-row bulk batch sizing (`100` / `250` / `500`) and 100,000-entry large-layer scene resolution:

```powershell
python interop/stage4-verify/verify_stage4_matrix.py --mode full
```

### Saving the JSON Report

```powershell
python interop/stage4-verify/verify_stage4_matrix.py --mode full --report-json stage4_report.json
```

All temporary databases and migration artifacts are created inside an isolated OS temporary directory and cleaned up automatically on exit.
