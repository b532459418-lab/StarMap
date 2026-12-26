<#
.SYNOPSIS
  Packages, hashes, audits, and optionally Authenticode-signs a versioned StarMap Windows x64 candidate bundle.
.DESCRIPTION
  Produces a reproducible directory + ZIP candidate with release-manifest.json (SHA-256 of every file),
  verifies zero unverified Esri tile URLs in bundled Assets, and signs primary executables/DLLs using either
  a supplied Authenticode certificate (-CertificateThumbprint / -PfxPath) or an ephemeral self-signed test
  certificate (-SelfSignedTestCert) for CI & local AC_WIN lifecycle verification.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$PayloadDir,

  [Parameter(Mandatory = $true)]
  [string]$OutputDir,

  [Parameter(Mandatory = $true)]
  [string]$Version,

  [string]$CommitSha = "local",

  [string]$CertificateThumbprint = "",

  [string]$PfxPath = "",

  [SecureString]$PfxPassword = $null,

  [switch]$SelfSignedTestCert,

  [switch]$SkipZip
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$resolvedPayload = (Resolve-Path -Path $PayloadDir).Path
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
$resolvedOutput = (Resolve-Path -Path $OutputDir).Path

$bundleName = "StarMap-Windows-x64-v$Version"
$bundleDir = Join-Path $resolvedOutput $bundleName
if (Test-Path $bundleDir) {
  Remove-Item -Path $bundleDir -Recurse -Force
}
New-Item -ItemType Directory -Path $bundleDir -Force | Out-Null

# 1. Copy compiled candidate payload cleanly
Copy-Item -Path (Join-Path $resolvedPayload "*") -Destination $bundleDir -Recurse -Force

# 2. Audit required binaries & MIT map-host assets
$requiredFiles = @(
  "StarMap.Windows.App.exe",
  "StarMap.Windows.AuditCli.exe",
  "starmap_bridge.dll",
  "Assets/starmap-map-host.html",
  "Assets/starmap-ui.css",
  "Assets/starmap-workspace.js",
  "Assets/starmap-beta-edit.js",
  "Assets/starmap-local-io.js",
  "Assets/starmap-local-doc-parsers.js",
  "Assets/starmap-ui.js",
  "Assets/vendor/maplibre-gl.js",
  "Assets/vendor/pmtiles.js",
  "Assets/vendor/world-countries-110m.js"
)
foreach ($rel in $requiredFiles) {
  $full = Join-Path $bundleDir $rel
  if (-not (Test-Path $full)) {
    throw "Required Windows candidate payload file missing: $rel"
  }
}

# 3. Verify zero unverified Esri tile URLs in bundled assets
$esriHits = @()
Get-ChildItem -Path (Join-Path $bundleDir "Assets") -Recurse -Include *.js,*.html,*.css -File | ForEach-Object {
  $text = Get-Content -Path $_.FullName -Raw
  if ($text -match "arcgisonline\.com") {
    $esriHits += $_.FullName.Substring($bundleDir.Length + 1).Replace("\", "/")
  }
}
if ($esriHits.Count -gt 0) {
  throw "Unverified Esri tile URL detected in bundled assets: $($esriHits -join ', ')"
}

function New-EphemeralCodeSigningCertificate {
  param([string]$SubjectName)
  $rsa = [System.Security.Cryptography.RSA]::Create(2048)
  $req = New-Object System.Security.Cryptography.X509Certificates.CertificateRequest(
    $SubjectName,
    $rsa,
    [System.Security.Cryptography.HashAlgorithmName]::SHA256,
    [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
  )
  $ekuOids = New-Object System.Security.Cryptography.OidCollection
  [void]$ekuOids.Add("1.3.6.1.5.5.7.3.3") # Code Signing EKU
  $req.CertificateExtensions.Add(
    (New-Object System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension($ekuOids, $false))
  )
  $req.CertificateExtensions.Add(
    (New-Object System.Security.Cryptography.X509Certificates.X509KeyUsageExtension(
      [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature,
      $false
    ))
  )
  $ephemeralPass = [Guid]::NewGuid().ToString("N")
  $rawCert = $req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddDays(1))
  $pfxBytes = $rawCert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $ephemeralPass)
  $rawCert.Dispose()
  $rsa.Dispose()
  return New-Object System.Security.Cryptography.X509Certificates.X509Certificate2(
    $pfxBytes,
    $ephemeralPass,
    [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable
  )
}

# 4. Authenticode code signing (production cert or in-memory ephemeral self-signed test cert)
$signingMode = "unsigned"
$cert = $null
$signedBinaries = @()
$signTargets = @("StarMap.Windows.App.exe", "StarMap.Windows.AuditCli.exe", "starmap_bridge.dll")

try {
  if (-not [string]::IsNullOrWhiteSpace($PfxPath)) {
    if (-not (Test-Path $PfxPath)) { throw "PFX file not found: $PfxPath" }
    $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2
    $cert.Import((Resolve-Path $PfxPath).Path, $PfxPassword, [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable)
    $signingMode = "pfx_certificate"
  } elseif (-not [string]::IsNullOrWhiteSpace($CertificateThumbprint)) {
    $cert = Get-Item "Cert:\CurrentUser\My\$CertificateThumbprint" -ErrorAction SilentlyContinue
    if (-not $cert) {
      $cert = Get-Item "Cert:\LocalMachine\My\$CertificateThumbprint" -ErrorAction SilentlyContinue
    }
    if (-not $cert) { throw "Certificate thumbprint not found in CurrentUser/LocalMachine My store: $CertificateThumbprint" }
    $signingMode = "store_certificate"
  } elseif ($SelfSignedTestCert) {
    $cert = New-EphemeralCodeSigningCertificate -SubjectName "CN=StarMap Local Candidate Test Signing ($Version)"
    $signingMode = "self_signed_test"
  }

  if ($null -ne $cert) {
    foreach ($relBin in $signTargets) {
      $binPath = Join-Path $bundleDir $relBin
      $null = Set-AuthenticodeSignature -FilePath $binPath -Certificate $cert -HashAlgorithm SHA256
      $verify = Get-AuthenticodeSignature -FilePath $binPath
      if ($null -eq $verify.SignerCertificate) {
        throw "Authenticode signature missing SignerCertificate on $relBin (Status=$($verify.Status))"
      }
      if ($verify.Status -eq "HashMismatch" -or $verify.Status -eq "NotSigned") {
        throw "Authenticode signature verification failed on $relBin (Status=$($verify.Status))"
      }
      $signedBinaries += [ordered]@{
        path = $relBin
        status = [string]$verify.Status
        thumbprint = $verify.SignerCertificate.Thumbprint
        subject = $verify.SignerCertificate.Subject
      }
    }
  }
}
finally {
  if ($signingMode -eq "self_signed_test" -and $null -ne $cert) {
    $cert.Dispose()
  }
}

# 5. Build release-manifest.json with SHA-256 of EVERY packaged file
$fileEntries = @()
Get-ChildItem -Path $bundleDir -Recurse -File | Sort-Object FullName | ForEach-Object {
  $relPath = $_.FullName.Substring($bundleDir.Length + 1).Replace("\", "/")
  if ($relPath -eq "release-manifest.json") { return }
  $hash = (Get-FileHash -Path $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  $fileEntries += [ordered]@{
    path = $relPath
    bytes = [long]$_.Length
    sha256 = $hash
  }
}

$manifest = [ordered]@{
  schemaVersion = 1
  product = "StarMap.Windows"
  version = $Version
  commitSha = $CommitSha
  architecture = "x64"
  builtAtUtc = (Get-Date).ToUniversalTime().ToString("O")
  esriLeakCount = 0
  signing = [ordered]@{
    signed = ($signingMode -ne "unsigned")
    mode = $signingMode
    thumbprint = if ($null -ne $cert) { $cert.Thumbprint } else { $null }
    subject = if ($null -ne $cert) { $cert.Subject } else { $null }
    binaries = $signedBinaries
  }
  fileCount = $fileEntries.Count
  files = $fileEntries
}

$manifestPath = Join-Path $bundleDir "release-manifest.json"
$manifest | ConvertTo-Json -Depth 8 | Set-Content -Path $manifestPath -Encoding UTF8

# 6. Optional versioned ZIP archive + SHA-256 sidecar
$zipPath = $null
$zipSha256 = $null
if (-not $SkipZip) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zipPath = Join-Path $resolvedOutput "$bundleName.zip"
  if (Test-Path $zipPath) { Remove-Item -Path $zipPath -Force }
  [System.IO.Compression.ZipFile]::CreateFromDirectory(
    $bundleDir,
    $zipPath,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $false
  )
  $zipSha256 = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  "$zipSha256  $bundleName.zip" | Set-Content -Path "$zipPath.sha256" -Encoding ASCII
}

$summary = [ordered]@{
  ok = $true
  version = $Version
  bundleDir = $bundleDir
  manifestPath = $manifestPath
  fileCount = $fileEntries.Count
  signingMode = $signingMode
  signedBinaryCount = $signedBinaries.Count
  zipPath = $zipPath
  zipSha256 = $zipSha256
}
$summary | ConvertTo-Json -Depth 6
