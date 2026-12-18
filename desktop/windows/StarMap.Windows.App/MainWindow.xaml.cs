using System.Text.Json;
using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.Web.WebView2.Core;
using StarMap.Windows.Core;
using Windows.UI;

namespace StarMap.Windows.App;

public sealed partial class MainWindow : Window
{
    private const string VirtualHostName = "starmap.local";
    private const string HostUrl = $"https://{VirtualHostName}/starmap-map-host.html";

    private readonly WorkspaceViewModel _viewModel;
    private bool _webViewInitStarted;
    private bool _webViewReady;
    private bool _hostReady;
    private bool _webViewFailed;

    internal WorkspaceViewModel ViewModel => _viewModel;

    public MainWindow()
    {
        InitializeComponent();

        ExtendsContentIntoTitleBar = true;
        SetTitleBar(AppTitleBar);

        var localDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StarMap");
        Directory.CreateDirectory(localDir);
        var dbPath = Path.Combine(localDir, "workspace-v5.db");

        _viewModel = WorkspaceViewModel.Open(dbPath);
        if (_viewModel.LayerIds.Count == 0)
        {
            _viewModel.SeedArchitectureFixture();
        }
        else if (_viewModel.SelectedEntryId is null && _viewModel.Entries.Count > 0)
        {
            _viewModel.SelectEntry(_viewModel.Entries[0].EntryId);
        }

        _viewModel.SwitchSurface(WorkspaceSurface.MapCanvas);
        _viewModel.SetProjection("globe3d");

        UpdateTitleBarMeta();
        RootGrid.Loaded += OnRootGridLoaded;
        Closed += OnWindowClosed;
    }

    private void OnRootGridLoaded(object sender, RoutedEventArgs e)
    {
        _ = InitializeMapWebViewAsync();
    }

    private void OnWindowClosed(object sender, WindowEventArgs args)
    {
        if (_webViewReady)
        {
            try
            {
                if (MapWebView.CoreWebView2 is not null)
                {
                    MapWebView.CoreWebView2.WebMessageReceived -= OnMapWebMessageReceived;
                    MapWebView.CoreWebView2.ProcessFailed -= OnMapProcessFailed;
                    MapWebView.CoreWebView2.NavigationCompleted -= OnMapNavigationCompleted;
                }
            }
            catch (Exception)
            {
                // Ignore WebView2 teardown races during window close.
            }
        }
        _viewModel.Dispose();
    }

    private void OnUndoAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        ExecuteUndo();
    }

    private void OnNewRecordAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        _ = ExecuteScriptAsync("if (window.StarMapApp) window.StarMapApp.openCheckinModal();");
    }

    private async Task InitializeMapWebViewAsync()
    {
        if (_webViewInitStarted)
        {
            return;
        }
        _webViewInitStarted = true;

        try
        {
            var assetsDir = Path.Combine(AppContext.BaseDirectory, "Assets");
            var hostHtmlPath = Path.Combine(assetsDir, "starmap-map-host.html");
            if (!File.Exists(hostHtmlPath))
            {
                ShowFallback($"未找到空间画布资源：{hostHtmlPath}");
                return;
            }

            await MapWebView.EnsureCoreWebView2Async();
            var core = MapWebView.CoreWebView2;
            if (core is null)
            {
                ShowFallback("WebView2 核心初始化返回空实例。");
                return;
            }

            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.SetVirtualHostNameToFolderMapping(
                VirtualHostName,
                assetsDir,
                CoreWebView2HostResourceAccessKind.Allow);
            core.WebMessageReceived += OnMapWebMessageReceived;
            core.ProcessFailed += OnMapProcessFailed;
            core.NavigationCompleted += OnMapNavigationCompleted;

            _webViewReady = true;
            MapWebView.Source = new Uri(HostUrl);
        }
        catch (Exception ex)
        {
            ShowFallback($"WebView2 启动失败：{ex.Message}");
        }
    }

    private void OnMapProcessFailed(CoreWebView2 sender, CoreWebView2ProcessFailedEventArgs args)
    {
        _hostReady = false;
        ShowFallback($"WebView2 渲染进程异常中止（{args.ProcessFailedKind}），本地 SQLite 数据库引擎仍保持安全。请重新启动应用以恢复地图画布。");
    }

    private void OnMapNavigationCompleted(CoreWebView2 sender, CoreWebView2NavigationCompletedEventArgs args)
    {
        if (!args.IsSuccess && args.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
        {
            _hostReady = false;
            ShowFallback($"地图画布加载失败（{args.WebErrorStatus}），本地 SQLite 数据库引擎已就绪。");
        }
    }

    private void ShowFallback(string message)
    {
        _webViewFailed = true;
        MapFallbackText.Text = message;
        MapFallbackOverlay.Visibility = Visibility.Visible;
    }

    private void OnMapWebMessageReceived(CoreWebView2 sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        string? rawMessage = null;
        try
        {
            rawMessage = args.WebMessageAsJson;
        }
        catch (Exception)
        {
            try
            {
                rawMessage = args.TryGetWebMessageAsString();
            }
            catch (Exception)
            {
                return;
            }
        }

        if (string.IsNullOrWhiteSpace(rawMessage))
        {
            return;
        }

        try
        {
            using var doc = JsonDocument.Parse(rawMessage);
            var root = doc.RootElement;
            if (!root.TryGetProperty("type", out var typeElem) || typeElem.ValueKind != JsonValueKind.String)
            {
                return;
            }

            switch (typeElem.GetString())
            {
                case "ready":
                    _hostReady = true;
                    if (_viewModel.CurrentScene is null)
                    {
                        _viewModel.RefreshMapScene();
                    }
                    _ = PushHydratedStateAsync();
                    break;

                case "select_layer":
                    HandleSelectLayer(root);
                    break;

                case "select_entry":
                    if (TryReadString(root, "entryId", out var selectedId))
                    {
                        _viewModel.SelectEntry(selectedId);
                    }
                    break;

                case "create_layer":
                    HandleCreateLayer(root);
                    break;

                case "create_record":
                    HandleCreateRecord(root);
                    break;

                case "update_record":
                    HandleUpdateRecord(root);
                    break;

                case "delete_record":
                    HandleDeleteRecord(root);
                    break;

                case "place_coordinate":
                    HandlePlaceCoordinate(root);
                    break;

                case "batch_status":
                    HandleBatchStatus(root);
                    break;

                case "clone_plaza_pack":
                    HandleClonePlazaPack(root);
                    break;

                case "undo":
                    ExecuteUndo();
                    break;

                case "pick":
                    HandlePick(root);
                    break;

                case "projection_changed":
                    HandleProjectionChanged(root);
                    break;

                case "viewport_changed":
                    HandleViewportChanged(root);
                    break;

                case "theme_changed":
                    if (TryReadString(root, "theme", out var theme))
                    {
                        ApplyTitleBarTheme(string.Equals(theme, "light", StringComparison.OrdinalIgnoreCase));
                    }
                    break;
            }
        }
        catch (Exception)
        {
            // Keep UI responsive on malformed bridge messages.
        }
    }

    private void HandleSelectLayer(JsonElement root)
    {
        if (!TryReadString(root, "layerId", out var layerId) || string.IsNullOrWhiteSpace(layerId))
        {
            return;
        }
        _viewModel.TryLoadExistingLayer(layerId);
        _ = PushHydratedStateAsync();
    }

    private void HandleCreateLayer(JsonElement root)
    {
        var displayName = TryReadString(root, "displayName", out var dn) && !string.IsNullOrWhiteSpace(dn)
            ? dn.Trim()
            : "新爱好图层";
        var templateKey = TryReadString(root, "templateKey", out var tk) && !string.IsNullOrWhiteSpace(tk)
            ? tk.Trim()
            : "architecture";
        var layerId = TryReadString(root, "layerId", out var lid) && !string.IsNullOrWhiteSpace(lid)
            ? lid.Trim()
            : $"custom:{templateKey}_{Guid.NewGuid():N}"[..21];

        try
        {
            _viewModel.CreateFreeLayer(layerId, displayName, templateKey);
        }
        catch (StarMapBridgeException)
        {
            // Captured on _viewModel.LastErrorMessage
        }

        _ = PushHydratedStateAsync($"已创建图层「{displayName}」");
    }

    private void HandleCreateRecord(JsonElement root)
    {
        var title = TryReadString(root, "title", out var t) && !string.IsNullOrWhiteSpace(t) ? t.Trim() : "未命名地点";
        var material = TryReadString(root, "material", out var m) ? m.Trim() : string.Empty;
        int? year = TryReadInt(root, "year", out var y) ? y : null;
        var status = TryReadString(root, "status", out var s) && !string.IsNullOrWhiteSpace(s) ? s.Trim() : "visited";
        double? lat = TryReadDouble(root, "lat", out var parsedLat) ? parsedLat : null;
        double? lon = TryReadDouble(root, "lon", out var parsedLon) ? parsedLon : null;
        string? note = TryReadString(root, "note", out var n) && !string.IsNullOrWhiteSpace(n) ? n.Trim() : null;
        string? entryId = TryReadString(root, "entryId", out var eid) && !string.IsNullOrWhiteSpace(eid) ? eid.Trim() : null;

        try
        {
            _viewModel.CreateRecord(title, material, year, status, lat, lon, note, entryId);
        }
        catch (StarMapBridgeException)
        {
            // Fallback for pre-existing layers created before optional f_note was added.
            try
            {
                _viewModel.CreateRecord(title, material, year, status, lat, lon, note: null, entryId: entryId);
            }
            catch (StarMapBridgeException)
            {
                // Captured on _viewModel.LastErrorMessage
            }
        }

        _ = PushHydratedStateAsync($"已保存打卡「{title}」");
    }

    private void HandleDeleteRecord(JsonElement root)
    {
        if (!TryReadString(root, "entryId", out var entryId) || string.IsNullOrWhiteSpace(entryId))
        {
            return;
        }

        try
        {
            _viewModel.DeleteEntry(entryId.Trim());
        }
        catch (StarMapBridgeException)
        {
            // Captured on _viewModel.LastErrorMessage
        }

        _ = PushHydratedStateAsync("已移除记录（按 Ctrl+Z 可撤销）");
    }

    private void HandleUpdateRecord(JsonElement root)
    {
        if (!TryReadString(root, "entryId", out var entryId) || string.IsNullOrWhiteSpace(entryId))
        {
            return;
        }

        var patch = new Dictionary<string, object?>();
        if (TryReadString(root, "title", out var title) && !string.IsNullOrWhiteSpace(title))
        {
            patch["f_title"] = title.Trim();
        }
        if (TryReadString(root, "material", out var material))
        {
            patch["f_material"] = material.Trim();
        }
        if (TryReadInt(root, "year", out var year))
        {
            patch["f_year"] = year;
        }
        if (TryReadString(root, "status", out var status) && !string.IsNullOrWhiteSpace(status))
        {
            patch["f_status"] = status.Trim();
        }
        if (TryReadDouble(root, "lat", out var lat) && TryReadDouble(root, "lon", out var lon))
        {
            patch["f_point"] = new GeoPoint
            {
                Lat = lat,
                Lon = lon,
                Precision = "exact",
            };
        }
        if (TryReadString(root, "note", out var note))
        {
            patch["f_note"] = note.Trim();
        }

        if (patch.Count > 0)
        {
            try
            {
                _viewModel.UpdateRecordFields(entryId, patch);
            }
            catch (StarMapBridgeException) when (patch.ContainsKey("f_note"))
            {
                // Legacy layer schema without f_note falls back to local UI cache.
                patch.Remove("f_note");
                if (patch.Count > 0)
                {
                    try
                    {
                        _viewModel.UpdateRecordFields(entryId, patch);
                    }
                    catch (StarMapBridgeException)
                    {
                        // Captured on _viewModel.LastErrorMessage
                    }
                }
            }
            catch (StarMapBridgeException)
            {
                // Captured on _viewModel.LastErrorMessage
            }
        }
        else
        {
            _viewModel.SelectEntry(entryId);
        }

        _ = PushHydratedStateAsync();
    }

    private void HandlePlaceCoordinate(JsonElement root)
    {
        if (!TryReadDouble(root, "lat", out var lat) || !TryReadDouble(root, "lon", out var lon))
        {
            return;
        }

        try
        {
            var targetId = TryReadString(root, "entryId", out var eid) && !string.IsNullOrWhiteSpace(eid)
                ? eid
                : _viewModel.SelectedEntryId;

            if (!string.IsNullOrWhiteSpace(targetId))
            {
                _viewModel.SelectEntry(targetId);
                _viewModel.PlaceEntry(targetId, lat, lon, "exact");
                _viewModel.SetPickLocationMode(false);
            }
            else
            {
                _viewModel.SetPickLocationMode(false);
                _viewModel.CreateRecord("新标点", string.Empty, DateTime.Now.Year, "visited", lat, lon);
            }
        }
        catch (StarMapBridgeException)
        {
            // Captured on _viewModel.LastErrorMessage
        }

        _ = PushHydratedStateAsync("空间坐标已落点保存");
    }

    private void HandleBatchStatus(JsonElement root)
    {
        var status = TryReadString(root, "status", out var s) && !string.IsNullOrWhiteSpace(s) ? s.Trim() : "visited";
        try
        {
            var ids = _viewModel.Entries.Select(r => r.EntryId).ToList();
            if (ids.Count > 0)
            {
                _viewModel.PreviewAndApplyBatchEdit(ids, "f_status", status);
            }
        }
        catch (StarMapBridgeException)
        {
            // Captured on _viewModel.LastErrorMessage
        }

        _ = PushHydratedStateAsync("批量状态更新已保存");
    }

    private void HandleClonePlazaPack(JsonElement root)
    {
        var displayName = TryReadString(root, "displayName", out var dn) && !string.IsNullOrWhiteSpace(dn)
            ? dn.Trim()
            : "精选主题地图";
        var templateKey = TryReadString(root, "templateKey", out var tk) && !string.IsNullOrWhiteSpace(tk)
            ? tk.Trim()
            : "architecture";
        var layerId = TryReadString(root, "layerId", out var lid) && !string.IsNullOrWhiteSpace(lid)
            ? lid.Trim()
            : $"custom:{templateKey}_{Guid.NewGuid():N}"[..21];

        try
        {
            _viewModel.CreateFreeLayer(layerId, displayName, templateKey);
            if (root.TryGetProperty("pins", out var pinsElem) && pinsElem.ValueKind == JsonValueKind.Array)
            {
                foreach (var pin in pinsElem.EnumerateArray())
                {
                    var title = TryReadString(pin, "title", out var pt) ? pt : "打卡点";
                    var material = TryReadString(pin, "material", out var pm) ? pm : string.Empty;
                    int? year = TryReadInt(pin, "year", out var py) ? py : null;
                    var status = TryReadString(pin, "status", out var ps) ? ps : "visited";
                    double? lat = TryReadDouble(pin, "lat", out var plat) ? plat : null;
                    double? lon = TryReadDouble(pin, "lon", out var plon) ? plon : null;
                    string? note = TryReadString(pin, "note", out var pnote) ? pnote : null;
                    string? pinEntryId = TryReadString(pin, "entryId", out var peid) && !string.IsNullOrWhiteSpace(peid)
                        ? peid.Trim()
                        : null;
                    _viewModel.CreateRecord(title, material, year, status, lat, lon, note, pinEntryId);
                }
            }
        }
        catch (StarMapBridgeException)
        {
            // Captured on _viewModel.LastErrorMessage
        }

        _ = PushHydratedStateAsync($"已将「{displayName}」复刻到本地 SQLite 图层");
    }

    private void ExecuteUndo()
    {
        try
        {
            _viewModel.KeyboardUndo();
        }
        catch (StarMapBridgeException)
        {
            // Captured on _viewModel.LastErrorMessage
        }
        _ = PushHydratedStateAsync("已撤销上一步操作");
    }

    private void HandlePick(JsonElement root)
    {
        if (!TryReadDouble(root, "lat", out var lat) || !TryReadDouble(root, "lon", out var lon))
        {
            return;
        }
        var tol = TryReadDouble(root, "toleranceDeg", out var parsedTol) ? parsedTol : 0.25;
        string? hintId = TryReadString(root, "entryId", out var eid) ? eid : null;

        try
        {
            var result = _viewModel.HandleMapPick(lat, lon, tol, hintId);
            if (result is not null && result.Hits.Count > 0)
            {
                _ = PushHydratedStateAsync();
            }
        }
        catch (StarMapBridgeException)
        {
            // Ignore transient pick miss
        }
    }

    private void HandleProjectionChanged(JsonElement root)
    {
        var proj = TryReadString(root, "projection", out var p) ? p : "globe3d";
        var normalized = WorkspaceViewModel.NormalizeProjection(proj);
        var vp = TryReadViewport(root, "viewport");
        try
        {
            if (vp is not null)
            {
                _viewModel.RefreshMapScene(vp.WithProjection(normalized));
            }
            else
            {
                _viewModel.SetProjection(normalized);
            }
        }
        catch (StarMapBridgeException)
        {
            // Ignore projection sync error
        }
    }

    private void HandleViewportChanged(JsonElement root)
    {
        var vp = TryReadViewport(root, "viewport");
        if (vp is null)
        {
            return;
        }
        try
        {
            _viewModel.RefreshMapScene(vp);
        }
        catch (StarMapBridgeException)
        {
            // Ignore viewport sync error
        }
    }

    private void UpdateTitleBarMeta()
    {
        var audit = _viewModel.RuntimeAudit;
        TitleBarMeta.Text = audit is not null
            ? $"SQLite {audit.Version} · 本地离线"
            : "本地离线就绪";
    }

    private void ApplyTitleBarTheme(bool isLight)
    {
        var bgColor = isLight ? Color.FromArgb(255, 232, 240, 250) : Color.FromArgb(255, 3, 8, 22);
        var titleColor = isLight ? Color.FromArgb(255, 15, 23, 42) : Color.FromArgb(255, 203, 213, 225);
        var metaColor = isLight ? Color.FromArgb(255, 100, 116, 139) : Color.FromArgb(255, 100, 116, 139);

        RootGrid.Background = new SolidColorBrush(bgColor);
        AppTitleBar.Background = new SolidColorBrush(bgColor);
        TitleBarLabel.Foreground = new SolidColorBrush(titleColor);
        TitleBarMeta.Foreground = new SolidColorBrush(metaColor);
    }

    private async Task PushHydratedStateAsync(string? toast = null)
    {
        UpdateTitleBarMeta();
        if (!_webViewReady || !_hostReady || _webViewFailed || MapWebView.CoreWebView2 is null)
        {
            return;
        }

        var audit = _viewModel.RuntimeAudit;
        var payload = new
        {
            runtimeLabel = audit is not null ? $"SQLite {audit.Version}" : "本地离线",
            runtimeTooltip = audit is not null
                ? $"SQLite {audit.Version} · {audit.JournalMode} · Format v5 离线就绪"
                : "Format v5 SQLite 离线存储引擎已就绪",
            activeLayerId = _viewModel.ActiveLayerId,
            selectedEntryId = _viewModel.SelectedEntryId,
            projection = _viewModel.ActiveProjection,
            pickLocationMode = _viewModel.PickLocationMode,
            toast,
            layers = _viewModel.LayerIds.Select(id => new
            {
                layerId = id,
                displayName = _viewModel.GetLayerDisplayName(id),
            }).ToArray(),
            entries = _viewModel.Entries.Select(e => new
            {
                entryId = e.EntryId,
                layerId = e.LayerId,
                title = e.Title,
                material = e.Material,
                year = e.BuiltYear,
                status = e.Status,
                note = e.Note,
                lat = e.Latitude,
                lon = e.Longitude,
            }).ToArray(),
        };

        var json = JsonSerializer.Serialize(payload);
        var jsArg = JsonSerializer.Serialize(json);
        await ExecuteScriptAsync($"if (window.StarMapApp) window.StarMapApp.hydrateState({jsArg});");
    }

    private async Task ExecuteScriptAsync(string script)
    {
        if (!_webViewReady || !_hostReady || _webViewFailed || MapWebView.CoreWebView2 is null)
        {
            return;
        }

        try
        {
            await MapWebView.CoreWebView2.ExecuteScriptAsync(script);
        }
        catch (Exception)
        {
            // Best-effort bridge; ignore transient errors if closing.
        }
    }

    private static bool TryReadString(JsonElement root, string prop, out string value)
    {
        if (root.TryGetProperty(prop, out var elem) && elem.ValueKind == JsonValueKind.String)
        {
            value = elem.GetString() ?? string.Empty;
            return true;
        }
        value = string.Empty;
        return false;
    }

    private static bool TryReadInt(JsonElement root, string prop, out int value)
    {
        if (root.TryGetProperty(prop, out var elem) && elem.ValueKind == JsonValueKind.Number && elem.TryGetInt32(out value))
        {
            return true;
        }
        value = 0;
        return false;
    }

    private static bool TryReadDouble(JsonElement root, string prop, out double value)
    {
        if (root.TryGetProperty(prop, out var elem) && elem.ValueKind == JsonValueKind.Number && elem.TryGetDouble(out value))
        {
            return true;
        }
        value = 0.0;
        return false;
    }

    private static ViewportBbox? TryReadViewport(JsonElement root, string prop)
    {
        if (!root.TryGetProperty(prop, out var vpElem) || vpElem.ValueKind != JsonValueKind.Object)
        {
            return null;
        }
        try
        {
            return JsonSerializer.Deserialize<ViewportBbox>(vpElem.GetRawText());
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
