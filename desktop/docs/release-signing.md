# StarMap Desktop Release Slimming, Signing & Notarization Runbook

## 1. Installer Size Budget (Windows x64)

- **Baseline (0.1.6 / 0.1.7 prototype)**: `425–443 MiB` setup `.exe` (`~492 MiB` unpacked, `20,731` files).
  - Bundled offline `WebView2-x64.exe` (`280.7 MiB`)
  - Full Vite dev `01_Web/node_modules` (`380.7 MiB` unpacked, `20,135` files)
  - Debug `StarMap.exe` (`13.94 MiB`)
  - Uncompressed NSIS (`SetCompress off`) wrapping gzip tar (`payload.tar.gz`)
- **Slim Release Budget**: **`<= 120 MiB`** (`build-windows-slim.mjs` enforces this hard gate automatically).
  - Prebuilt `01_Web/dist-desktop` served directly by native `node:http` (`desktop/desktop-static-server.mjs`), removing Vite/TypeScript/Playwright/ESLint/Cesium sources from the payload.
  - Pruned server-only `node_modules` (`sharp`, `undici`, `world-countries` without unused `data/` GeoJSON polygons).
  - Stripped Cargo `--release` `StarMap.exe` (`opt-level = "z"`, `lto = true`, `strip = true`).
  - NSIS solid LZMA (`SetCompressor /SOLID lzma`) + WebView2 registry detection with lightweight Evergreen Bootstrapper / on-demand fallback.

### Build Command

```powershell
node desktop/scripts/build-windows-slim.mjs --version 0.1.8 --sign-dry-run
```

Optional enterprise offline WebView2 build (embeds offline installer only when explicitly requested):

```powershell
node desktop/scripts/build-windows-slim.mjs --version 0.1.8 --webview2-installer path\to\WebView2-x64.exe --max-mib 360
```

## 2. Windows Authenticode Signing

`desktop/scripts/sign-windows-release.mjs` signs **both** `StarMap.exe` (before NSIS packaging) and `StarMap-<version>-x64-setup.exe` (after NSIS packaging) using SHA-256 + RFC3161 timestamping and verifies each signature with `signtool verify /pa /v`.

### Required CI / Release Environment Variables

Provide **one** of the following credential modes:

1. **PFX / PKCS#12 Certificate (OV / CI secret)**
   - `STARMAP_WIN_CERT_PFX`: Absolute path to `.pfx` file
   - `STARMAP_WIN_CERT_PASSWORD`: PFX passphrase
2. **Hardware Token / Windows Certificate Store (EV / HSM)**
   - `STARMAP_WIN_CERT_SHA1`: Certificate SHA-1 thumbprint
   - `STARMAP_WIN_CERT_STORE` (optional): Certificate store name (default `My`)

Optional overrides:
- `STARMAP_TIMESTAMP_URL`: RFC3161 timestamp server (default `http://timestamp.digicert.com`)
- `STARMAP_SIGNTOOL_PATH`: Explicit path to `signtool.exe` (auto-discovered from Windows 10/11 SDK by default)

### Dry-Run & Real Execution

```powershell
# Verify signtool discovery & planned commands without a certificate:
node desktop/scripts/sign-windows-release.mjs --dry-run path\to\StarMap.exe path\to\StarMap-0.1.8-x64-setup.exe

# Real signing (requires credentials above):
node desktop/scripts/build-windows-slim.mjs --version 0.1.8 --sign
```

## 3. macOS Code Signing & Notarization (Template for `laterPlatformClients`)

When building the macOS `.app` / `.dmg` release on a macOS runner:

1. Import Developer ID Application certificate (`APPLE_CERTIFICATE_P12_BASE64`, `APPLE_CERTIFICATE_PASSWORD`) into a temporary keychain.
2. Sign inner Node runtime & native addons first, then sign the `.app` bundle with hardened runtime:
   ```bash
   codesign --force --options runtime --timestamp --sign "$APPLE_SIGNING_IDENTITY" "StarMap.app/Contents/Resources/runtime/node"
   codesign --force --deep --options runtime --timestamp --sign "$APPLE_SIGNING_IDENTITY" "StarMap.app"
   ```
3. Submit `.dmg` to Apple Notary Service and staple the ticket:
   ```bash
   xcrun notarytool submit "StarMap-${VERSION}-universal.dmg" \
     --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --wait
   xcrun stapler staple "StarMap-${VERSION}-universal.dmg"
   spctl --assess --type execute --verbose "StarMap.app"
   ```
