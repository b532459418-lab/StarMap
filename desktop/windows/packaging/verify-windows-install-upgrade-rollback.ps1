<#
.SYNOPSIS
  End-to-end AC_WIN Windows candidate installation, Authenticode signing, tamper rejection,
  atomic upgrade (v1 -> v2), rollback (v2 -> v1), and clean-directory portable restore verification.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$PayloadDir,

  [string]$FromVersion = "1.5.0-rc1",

  [string]$ToVersion = "1.5.1-rc2",

  [string]$CommitSha = "local",

  [string]$ReportJsonPath = "",

  [switch]$SkipSelfSignedCert
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$packagerScript = Join-Path $scriptDir "package-windows-candidate.ps1"
if (-not (Test-Path $packagerScript)) {
  throw "Missing packager script: $packagerScript"
}

function Verify-InstalledBundle {
  param(
    [string]$InstallDir,
    [string]$ExpectedVersion,
    [bool]$ExpectSigned
  )
  $manifestPath = Join-Path $InstallDir "release-manifest.json"
  if (-not (Test-Path $manifestPath)) {
    throw "release-manifest.json missing in $InstallDir"
  }
  $manifest = Get-Content -Path $manifestPath -Raw | ConvertFrom-Json
  if ($manifest.version -ne $ExpectedVersion) {
    throw "Expected installed version '$ExpectedVersion', found '$($manifest.version)'"
  }
  $verifiedFiles = 0
  foreach ($entry in $manifest.files) {
    $full = Join-Path $InstallDir $entry.path
    if (-not (Test-Path $full)) {
      throw "Manifest file missing from install dir: $($entry.path)"
    }
    $actualHash = (Get-FileHash -Path $full -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $entry.sha256) {
      throw "SHA-256 mismatch on $($entry.path): expected $($entry.sha256), got $actualHash"
    }
    $verifiedFiles += 1
  }
  $verifiedSigs = @()
  if ($ExpectSigned) {
    foreach ($bin in @("StarMap.Windows.App.exe", "StarMap.Windows.AuditCli.exe", "starmap_bridge.dll")) {
      $sig = Get-AuthenticodeSignature -FilePath (Join-Path $InstallDir $bin)
      if ($null -eq $sig.SignerCertificate) {
        throw "Expected Authenticode signature on $bin but SignerCertificate is null (Status=$($sig.Status))"
      }
      if ($sig.Status -eq "HashMismatch" -or $sig.Status -eq "NotSigned") {
        throw "Authenticode signature invalid on $bin (Status=$($sig.Status))"
      }
      $verifiedSigs += [ordered]@{
        binary = $bin
        status = [string]$sig.Status
        thumbprint = $sig.SignerCertificate.Thumbprint
      }
    }
  }
  return [ordered]@{
    version = $manifest.version
    verifiedFileCount = $verifiedFiles
    signingMode = $manifest.signing.mode
    signatures = $verifiedSigs
  }
}

function Invoke-AuditLifecycle {
  param(
    [string]$InstallDir,
    [string]$Phase,
    [string]$DbPath,
    [string]$BackupPath,
    [int]$ExpectEntries
  )
  $auditExe = Join-Path $InstallDir "StarMap.Windows.AuditCli.exe"
  $prevPath = $env:PATH
  try {
    $env:PATH = "$InstallDir;$prevPath"
    $raw = & $auditExe --lifecycle-phase $Phase --db-path $DbPath --backup-path $BackupPath --expect-entries $ExpectEntries
    $exitCode = $LASTEXITCODE
  }
  finally {
    $env:PATH = $prevPath
  }
  $joined = ($raw | Out-String).Trim()
  if ($exitCode -ne 0) {
    throw "AuditCli phase '$Phase' failed (exit=$exitCode): $joined"
  }
  $parsed = $joined | ConvertFrom-Json
  if (-not $parsed.ok) {
    throw "AuditCli phase '$Phase' reported ok=false: $joined"
  }
  return $parsed
}

$workRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("starmap-ac-win-" + [Guid]::NewGuid().ToString("N").Substring(0, 10))
$packagesDir = Join-Path $workRoot "packages"
$installRoot = Join-Path $workRoot "install"
$currentDir = Join-Path $installRoot "current"
$previousDir = Join-Path $installRoot "previous"
$stagingDir = Join-Path $installRoot "staging"
$userDataDir = Join-Path $workRoot "user-data"
$cleanRestoreDir = Join-Path $workRoot "clean-restore"
$tamperDir = Join-Path $workRoot "tamper-probe"
$dbPath = Join-Path $userDataDir "workspace-v5.db"
$backupPath = Join-Path $userDataDir "portable-backup.db"

$useSelfSigned = -not $SkipSelfSignedCert

try {
  New-Item -ItemType Directory -Path $packagesDir,$installRoot,$userDataDir,$cleanRestoreDir,$tamperDir -Force | Out-Null

  # 1. Package v1 and v2 versioned Windows candidates (using in-memory ephemeral code-signing certs; zero cert store writes)
  $pkgV1Args = @{
    PayloadDir = $PayloadDir
    OutputDir = $packagesDir
    Version = $FromVersion
    CommitSha = $CommitSha
  }
  $pkgV2Args = @{
    PayloadDir = $PayloadDir
    OutputDir = $packagesDir
    Version = $ToVersion
    CommitSha = $CommitSha
  }
  if ($useSelfSigned) {
    $pkgV1Args.SelfSignedTestCert = $true
    $pkgV2Args.SelfSignedTestCert = $true
  }

  $pkgV1 = (& $packagerScript @pkgV1Args | Out-String) | ConvertFrom-Json
  $pkgV2 = (& $packagerScript @pkgV2Args | Out-String) | ConvertFrom-Json

  # 2. Clean install v1 from its versioned ZIP archive
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($pkgV1.zipPath, $currentDir)
  $v1Verify = Verify-InstalledBundle -InstallDir $currentDir -ExpectedVersion $FromVersion -ExpectSigned $useSelfSigned

  # 3. Tamper detection check: mutate 1 byte in the PE executable body & assert SHA-256 + Authenticode HashMismatch
  Copy-Item -Path (Join-Path $currentDir "*") -Destination $tamperDir -Recurse -Force
  $tamperedExe = Join-Path $tamperDir "StarMap.Windows.AuditCli.exe"
  $bytes = [System.IO.File]::ReadAllBytes($tamperedExe)
  $tamperOffset = [Math]::Min(1024, $bytes.Length - 1)
  $bytes[$tamperOffset] = $bytes[$tamperOffset] -bxor 0xFF
  [System.IO.File]::WriteAllBytes($tamperedExe, $bytes)

  $manifestTamperCaught = $false
  try {
    Verify-InstalledBundle -InstallDir $tamperDir -ExpectedVersion $FromVersion -ExpectSigned $false | Out-Null
  } catch {
    $manifestTamperCaught = $true
  }
  $sigTamperStatus = [string](Get-AuthenticodeSignature -FilePath $tamperedExe).Status
  $sigTamperCaught = (-not $useSelfSigned) -or ($sigTamperStatus -eq "HashMismatch")
  if (-not $manifestTamperCaught -or -not $sigTamperCaught) {
    throw "Tamper detection failed (manifestTamperCaught=$manifestTamperCaught, sigTamperStatus=$sigTamperStatus)"
  }

  # 4. Offline install-phase SQLite Format v5 write + portable backup on v1
  $installAudit = Invoke-AuditLifecycle -InstallDir $currentDir -Phase "install" -DbPath $dbPath -BackupPath $backupPath -ExpectEntries 1

  # 5. Atomic upgrade v1 -> v2 (preserving previous/ for rollback and leaving user-data untouched)
  [System.IO.Compression.ZipFile]::ExtractToDirectory($pkgV2.zipPath, $stagingDir)
  $v2StageVerify = Verify-InstalledBundle -InstallDir $stagingDir -ExpectedVersion $ToVersion -ExpectSigned $useSelfSigned
  if (Test-Path $previousDir) { Remove-Item -Path $previousDir -Recurse -Force }
  Move-Item -Path $currentDir -Destination $previousDir
  Move-Item -Path $stagingDir -Destination $currentDir
  $v2Verify = Verify-InstalledBundle -InstallDir $currentDir -ExpectedVersion $ToVersion -ExpectSigned $useSelfSigned

  # Run v2 binary against existing v1 user database (verifies v1 record survived + writes v2 record)
  $upgradeAudit = Invoke-AuditLifecycle -InstallDir $currentDir -Phase "upgrade" -DbPath $dbPath -BackupPath $backupPath -ExpectEntries 2

  # 6. Atomic rollback v2 -> v1 (restore previous/ back to current/, preserving user-data)
  $failedDir = Join-Path $installRoot "rolled-back-v2"
  Move-Item -Path $currentDir -Destination $failedDir
  Move-Item -Path $previousDir -Destination $currentDir
  $rollbackVerify = Verify-InstalledBundle -InstallDir $currentDir -ExpectedVersion $FromVersion -ExpectSigned $useSelfSigned

  # Run rolled-back v1 binary against existing user database (verifies v1 + v2 survived + writes post-rollback record)
  $rollbackAudit = Invoke-AuditLifecycle -InstallDir $currentDir -Phase "rollback" -DbPath $dbPath -BackupPath $backupPath -ExpectEntries 3

  # 7. Clean-directory restore from portable backup
  $cleanBackupCopy = Join-Path $cleanRestoreDir "restored-v5.db"
  Copy-Item -Path $backupPath -Destination $cleanBackupCopy -Force
  $restoreAudit = Invoke-AuditLifecycle -InstallDir $currentDir -Phase "restore" -DbPath $dbPath -BackupPath $cleanBackupCopy -ExpectEntries 2

  $report = [ordered]@{
    ok = $true
    verifiedAtUtc = (Get-Date).ToUniversalTime().ToString("O")
    fromVersion = $FromVersion
    toVersion = $ToVersion
    signingMode = if ($useSelfSigned) { "self_signed_test" } else { "unsigned" }
    packages = [ordered]@{
      v1ZipSha256 = $pkgV1.zipSha256
      v2ZipSha256 = $pkgV2.zipSha256
      fileCount = $pkgV1.fileCount
    }
    tamperGuard = [ordered]@{
      manifestMismatchDetected = $manifestTamperCaught
      authenticodeStatus = $sigTamperStatus
      authenticodeMismatchDetected = $sigTamperCaught
    }
    installPhase = [ordered]@{
      version = $v1Verify.version
      sqliteVersion = $installAudit.sqliteVersion
      journalMode = $installAudit.journalMode
      synchronousMode = $installAudit.synchronousMode
      walResetGuardPassed = $installAudit.walResetGuardPassed
      entryCount = $installAudit.entryCount
      portableBackupVerified = $installAudit.portableBackupVerified
    }
    upgradePhase = [ordered]@{
      version = $v2Verify.version
      stagedFilesVerified = $v2StageVerify.verifiedFileCount
      entryCount = $upgradeAudit.entryCount
      reopenVerified = $upgradeAudit.reopenVerified
      portableBackupVerified = $upgradeAudit.portableBackupVerified
    }
    rollbackPhase = [ordered]@{
      version = $rollbackVerify.version
      entryCount = $rollbackAudit.entryCount
      reopenVerified = $rollbackAudit.reopenVerified
      sqliteVersion = $rollbackAudit.sqliteVersion
      journalMode = $rollbackAudit.journalMode
      synchronousMode = $rollbackAudit.synchronousMode
    }
    cleanDirectoryRestore = [ordered]@{
      entryCount = $restoreAudit.entryCount
      reopenVerified = $restoreAudit.reopenVerified
      portableBackupVerified = $restoreAudit.portableBackupVerified
    }
  }

  $json = $report | ConvertTo-Json -Depth 8
  if (-not [string]::IsNullOrWhiteSpace($ReportJsonPath)) {
    $parent = Split-Path -Parent $ReportJsonPath
    if (-not [string]::IsNullOrWhiteSpace($parent)) {
      New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    $json | Set-Content -Path $ReportJsonPath -Encoding UTF8
  }
  Write-Output $json
}
finally {
  if (Test-Path $workRoot) {
    Remove-Item -Path $workRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
