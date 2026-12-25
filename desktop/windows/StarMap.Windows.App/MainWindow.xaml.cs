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
        // R1: Start from a genuinely clean empty library instead of auto-seeding demo buildings.
        if (_viewModel.SelectedEntryId is null && _viewModel.Entries.Count > 0)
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
        _ = ExecuteScriptAsync("window.StarMapApp?.undo();");
    }

    private void OnNewRecordAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        _ = ExecuteScriptAsync("if (window.StarMapApp) window.StarMapApp.openCheckinModal();");
    }

    private void OnSearchAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        _ = ExecuteScriptAsync("if (window.StarMapApp && window.StarMapApp.openCommandPalette) window.StarMapApp.openCommandPalette();");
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
            core.NavigationStarting += (_, ev) => ev.Cancel = ev.Uri != HostUrl;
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
        if (args.Source != HostUrl) return;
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
                    break;
                case "workspace":
                    _ = PersistWorkspaceAsync(root.Clone());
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

    private async Task PersistWorkspaceAsync(JsonElement request)
    {
        var token = request.GetProperty("requestId").GetString();
        string result;
        try
        {
            var scope = request.GetProperty("scope").GetString()!;
            JsonElement? change = request.TryGetProperty("change", out var delta) ? delta : null;
            result = request.TryGetProperty("page", out var cursor)
                ? await Task.Run(() => _viewModel.Client.WorkspacePage(scope, cursor))
                : await Task.Run(() => _viewModel.Client.Workspace(scope, change));
        }
        catch (Exception)
        {
            result = "{\"ok\":false}";
        }
        // Navigation or teardown may race the SQLite reply.
        if (!_webViewReady || MapWebView.CoreWebView2 is not { } core || core.Source != HostUrl) return;
        core.PostWebMessageAsString($"{token}\n{result}");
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
            ? "本地已保存"
            : "本地已就绪";
    }

    private void ApplyTitleBarTheme(bool isLight)
    {
        var bgColor = isLight ? Color.FromArgb(255, 247, 247, 248) : Color.FromArgb(255, 5, 6, 8);
        var titleColor = isLight ? Color.FromArgb(255, 17, 17, 20) : Color.FromArgb(255, 244, 244, 246);
        var metaColor = isLight ? Color.FromArgb(255, 113, 113, 122) : Color.FromArgb(255, 113, 113, 122);

        RootGrid.Background = new SolidColorBrush(bgColor);
        AppTitleBar.Background = new SolidColorBrush(bgColor);
        TitleBarLabel.Foreground = new SolidColorBrush(titleColor);
        TitleBarMeta.Foreground = new SolidColorBrush(metaColor);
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
