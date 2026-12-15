# StarMap Phase 1 Interop Verification (`A1` + `F1`)

This directory hosts the cross-language interop suites for `native/bridge` (`starmap_bridge`), sharing deterministic synthetic fixtures from `contracts/v15/`.

## Build the Native Bridge Binary

```powershell
cargo test --manifest-path native/Cargo.toml
cargo build --manifest-path native/Cargo.toml --release
```

Produces `native/target/release/starmap_bridge.dll` (Windows), `libstarmap_bridge.so` (Linux/Android), or `libstarmap_bridge.dylib` (macOS).

## Verification Matrix

| Target | Entrypoint | Status on Windows Dev Host |
| --- | --- | --- |
| Rust Core (`domain` / `application` / `bridge`) | `cargo test --manifest-path native/Cargo.toml` | Compiled & verified |
| Live C-ABI (`starmap_bridge.dll` + `A1` fixtures + 1,000 roundtrips) | `python interop/abi-smoke/verify_cdylib.py` | Compiled & verified |
| C# (.NET 8 P/Invoke) | `dotnet run --project interop/csharp-tests` (with `starmap_bridge.dll` on PATH) | Generated, requires .NET 8 SDK |
| Kotlin (JVM / JNA) | `./gradlew test` in `interop/kotlin-tests` (with `-Djna.library.path=...`) | Generated, requires Gradle/Kotlin toolchain |
| Swift (macOS SPM) | `swift test` in `interop/swift-tests` (linking `libstarmap_bridge.dylib`) | Generated, unverified until macOS run |
