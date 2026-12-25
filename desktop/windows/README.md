# StarMap Native Windows Workspace (v1.5 Stage 2 — Track W1)

This directory contains the native Windows workspace core, automated E2E acceptance suite, and WinUI 3 XAML shell wired directly to `starmap_bridge.dll` (Rust Core + Format v5 SQLite).

## Projects

- **`StarMap.Windows.Core`** (`.NET 8.0` class library)
  - `BridgeModels.cs` & `StarMapNativeClient.cs`: strongly-typed C# P/Invoke client wrapping `starmap_bridge.dll` (`starmap_bridge_version`, `starmap_string_free`, `starmap_open_library`, `starmap_invoke`, `starmap_close_library`) with Format v5 `dbPath` persistence, SQLite runtime audit, layer/entity/entry CRUD, batch patch preview/apply, undo, map document upsert, and portable backup export.
  - `WorkspaceViewModel.cs`: observable workspace state implementing the `W1` workflow (synthetic architecture fixture seeding, single-field editing, atomic batch patching, keyboard `Ctrl+Z` undo, and selection-preserving Data Table ↔ Map surface switches).
- **`StarMap.Windows.Core.Tests`** (`.NET 8.0` console runner, zero NuGet dependencies)
  - `Program.cs`: live E2E `W1` acceptance suite exercising real `starmap_bridge.dll` + temporary Format v5 SQLite `.db` persistence, WAL-reset runtime audit, batch patch type-error rejection, placement + undo (`2 -> 3 -> 2`), map-switch selection continuity, portable backup export, and close/reopen durability.
- **`StarMap.Windows.App`** (`net8.0-windows10.0.19041.0` WinUI 3 shell)
  - 3-pane native desktop layout: Layer Rail + Virtualized Data Table + Record Inspector / Map Host panel.
  - Keyboard accelerators: `Ctrl+Z` (Undo), `Ctrl+S` (Save), `Ctrl+M` (Toggle Map).
  - Full `AutomationProperties.AutomationId` and `AutomationProperties.Name` UI Automation attributes.

## Build & Test (`StarMap.Windows.Core` + E2E Suite)

Prerequisites: Rust toolchain + `.NET 8 SDK` on Windows (`windows-latest`).

```powershell
# 1. Build the native Rust Format v5 SQLite bridge cdylib
cargo build --manifest-path native/Cargo.toml --release

# 2. Add native/target/release to PATH so P/Invoke resolves starmap_bridge.dll
$env:PATH = "$PWD\native\target\release;$env:PATH"

# 3. Run the W1 E2E acceptance test suite against real starmap_bridge.dll + temp .db
dotnet run --project desktop/windows/StarMap.Windows.Core.Tests/StarMap.Windows.Core.Tests.csproj -c Release
```

## Build WinUI 3 App Shell (`StarMap.Windows.App`)

```powershell
dotnet build desktop/windows/StarMap.Windows.App/StarMap.Windows.App.csproj -c Release -p:Platform=x64
```

## Candidate Packaging, Authenticode Signing & Upgrade/Rollback Verification (`AC_WIN`)

- `packaging/package-windows-candidate.ps1`: builds a versioned Windows x64 candidate bundle with `release-manifest.json` (SHA-256 of every file), zero-Esri asset audit, and Authenticode code signing (`-PfxPath`, `-CertificateThumbprint`, or in-memory `-SelfSignedTestCert` for CI).
- `packaging/verify-windows-install-upgrade-rollback.ps1`: executes an isolated end-to-end `AC_WIN` lifecycle check (clean install `v1` → Authenticode + SHA-256 tamper guard → offline SQLite v5 write → atomic upgrade `v1 → v2` → rollback `v2 → v1` → clean-directory portable restore).

```powershell
desktop/windows/packaging/verify-windows-install-upgrade-rollback.ps1 `
  -PayloadDir dist-candidate/windows-x64 `
  -FromVersion 1.5.0-rc1 `
  -ToVersion 1.5.1-rc2
```

## Status Note

- **`StarMap.Windows.Core` + `StarMap.Windows.Core.Tests`** require only the standard `.NET 8` SDK and `starmap_bridge.dll`, and are directly runnable on `windows-latest` CI without external NuGet packages or Windows App SDK workloads.
- **`StarMap.Windows.App`** (WinUI 3 unpackaged desktop shell) requires the **Windows App SDK 1.6** workload and Windows 10/11 SDK (`10.0.19041.0+`) to compile XAML and package locally or in a desktop build runner.
