# StarMap Android (`MOB1` — Offline Capture Controller & Compose Module)

Public MIT Android Kotlin module for **StarMap v1.5 Stage 2 Track MOB1**, wired to StarMap's Rust `starmap_bridge` C-ABI and Format v5 SQLite (`WAL + synchronous=FULL`) engine.

## Module Layout

- `mobile/android/core-bridge/` — Standalone Gradle 8.10.2 + Kotlin 2.0.21 + JNA 5.15.0 + `org.json` module that runs directly on JVM (Linux `ubuntu-latest` CI and Windows/macOS dev hosts) against the real native `starmap_bridge` cdylib:
  - `StarMapMobileBridge.kt` — JNA wrapper for `starmap_open_library`, `starmap_invoke`, `starmap_close_library`, `starmap_string_free`, `starmap_bridge_version` (`openLibrary`, `runtimeAudit`, `createLayer`, `upsertEntity`, `saveEntry`, `queryView`, `resolveEntryPosition`, `exportPortableBackup`, `closeLibrary`).
  - `OfflineCaptureController.kt` — Enforces v1.5 `MOB1` & `S2` invariants:
    - Controlled photo handle references only (`attachmentState = "local_registered"`, never raw photo bytes across the bridge, §4.1).
    - Graceful location-denied capture (`locationPermissionGranted = false` never blocks saving; inherits linked building position or enters `unplaced`).
    - Idempotent `requestId` replay across simulated OS process kills (zero duplicate entries).
    - Portable offline exchange backup export (`export_portable_backup` / `VACUUM INTO`) readable by Windows Desktop.
  - `Mob1OfflineCaptureTest.kt` — Automated JUnit 5 verification suite against the real native `starmap_bridge` library and real temporary Format v5 SQLite `.db` files seeded from `contracts/v15/fixtures/architecture.json`.
- `mobile/android/app/` — Jetpack Compose Material 3 Android application module structure:
  - `build.gradle.kts` — Android Compose module template referencing `:core-bridge`.
  - `src/main/AndroidManifest.xml` — Privacy-first manifest (no `ACCESS_BACKGROUND_LOCATION`, no broad media storage permissions; uses Android Photo Picker contract).
  - `ui/CaptureObservationScreen.kt` — Offline observation form with attachment state badge and graceful `"Location Denied — Saving Without GPS"` banner.
  - `ui/LayerListScreen.kt` — Layer/entry list with `All` / `Placed` / `Unplaced` filter chips.
  - `work/OfflineCaptureWorker.kt` — Idempotent WorkManager background media metadata / thumbnail preparation skeleton.

## Running `core-bridge` Tests on Linux CI (`ubuntu-latest`)

1. Build the Rust `starmap_bridge` release `cdylib` (`libstarmap_bridge.so`):

```bash
cargo build --manifest-path native/Cargo.toml --release
```

2. Run the `core-bridge` JUnit 5 suite against `libstarmap_bridge.so`:

```bash
cd mobile/android/core-bridge
gradle test --no-daemon -Djna.library.path="$PWD/../../../native/target/release" --info
```

On GitHub Actions (`ubuntu-latest`), with Java 17 and Gradle 8.10.2:

```bash
gradle test --no-daemon -Djna.library.path="$GITHUB_WORKSPACE/native/target/release" --info
```

### Running on Windows (Local Dev)

```powershell
cargo build --manifest-path native/Cargo.toml --release
Push-Location mobile\android\core-bridge
gradle test --no-daemon "-Djna.library.path=$PWD\..\..\..\native\target\release" --info
Pop-Location
```

## Verification Status (Honest Scope Boundary)

- **Verified via real Rust `starmap_bridge` + Format v5 SQLite on JVM:**
  - `core-bridge` JNA bindings, SQLite WAL-reset runtime audit (`walResetFixVerified == true`, `journalMode == "wal"`, `synchronous >= FULL`, `foreignKeys == 1`), `architecture.json` seeding, offline capture on Timber Pavilion with denied location permission + controlled photo handle (`local_registered`), simulated process kill (`closeLibrary` + fresh reopen on the same `.db` file), idempotent retry with zero duplicates (`S2`), unplaced fallback capture, inline `data:` URI rejection (§4.1), and portable backup export + readback verification.
- **Not yet executed in CI / requires Android SDK + NDK + physical device:**
  - Full Android APK compilation (`:app:assembleDebug`), `cargo-ndk` cross-compilation of `libstarmap_bridge.so` for `arm64-v8a` / `x86_64`, live Android Photo Picker intent flow, Compose UI instrumentation tests, WorkManager Doze-mode restart behavior, and physical Android device testing.
