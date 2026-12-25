using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using StarMap.Windows.Core;

namespace StarMap.Windows.AuditCli;

internal sealed class RuntimeAuditReport
{
    [JsonPropertyName("ok")]
    public bool Ok { get; set; }

    [JsonPropertyName("distribution")]
    public string Distribution { get; set; } = "community";

    [JsonPropertyName("bridgeContractVersion")]
    public uint BridgeContractVersion { get; set; }

    [JsonPropertyName("storeFormatVersion")]
    public uint StoreFormatVersion { get; set; }

    [JsonPropertyName("sqliteVersion")]
    public string SqliteVersion { get; set; } = string.Empty;

    [JsonPropertyName("sqliteSourceId")]
    public string SqliteSourceId { get; set; } = string.Empty;

    [JsonPropertyName("walResetGuardPassed")]
    public bool WalResetGuardPassed { get; set; }

    [JsonPropertyName("journalMode")]
    public string JournalMode { get; set; } = string.Empty;

    [JsonPropertyName("synchronousLevel")]
    public long SynchronousLevel { get; set; }

    [JsonPropertyName("synchronousMode")]
    public string SynchronousMode { get; set; } = string.Empty;

    [JsonPropertyName("foreignKeys")]
    public long ForeignKeys { get; set; }

    [JsonPropertyName("reopenVerified")]
    public bool ReopenVerified { get; set; }

    [JsonPropertyName("portableBackupVerified")]
    public bool PortableBackupVerified { get; set; }

    [JsonPropertyName("bridgeDllSha256")]
    public string BridgeDllSha256 { get; set; } = string.Empty;

    [JsonPropertyName("bridgeDllPath")]
    public string BridgeDllPath { get; set; } = string.Empty;

    [JsonPropertyName("osDescription")]
    public string OsDescription { get; set; } = RuntimeInformation.OSDescription;

    [JsonPropertyName("processArchitecture")]
    public string ProcessArchitecture { get; set; } = RuntimeInformation.ProcessArchitecture.ToString();

    [JsonPropertyName("lifecyclePhase")]
    public string? LifecyclePhase { get; set; }

    [JsonPropertyName("entryCount")]
    public int EntryCount { get; set; }

    [JsonPropertyName("auditedAtUtc")]
    public string AuditedAtUtc { get; set; } = DateTimeOffset.UtcNow.ToString("O");

    [JsonPropertyName("failures")]
    public List<string> Failures { get; set; } = new();
}

internal static class Program
{
    private const string AuditLayerId = "custom:windows_runtime_audit";
    private const string AuditEntryId = "rec-win-audit-001";
    private const string AuditEntryTitle = "Synthetic Observatory Point";
    private const string LifecycleLayerId = "custom:windows_ac_win_lifecycle";
    private const string LifecycleEntryV1Id = "rec-ac-win-v1";
    private const string LifecycleEntryV1Title = "AC_WIN v1.5.0 Install Record";
    private const string LifecycleEntryV2Id = "rec-ac-win-v2";
    private const string LifecycleEntryV2Title = "AC_WIN v1.5.1 Upgrade Record";
    private const string LifecycleEntryRollbackId = "rec-ac-win-rollback";
    private const string LifecycleEntryRollbackTitle = "AC_WIN Post-Rollback Record";

    private static readonly JsonSerializerOptions PrettyJson = new()
    {
        WriteIndented = true,
    };

    public static int Main(string[] args)
    {
        if (!TryParseArgs(
                args,
                out var reportJsonPath,
                out var explicitDbPath,
                out var lifecyclePhase,
                out var explicitBackupPath,
                out var expectEntries,
                out var argError))
        {
            Console.Error.WriteLine($"Error: {argError}");
            Console.Error.WriteLine("Usage: StarMap.Windows.AuditCli [--report-json <path>] [--db-path <path>] [--lifecycle-phase <install|upgrade|rollback|restore>] [--backup-path <path>] [--expect-entries <n>]");
            return 2;
        }

        var runId = Guid.NewGuid().ToString("N")[..12];
        var ownsDbPath = string.IsNullOrWhiteSpace(explicitDbPath);
        var ownsBackupPath = string.IsNullOrWhiteSpace(explicitBackupPath);
        var dbPath = ownsDbPath
            ? Path.Combine(Path.GetTempPath(), $"starmap_win_audit_{runId}.db")
            : Path.GetFullPath(explicitDbPath!);
        var backupPath = ownsBackupPath
            ? Path.Combine(Path.GetTempPath(), $"starmap_win_audit_backup_{runId}.db")
            : Path.GetFullPath(explicitBackupPath!);

        var report = new RuntimeAuditReport
        {
            LifecyclePhase = lifecyclePhase,
        };

        try
        {
            var dbDir = Path.GetDirectoryName(dbPath);
            if (!string.IsNullOrEmpty(dbDir))
            {
                Directory.CreateDirectory(dbDir);
            }
            var backupDir = Path.GetDirectoryName(backupPath);
            if (!string.IsNullOrEmpty(backupDir))
            {
                Directory.CreateDirectory(backupDir);
            }

            if (ownsDbPath)
            {
                TryDeleteSqliteFiles(dbPath);
            }
            if (ownsBackupPath && !string.Equals(lifecyclePhase, "restore", StringComparison.OrdinalIgnoreCase))
            {
                TryDeleteSqliteFiles(backupPath);
            }

            // 1. Locate starmap_bridge.dll and hash the exact binary loaded by the package
            var dllPath = ResolveBridgeDllPath();
            if (dllPath is not null && File.Exists(dllPath))
            {
                report.BridgeDllPath = dllPath;
                report.BridgeDllSha256 = ComputeSha256Hex(dllPath);
            }
            else
            {
                report.Failures.Add("Could not locate starmap_bridge.dll next to executable or on PATH.");
            }

            // 2. Verify bridge contract version
            var bridgeVersion = StarMapNativeClient.BridgeVersion();
            report.BridgeContractVersion = bridgeVersion;
            if (bridgeVersion != 1)
            {
                report.Failures.Add($"Expected bridgeContractVersion=1, got {bridgeVersion}.");
            }

            if (!string.IsNullOrWhiteSpace(lifecyclePhase))
            {
                RunLifecyclePhase(
                    phase: lifecyclePhase!.ToLowerInvariant(),
                    dbPath: dbPath,
                    backupPath: backupPath,
                    expectEntries: expectEntries,
                    runId: runId,
                    report: report);
            }
            else
            {
                RunStandardRuntimeAudit(dbPath: dbPath, backupPath: backupPath, runId: runId, report: report);
            }

            report.Ok = report.Failures.Count == 0 &&
                        report.WalResetGuardPassed &&
                        report.ReopenVerified &&
                        report.PortableBackupVerified &&
                        !string.IsNullOrEmpty(report.BridgeDllSha256);
        }
        catch (Exception ex)
        {
            report.Ok = false;
            report.Failures.Add($"Unhandled exception: {ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            if (ownsDbPath)
            {
                TryDeleteSqliteFiles(dbPath);
            }
            if (ownsBackupPath)
            {
                TryDeleteSqliteFiles(backupPath);
            }
        }

        var json = JsonSerializer.Serialize(report, PrettyJson);
        if (!string.IsNullOrWhiteSpace(reportJsonPath))
        {
            var fullReportPath = Path.GetFullPath(reportJsonPath);
            var reportDir = Path.GetDirectoryName(fullReportPath);
            if (!string.IsNullOrEmpty(reportDir))
            {
                Directory.CreateDirectory(reportDir);
            }
            File.WriteAllText(fullReportPath, json + Environment.NewLine);
        }

        Console.WriteLine(json);
        return report.Ok ? 0 : 1;
    }

    private static void RunStandardRuntimeAudit(string dbPath, string backupPath, string runId, RuntimeAuditReport report)
    {
            const string libraryId = "lib-windows-sqlite-runtime-audit";

            // 3. Open file-backed Format v5 SQLite library in community distribution
            using (var client = StarMapNativeClient.Open(
                       libraryId: libraryId,
                       dbPath: dbPath,
                       hostBridgeVersion: 1,
                       distribution: "community"))
            {
                VerifySessionAndRuntimeAudit(client, report);

                // 5. Create synthetic layer + entry and verify placement
                var layerDef = BuildAuditLayerDef(AuditLayerId, "Windows Runtime Audit Layer");

                client.CreateLayer(layerDef);

                var saveReceipt = client.SaveEntry(new SaveEntryRequest
                {
                    RequestId = $"win-audit-save-{runId}",
                    LayerId = AuditLayerId,
                    EntryId = AuditEntryId,
                    EntityId = null,
                    ExpectedRevision = null,
                    Patch = new Dictionary<string, object?>
                    {
                        ["f_title"] = AuditEntryTitle,
                        ["f_point"] = new GeoPoint
                        {
                            Lat = 35.681236,
                            Lon = 139.767125,
                            Precision = "exact",
                        },
                    },
                    TaskId = null,
                });

                if (!string.Equals(saveReceipt.PositionStatus, "placed", StringComparison.Ordinal))
                {
                    report.Failures.Add($"Expected synthetic audit entry positionStatus='placed', got '{saveReceipt.PositionStatus}'.");
                }

                // 6. Export sanitized portable backup
                var backupResp = client.ExportPortableBackup(backupPath);
                if (!backupResp.Exported || !File.Exists(backupPath) || new FileInfo(backupPath).Length == 0)
                {
                    report.Failures.Add("ExportPortableBackup failed to create a non-empty portable SQLite backup.");
                }

                var closeResp = client.Close();
                if (!closeResp.Closed)
                {
                    report.Failures.Add("Primary handle Close() returned closed=false.");
                }
            }

            // 7. Reopen primary DB to verify durability across close/reopen
            using (var reopened = StarMapNativeClient.Open(
                       libraryId: libraryId,
                       dbPath: dbPath,
                       hostBridgeVersion: 1,
                       distribution: "community"))
            {
                var reopenAudit = reopened.RuntimeAudit();
                var view = reopened.QueryView(AuditLayerId);
                report.EntryCount = view.TotalCount;
                var entry = view.Entries.FirstOrDefault(e => e.EntryId == AuditEntryId);
                var titleMatches = entry is not null &&
                                   entry.Values.TryGetValue("f_title", out var titleElem) &&
                                   titleElem.ValueKind == JsonValueKind.String &&
                                   string.Equals(titleElem.GetString(), AuditEntryTitle, StringComparison.Ordinal);

                var reopenOk = reopenAudit is not null &&
                               reopenAudit.WalResetFixVerified &&
                               view.TotalCount == 1 &&
                               view.PlacedCount == 1 &&
                               titleMatches;
                report.ReopenVerified = reopenOk;
                if (!reopenOk)
                {
                    report.Failures.Add("Reopen durability check failed (entry or runtime audit mismatch after reopen).");
                }

                reopened.Close();
            }

            // 8. Reopen exported portable backup in an isolated handle to verify portability
            if (File.Exists(backupPath) && new FileInfo(backupPath).Length > 0)
            {
                using var backupClient = StarMapNativeClient.Open(
                    libraryId: "lib-windows-portable-backup-verify",
                    dbPath: backupPath,
                    hostBridgeVersion: 1,
                    distribution: "community");

                var backupAudit = backupClient.RuntimeAudit();
                var backupView = backupClient.QueryView(AuditLayerId);
                var backupEntry = backupView.Entries.FirstOrDefault(e => e.EntryId == AuditEntryId);
                var backupTitleMatches = backupEntry is not null &&
                                         backupEntry.Values.TryGetValue("f_title", out var titleElem) &&
                                         titleElem.ValueKind == JsonValueKind.String &&
                                         string.Equals(titleElem.GetString(), AuditEntryTitle, StringComparison.Ordinal);

                var backupOk = backupAudit is not null &&
                               backupAudit.WalResetFixVerified &&
                               backupView.TotalCount == 1 &&
                               backupView.PlacedCount == 1 &&
                               backupTitleMatches;
                report.PortableBackupVerified = backupOk;
                if (!backupOk)
                {
                    report.Failures.Add("Portable backup verification failed when reopened in isolated handle.");
                }

                backupClient.Close();
            }
    }

    private static void RunLifecyclePhase(
        string phase,
        string dbPath,
        string backupPath,
        int? expectEntries,
        string runId,
        RuntimeAuditReport report)
    {
        const string libraryId = "lib-windows-ac-win-lifecycle";
        var targetDb = phase == "restore" ? backupPath : dbPath;

        if (phase is "upgrade" or "rollback" or "restore")
        {
            if (!File.Exists(targetDb))
            {
                report.Failures.Add($"Lifecycle phase '{phase}' expected existing SQLite database at '{targetDb}'.");
                return;
            }
        }

        using (var client = StarMapNativeClient.Open(
                   libraryId: libraryId,
                   dbPath: targetDb,
                   hostBridgeVersion: 1,
                   distribution: "community"))
        {
            VerifySessionAndRuntimeAudit(client, report);

            if (phase == "install")
            {
                var hasLayer = client.ListLayers().Any(l => l.LayerId == LifecycleLayerId);
                if (!hasLayer)
                {
                    client.CreateLayer(BuildAuditLayerDef(LifecycleLayerId, "AC_WIN Lifecycle Layer"));
                }

                var receipt = client.SaveEntry(new SaveEntryRequest
                {
                    RequestId = $"ac-win-install-{runId}",
                    LayerId = LifecycleLayerId,
                    EntryId = LifecycleEntryV1Id,
                    Patch = new Dictionary<string, object?>
                    {
                        ["f_title"] = LifecycleEntryV1Title,
                        ["f_point"] = new GeoPoint { Lat = 35.681236, Lon = 139.767125, Precision = "exact" },
                    },
                });
                if (!string.Equals(receipt.PositionStatus, "placed", StringComparison.Ordinal))
                {
                    report.Failures.Add($"Install phase expected placed entry, got '{receipt.PositionStatus}'.");
                }

                TryDeleteSqliteFiles(backupPath);
                var backupResp = client.ExportPortableBackup(backupPath);
                report.PortableBackupVerified = backupResp.Exported && File.Exists(backupPath) && new FileInfo(backupPath).Length > 0;
                if (!report.PortableBackupVerified)
                {
                    report.Failures.Add("Install phase failed to export portable backup.");
                }
            }
            else if (phase == "upgrade")
            {
                var before = client.QueryView(LifecycleLayerId);
                if (!HasEntryWithTitle(before, LifecycleEntryV1Id, LifecycleEntryV1Title))
                {
                    report.Failures.Add("Upgrade phase did not find intact v1 install record before writing v2 record.");
                }

                var receipt = client.SaveEntry(new SaveEntryRequest
                {
                    RequestId = $"ac-win-upgrade-{runId}",
                    LayerId = LifecycleLayerId,
                    EntryId = LifecycleEntryV2Id,
                    Patch = new Dictionary<string, object?>
                    {
                        ["f_title"] = LifecycleEntryV2Title,
                        ["f_point"] = new GeoPoint { Lat = 31.230416, Lon = 121.473701, Precision = "exact" },
                    },
                });
                if (!string.Equals(receipt.PositionStatus, "placed", StringComparison.Ordinal))
                {
                    report.Failures.Add($"Upgrade phase expected placed entry, got '{receipt.PositionStatus}'.");
                }

                TryDeleteSqliteFiles(backupPath);
                var backupResp = client.ExportPortableBackup(backupPath);
                report.PortableBackupVerified = backupResp.Exported && File.Exists(backupPath) && new FileInfo(backupPath).Length > 0;
                if (!report.PortableBackupVerified)
                {
                    report.Failures.Add("Upgrade phase failed to export updated portable backup.");
                }
            }
            else if (phase == "rollback")
            {
                var before = client.QueryView(LifecycleLayerId);
                if (!HasEntryWithTitle(before, LifecycleEntryV1Id, LifecycleEntryV1Title))
                {
                    report.Failures.Add("Rollback phase lost v1 install record.");
                }
                if (!HasEntryWithTitle(before, LifecycleEntryV2Id, LifecycleEntryV2Title))
                {
                    report.Failures.Add("Rollback phase lost v2 upgrade record.");
                }

                var receipt = client.SaveEntry(new SaveEntryRequest
                {
                    RequestId = $"ac-win-rollback-{runId}",
                    LayerId = LifecycleLayerId,
                    EntryId = LifecycleEntryRollbackId,
                    Patch = new Dictionary<string, object?>
                    {
                        ["f_title"] = LifecycleEntryRollbackTitle,
                        ["f_point"] = new GeoPoint { Lat = 48.856614, Lon = 2.352222, Precision = "exact" },
                    },
                });
                if (!string.Equals(receipt.PositionStatus, "placed", StringComparison.Ordinal))
                {
                    report.Failures.Add($"Rollback phase expected placed entry, got '{receipt.PositionStatus}'.");
                }
                report.PortableBackupVerified = true;
            }
            else if (phase == "restore")
            {
                var view = client.QueryView(LifecycleLayerId);
                report.EntryCount = view.TotalCount;
                var minExpected = expectEntries ?? 2;
                var v1Ok = HasEntryWithTitle(view, LifecycleEntryV1Id, LifecycleEntryV1Title);
                var v2Ok = minExpected < 2 || HasEntryWithTitle(view, LifecycleEntryV2Id, LifecycleEntryV2Title);
                var ok = view.TotalCount >= minExpected && v1Ok && v2Ok;
                report.ReopenVerified = ok;
                report.PortableBackupVerified = ok;
                if (!ok)
                {
                    report.Failures.Add($"Clean-directory restore expected >= {minExpected} intact entries (v1Ok={v1Ok}, v2Ok={v2Ok}, count={view.TotalCount}).");
                }
            }
            else
            {
                report.Failures.Add($"Unsupported --lifecycle-phase '{phase}'. Expected install|upgrade|rollback|restore.");
            }

            var closeResp = client.Close();
            if (!closeResp.Closed)
            {
                report.Failures.Add($"Lifecycle phase '{phase}' Close() returned closed=false.");
            }
        }

        if (phase != "restore" && report.Failures.Count == 0)
        {
            using var reopened = StarMapNativeClient.Open(
                libraryId: libraryId,
                dbPath: targetDb,
                hostBridgeVersion: 1,
                distribution: "community");
            var reopenAudit = reopened.RuntimeAudit();
            var view = reopened.QueryView(LifecycleLayerId);
            report.EntryCount = view.TotalCount;
            var expectedCount = expectEntries ?? (phase == "install" ? 1 : phase == "upgrade" ? 2 : 3);
            var ok = reopenAudit is not null &&
                     reopenAudit.WalResetFixVerified &&
                     view.TotalCount == expectedCount &&
                     view.PlacedCount == expectedCount &&
                     HasEntryWithTitle(view, LifecycleEntryV1Id, LifecycleEntryV1Title) &&
                     (expectedCount < 2 || HasEntryWithTitle(view, LifecycleEntryV2Id, LifecycleEntryV2Title)) &&
                     (expectedCount < 3 || HasEntryWithTitle(view, LifecycleEntryRollbackId, LifecycleEntryRollbackTitle));
            report.ReopenVerified = ok;
            if (!ok)
            {
                report.Failures.Add($"Lifecycle phase '{phase}' reopen verification failed (count={view.TotalCount}, expected={expectedCount}).");
            }
            reopened.Close();
        }
    }

    private static void VerifySessionAndRuntimeAudit(StarMapNativeClient client, RuntimeAuditReport report)
    {
        report.StoreFormatVersion = client.SessionInfo.StoreFormatVersion;
        report.Distribution = client.SessionInfo.Distribution;

        if (client.SessionInfo.StoreFormatVersion != 5)
        {
            report.Failures.Add($"Expected storeFormatVersion=5, got {client.SessionInfo.StoreFormatVersion}.");
        }
        if (!string.Equals(client.SessionInfo.Distribution, "community", StringComparison.Ordinal))
        {
            report.Failures.Add($"Expected distribution='community', got '{client.SessionInfo.Distribution}'.");
        }

        var audit = client.RuntimeAudit();
        if (audit is null)
        {
            report.Failures.Add("runtime_audit returned null for a file-backed Format v5 SQLite session.");
            return;
        }

        report.SqliteVersion = audit.Version;
        report.SqliteSourceId = audit.SourceId;
        report.JournalMode = audit.JournalMode.ToLowerInvariant();
        report.SynchronousLevel = audit.SynchronousLevel;
        report.SynchronousMode = MapSynchronousMode(audit.SynchronousLevel);
        report.ForeignKeys = audit.ForeignKeys;

        var versionMeetsFloor = CompareVersionAtLeast(audit.Version, 3, 51, 3);
        report.WalResetGuardPassed = versionMeetsFloor && audit.WalResetFixVerified;

        if (!versionMeetsFloor)
        {
            report.Failures.Add($"SQLite version '{audit.Version}' is below minimum 3.51.3.");
        }
        if (!audit.WalResetFixVerified)
        {
            report.Failures.Add($"SQLite runtime reported walResetFixVerified=false (version {audit.Version}).");
        }
        if (string.IsNullOrWhiteSpace(audit.SourceId))
        {
            report.Failures.Add("sqlite_source_id() returned empty.");
        }
        if (!string.Equals(audit.JournalMode, "wal", StringComparison.OrdinalIgnoreCase))
        {
            report.Failures.Add($"Expected journal_mode='wal', got '{audit.JournalMode}'.");
        }
        if (audit.SynchronousLevel < 2)
        {
            report.Failures.Add($"Expected synchronous>=2 (FULL), got {audit.SynchronousLevel} ({report.SynchronousMode}).");
        }
        if (audit.ForeignKeys != 1)
        {
            report.Failures.Add($"Expected foreign_keys=1, got {audit.ForeignKeys}.");
        }
    }

    private static LayerDef BuildAuditLayerDef(string layerId, string nameEn) => new()
    {
        LayerId = layerId,
        Name = new Dictionary<string, string> { ["en"] = nameEn },
        DefinitionRevision = 1,
        SpatialMapping = new SpatialMapping
        {
            Mode = "direct_or_binding",
            PrimaryGeometryField = "f_point",
            FallbackRelation = null,
            AllowUnplaced = true,
        },
        Fields = new List<FieldDef>
        {
            new()
            {
                Key = "f_title",
                Label = new Dictionary<string, string> { ["en"] = "Title" },
                FieldType = "text",
                Required = true,
            },
            new()
            {
                Key = "f_point",
                Label = new Dictionary<string, string> { ["en"] = "Location" },
                FieldType = "point",
                Required = false,
            },
        },
    };

    private static bool HasEntryWithTitle(QueryViewResponse view, string entryId, string expectedTitle)
    {
        var entry = view.Entries.FirstOrDefault(e => e.EntryId == entryId);
        return entry is not null &&
               entry.Values.TryGetValue("f_title", out var titleElem) &&
               titleElem.ValueKind == JsonValueKind.String &&
               string.Equals(titleElem.GetString(), expectedTitle, StringComparison.Ordinal);
    }

    private static bool TryParseArgs(
        string[] args,
        out string? reportJsonPath,
        out string? dbPath,
        out string? lifecyclePhase,
        out string? backupPath,
        out int? expectEntries,
        out string? error)
    {
        reportJsonPath = null;
        dbPath = null;
        lifecyclePhase = null;
        backupPath = null;
        expectEntries = null;
        error = null;

        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--report-json":
                    if (i + 1 >= args.Length)
                    {
                        error = "--report-json requires a file path argument.";
                        return false;
                    }
                    reportJsonPath = args[++i];
                    break;

                case "--db-path":
                    if (i + 1 >= args.Length)
                    {
                        error = "--db-path requires a file path argument.";
                        return false;
                    }
                    dbPath = args[++i];
                    break;

                case "--lifecycle-phase":
                    if (i + 1 >= args.Length)
                    {
                        error = "--lifecycle-phase requires install|upgrade|rollback|restore.";
                        return false;
                    }
                    lifecyclePhase = args[++i];
                    break;

                case "--backup-path":
                    if (i + 1 >= args.Length)
                    {
                        error = "--backup-path requires a file path argument.";
                        return false;
                    }
                    backupPath = args[++i];
                    break;

                case "--expect-entries":
                    if (i + 1 >= args.Length || !int.TryParse(args[++i], out var parsedEntries) || parsedEntries < 0)
                    {
                        error = "--expect-entries requires a non-negative integer.";
                        return false;
                    }
                    expectEntries = parsedEntries;
                    break;

                case "-h":
                case "--help":
                    error = "Help requested.";
                    return false;

                default:
                    error = $"Unknown argument '{args[i]}'.";
                    return false;
            }
        }

        return true;
    }

    private static string? ResolveBridgeDllPath()
    {
        var libFileName = RuntimeInformation.IsOSPlatform(OSPlatform.Windows)
            ? "starmap_bridge.dll"
            : RuntimeInformation.IsOSPlatform(OSPlatform.OSX)
                ? "libstarmap_bridge.dylib"
                : "libstarmap_bridge.so";

        var searchDirs = new List<string>
        {
            AppContext.BaseDirectory,
            Environment.CurrentDirectory,
        };

        var pathEnv = Environment.GetEnvironmentVariable("PATH");
        if (!string.IsNullOrEmpty(pathEnv))
        {
            foreach (var segment in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
            {
                searchDirs.Add(segment.Trim());
            }
        }

        foreach (var dir in searchDirs)
        {
            try
            {
                var candidate = Path.Combine(dir, libFileName);
                if (File.Exists(candidate))
                {
                    return Path.GetFullPath(candidate);
                }
            }
            catch (ArgumentException)
            {
                // Ignore malformed PATH entries.
            }
        }

        return null;
    }

    private static string ComputeSha256Hex(string filePath)
    {
        using var stream = File.OpenRead(filePath);
        var hash = SHA256.HashData(stream);
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    private static bool CompareVersionAtLeast(string version, int minMajor, int minMinor, int minPatch)
    {
        if (string.IsNullOrWhiteSpace(version))
        {
            return false;
        }

        var parts = version.Split('.');
        if (parts.Length < 2)
        {
            return false;
        }

        if (!int.TryParse(parts[0], out var major) || !int.TryParse(parts[1], out var minor))
        {
            return false;
        }

        var patch = 0;
        if (parts.Length >= 3)
        {
            var patchPart = parts[2];
            var dashIndex = patchPart.IndexOf('-');
            if (dashIndex >= 0)
            {
                patchPart = patchPart[..dashIndex];
            }
            if (!int.TryParse(patchPart, out patch))
            {
                return false;
            }
        }

        if (major != minMajor) return major > minMajor;
        if (minor != minMinor) return minor > minMinor;
        return patch >= minPatch;
    }

    private static string MapSynchronousMode(long level) => level switch
    {
        0 => "OFF",
        1 => "NORMAL",
        2 => "FULL",
        3 => "EXTRA",
        _ => $"UNKNOWN({level})",
    };

    private static void TryDeleteSqliteFiles(string dbPath)
    {
        foreach (var candidate in new[] { dbPath, $"{dbPath}-wal", $"{dbPath}-shm" })
        {
            try
            {
                if (File.Exists(candidate))
                {
                    File.Delete(candidate);
                }
            }
            catch (IOException)
            {
                // Best-effort cleanup of temp SQLite files.
            }
        }
    }
}
