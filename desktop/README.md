# StarMap Desktop for Windows

This Windows x64 prototype opens the existing StarMap personal editor in a Tauri WebView2 window. The desktop process starts and stops its Node service and listens on `127.0.0.1:19261`. It stores the SQLite library, media and WebView2 data under `%LOCALAPPDATA%\StarMap Desktop Prototype Data`. Set `STARMAP_PACKAGE_PROFILE` to a separate absolute directory to open an isolated library. Keep the profile outside the installation.

The desktop bridge handles adding Want to Go items, saving their notes, changing visibility, and deleting hidden items. Marking a place as visited and editing photos use the existing local editor endpoints. Journey timeline cards open the city's photos or take you to the city editor when its gallery is empty.

## Build a slim release installer (recommended)

Use `desktop/scripts/build-windows-slim.mjs` to build a stripped `--release` `StarMap.exe`, a prebuilt `01_Web/dist-desktop` bundle (zero Vite runtime), pruned server-only `node_modules`, and an LZMA-compressed NSIS installer enforced against the `<= 120 MiB` size budget:

```powershell
node desktop/scripts/build-windows-slim.mjs --version 0.1.8 --sign-dry-run
```

See [desktop/docs/release-signing.md](./docs/release-signing.md) for Windows Authenticode (`signtool.exe`) and macOS notarization configuration.

## Build a local payload (legacy dev workflow)

Use Windows x64, the MSVC Rust toolchain, Node.js 24, and WebView2. From the repository root, build the Tauri host and stage the committed Web app in a fresh directory outside the source tree.

```powershell
cargo build --manifest-path desktop/native/Cargo.toml --locked --bin starmap-managed-spike

$stage = 'C:\starmap-desktop-payload'
New-Item -ItemType Directory -Path $stage
git archive --format=tar --output="$stage.tar" HEAD 01_Web desktop/desktop-service.mjs LICENSE NOTICE.md THIRD_PARTY_NOTICES.md
tar.exe -xf "$stage.tar" -C $stage
Move-Item "$stage\desktop\desktop-service.mjs" "$stage\desktop-service.mjs"
Push-Location "$stage\01_Web"
npm ci --include=dev
Pop-Location

Copy-Item desktop/native/target/debug/starmap-managed-spike.exe "$stage\StarMap.exe"
New-Item -ItemType Directory -Path "$stage\runtime"
Set-Content -LiteralPath "$stage\version.txt" -Value '0.1.1'
```

Place the Windows x64 Node distribution's `node.exe` and license file under `runtime`. For a self-contained package, place the x64 Visual C++ runtime files `vcruntime140.dll` and `vcruntime140_1.dll` alongside `StarMap.exe`. With WebView2 installed, the staged `StarMap.exe` can open its own desktop profile.

## Build the offline installer

Run the commands below from `desktop/installer` with NSIS 3 and the x64 WebView2 offline installer available. Use the staged directory above as the payload source.

```powershell
New-Item -ItemType Directory -Path inputs,packages -Force
tar.exe -czf inputs/payload.tar.gz -C $stage .
Set-Content -LiteralPath inputs/version-0.1.1.txt -Value '0.1.1'
# Place the x64 WebView2 offline installer at inputs/WebView2-x64.exe.
makensis /DPACKAGE_VERSION=0.1.1 StarMap.nsi
```

The installer writes `packages/StarMap-0.1.1-x64-setup.exe`. Upgrades replace the installed payload and leave the data profile in its separate directory.

## Back up or restore a library

Use the existing [SQLite backup and restore commands](../docs/local-backup.md#new-library-storebackup-storerestore) from `01_Web`. For backup, point `STARMAP_PRIVATE_ROOT` at the desktop profile's `library` directory. For recovery, set `--to` to the `library` child of a new desktop profile. Open the recovered library by launching the desktop app with `STARMAP_PACKAGE_PROFILE` set to that new profile.
