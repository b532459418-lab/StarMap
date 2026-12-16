using System.Collections.ObjectModel;
using System.Globalization;
using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.Web.WebView2.Core;
using StarMap.Windows.Core;

namespace StarMap.Windows.App;

/// <summary>
/// XAML-bindable row projection with standard get/set properties so WinUI 3
/// XamlTypeInfo code generation avoids CS8852/CS9035 on Core init/required models.
/// </summary>
public sealed class WorkspaceRowItem
{
    public string EntryId { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string Material { get; set; } = string.Empty;
    public string BuiltYearDisplay { get; set; } = "-";
    public string Status { get; set; } = string.Empty;
    public string PositionSummary { get; set; } = "Unplaced";

    internal static WorkspaceRowItem From(WorkspaceEntryRow row) => new()
    {
        EntryId = row.EntryId,
        Title = row.Title,
        Material = row.Material,
        BuiltYearDisplay = row.BuiltYearDisplay,
        Status = row.Status,
        PositionSummary = row.PositionSummary,
    };
}

public sealed partial class MainWindow : Window
{
    private readonly WorkspaceViewModel _viewModel;
    private readonly ObservableCollection<WorkspaceRowItem> _displayRows = new();
    private bool _syncingSelection;
    private bool _mapWebViewInitStarted;
    private bool _mapWebViewReady;
    private bool _mapHostReady;
    private bool _mapWebViewFailed;
    private string? _lastPushedSceneJson;
    private string? _lastPushedSelectedEntryId;

    internal WorkspaceViewModel ViewModel => _viewModel;

    public MainWindow()
    {
        InitializeComponent();

        var localDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StarMap");
        Directory.CreateDirectory(localDir);
        var dbPath = Path.Combine(localDir, "workspace-v5.db");

        _viewModel = WorkspaceViewModel.Open(dbPath);
        if (_viewModel.TotalCount == 0 && !_viewModel.LayerIds.Contains(WorkspaceViewModel.ArchitectureLayerId))
        {
            _viewModel.SeedArchitectureFixture();
        }
        else if (_viewModel.SelectedEntryId is null && _viewModel.Entries.Count > 0)
        {
            _viewModel.SelectEntry(_viewModel.Entries[0].EntryId);
        }

        // Open directly onto the embedded 2D/3D Map Canvas pane alongside the Layer Rail & Data Table.
        _viewModel.SwitchSurface(WorkspaceSurface.MapCanvas);

        LayerRailList.ItemsSource = _viewModel.LayerIds;
        WorkspaceDataTable.ItemsSource = _displayRows;
        RootGrid.Loaded += OnRootGridLoaded;
        Closed += OnWindowClosed;

        SyncUiFromViewModel();
    }

    private void OnRootGridLoaded(object sender, RoutedEventArgs e)
    {
        _ = InitializeMapWebViewAsync();
    }

    private void OnWindowClosed(object sender, WindowEventArgs args)
    {
        if (_mapWebViewReady)
        {
            try
            {
                if (MapWebView.CoreWebView2 is not null)
                {
                    MapWebView.CoreWebView2.WebMessageReceived -= OnMapWebMessageReceived;
                }
            }
            catch (Exception)
            {
                // Ignore WebView2 teardown races during window close.
            }
        }
        _viewModel.Dispose();
    }

    private void OnLayerSelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (LayerRailList.SelectedItem is string layerId &&
            !string.Equals(layerId, _viewModel.ActiveLayerId, StringComparison.Ordinal))
        {
            _viewModel.TryLoadExistingLayer(layerId);
            SyncUiFromViewModel();
        }
    }

    private void OnTableSelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingSelection)
        {
            return;
        }

        if (WorkspaceDataTable.SelectedItem is WorkspaceRowItem item)
        {
            _viewModel.SelectEntry(item.EntryId);
            PopulateInspector(_viewModel.SelectedEntry);
            UpdateMapHost(pushSelection: true);
        }
    }

    private void OnUndoAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        ExecuteUndo();
    }

    private void OnSaveAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        SaveInspectorEdits();
    }

    private void OnToggleMapAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        ToggleMapSurface();
    }

    private void OnUndoClicked(object sender, RoutedEventArgs e) => ExecuteUndo();

    private void OnSaveClicked(object sender, RoutedEventArgs e) => SaveInspectorEdits();

    private void OnToggleMapClicked(object sender, RoutedEventArgs e) => ToggleMapSurface();

    private void OnProjection2dClicked(object sender, RoutedEventArgs e) => SetMapProjection("planar2d");

    private void OnProjection3dClicked(object sender, RoutedEventArgs e) => SetMapProjection("globe3d");

    private void OnPickLocationModeClicked(object sender, RoutedEventArgs e)
    {
        _viewModel.SetPickLocationMode(!_viewModel.PickLocationMode);
        WorkspaceStatusText.Text = _viewModel.LastStatusMessage;
        UpdateMapHost(pushSelection: false);
        var modeArg = _viewModel.PickLocationMode ? "true" : "false";
        _ = ExecuteMapScriptAsync(
            $"if (window.StarMapCanvas) window.StarMapCanvas.setPickLocationMode({modeArg});");
    }

    private void SetMapProjection(string projection)
    {
        try
        {
            _viewModel.SetProjection(projection);
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        WorkspaceStatusText.Text = _viewModel.LastStatusMessage;
        WorkspaceErrorText.Text = _viewModel.LastErrorMessage ?? string.Empty;
        UpdateMapHost(pushSelection: false, forceScenePush: true);
        var projArg = JsonSerializer.Serialize(_viewModel.ActiveProjection);
        _ = ExecuteMapScriptAsync(
            $"if (window.StarMapCanvas) window.StarMapCanvas.setProjection({projArg});");
    }

    private void OnBatchReviewClicked(object sender, RoutedEventArgs e)
    {
        try
        {
            var ids = _viewModel.Entries.Select(r => r.EntryId).ToList();
            if (ids.Count == 0)
            {
                return;
            }
            _viewModel.PreviewAndApplyBatchEdit(ids, "f_status", "reviewed");
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }
        SyncUiFromViewModel();
    }

    private void OnPlaceEntryClicked(object sender, RoutedEventArgs e)
    {
        var entryId = _viewModel.SelectedEntryId;
        if (entryId is null)
        {
            return;
        }

        if (!double.TryParse(InspectorLatBox.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out var lat) ||
            !double.TryParse(InspectorLonBox.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out var lon))
        {
            WorkspaceErrorText.Text = "Enter valid numeric latitude and longitude.";
            return;
        }

        try
        {
            _viewModel.PlaceEntry(entryId, lat, lon, "exact");
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }
        SyncUiFromViewModel();
    }

    private void ExecuteUndo()
    {
        try
        {
            _viewModel.KeyboardUndo();
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }
        SyncUiFromViewModel();
    }

    private void SaveInspectorEdits()
    {
        var row = _viewModel.SelectedEntry;
        if (row is null)
        {
            return;
        }

        try
        {
            var title = InspectorTitleBox.Text.Trim();
            if (!string.Equals(title, row.Title, StringComparison.Ordinal))
            {
                _viewModel.EditField(row.EntryId, "f_title", title);
            }

            var material = InspectorMaterialBox.Text.Trim();
            if (!string.Equals(material, row.Material, StringComparison.Ordinal))
            {
                _viewModel.EditField(row.EntryId, "f_material", material);
            }

            var status = InspectorStatusBox.Text.Trim();
            if (!string.Equals(status, row.Status, StringComparison.Ordinal))
            {
                _viewModel.EditField(row.EntryId, "f_status", status);
            }

            var yearText = InspectorYearBox.Text.Trim();
            if (int.TryParse(yearText, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedYear))
            {
                if (parsedYear != row.BuiltYear)
                {
                    _viewModel.EditField(row.EntryId, "f_year", parsedYear);
                }
            }
            else if (!string.IsNullOrEmpty(yearText))
            {
                // Route invalid type through batch validator so Rust Core enforces field typing atomically.
                _viewModel.PreviewAndApplyBatchEdit(new[] { row.EntryId }, "f_year", yearText);
            }
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        SyncUiFromViewModel();
    }

    private void ToggleMapSurface()
    {
        var next = _viewModel.ActiveSurface == WorkspaceSurface.DataTable
            ? WorkspaceSurface.MapCanvas
            : WorkspaceSurface.DataTable;
        _viewModel.SwitchSurface(next);
        if (next == WorkspaceSurface.MapCanvas)
        {
            _ = InitializeMapWebViewAsync();
        }
        SyncUiFromViewModel();
    }

    private void SyncUiFromViewModel()
    {
        var audit = _viewModel.RuntimeAudit;
        SqliteAuditBadge.Text = audit is not null
            ? $"SQLite {audit.Version} · {audit.JournalMode.ToUpperInvariant()} · WAL-Fix={(audit.WalResetFixVerified ? "OK" : "FAIL")}"
            : "Format v5 In-Memory";

        PlacedCountText.Text = $"Placed: {_viewModel.PlacedCount}";
        UnplacedCountText.Text = $"Unplaced: {_viewModel.UnplacedCount}";
        LibraryRevisionText.Text = $"Library rev {_viewModel.LibraryRevision}";
        WorkspaceStatusText.Text = _viewModel.LastStatusMessage;
        WorkspaceErrorText.Text = _viewModel.LastErrorMessage ?? string.Empty;

        _syncingSelection = true;
        try
        {
            if (LayerRailList.SelectedItem as string != _viewModel.ActiveLayerId)
            {
                LayerRailList.SelectedItem = _viewModel.ActiveLayerId;
            }

            _displayRows.Clear();
            foreach (var entry in _viewModel.Entries)
            {
                _displayRows.Add(WorkspaceRowItem.From(entry));
            }

            var selectedRow = _viewModel.SelectedEntryId is null
                ? null
                : _viewModel.Entries.FirstOrDefault(r => r.EntryId == _viewModel.SelectedEntryId);
            var selectedItem = selectedRow is null
                ? null
                : _displayRows.FirstOrDefault(r => r.EntryId == selectedRow.EntryId);
            WorkspaceDataTable.SelectedItem = selectedItem;
            PopulateInspector(selectedRow);
        }
        finally
        {
            _syncingSelection = false;
        }

        var isMapActive = _viewModel.ActiveSurface == WorkspaceSurface.MapCanvas;
        RecordInspectorPanel.Visibility = isMapActive ? Visibility.Collapsed : Visibility.Visible;
        MapHostPanel.Visibility = isMapActive ? Visibility.Visible : Visibility.Collapsed;
        ToggleMapButton.Content = isMapActive ? "Show Inspector (Ctrl+M)" : "Show Map (Ctrl+M)";

        UpdateMapHost(pushSelection: true);
    }

    private void SyncSelectionFromViewModel()
    {
        _syncingSelection = true;
        try
        {
            var selectedRow = _viewModel.SelectedEntryId is null
                ? null
                : _viewModel.Entries.FirstOrDefault(r => r.EntryId == _viewModel.SelectedEntryId);
            var selectedItem = selectedRow is null
                ? null
                : _displayRows.FirstOrDefault(r => r.EntryId == selectedRow.EntryId);
            WorkspaceDataTable.SelectedItem = selectedItem;
            PopulateInspector(selectedRow);
        }
        finally
        {
            _syncingSelection = false;
        }
    }

    private void PopulateInspector(WorkspaceEntryRow? row)
    {
        if (row is null)
        {
            InspectorEntryIdText.Text = "No record selected";
            InspectorTitleBox.Text = string.Empty;
            InspectorMaterialBox.Text = string.Empty;
            InspectorYearBox.Text = string.Empty;
            InspectorStatusBox.Text = string.Empty;
            InspectorLatBox.Text = string.Empty;
            InspectorLonBox.Text = string.Empty;
            return;
        }

        InspectorEntryIdText.Text = $"{row.EntryId} · rev {row.Revision}";
        InspectorTitleBox.Text = row.Title;
        InspectorMaterialBox.Text = row.Material;
        InspectorYearBox.Text = row.BuiltYear?.ToString(CultureInfo.InvariantCulture) ?? string.Empty;
        InspectorStatusBox.Text = row.Status;
        InspectorLatBox.Text = row.Latitude?.ToString("F6", CultureInfo.InvariantCulture) ?? string.Empty;
        InspectorLonBox.Text = row.Longitude?.ToString("F6", CultureInfo.InvariantCulture) ?? string.Empty;
    }

    private void UpdateMapHost(bool pushSelection = false, bool forceScenePush = false)
    {
        var doc = _viewModel.ActiveMapDocument;
        var scene = _viewModel.CurrentScene;
        MapTitleText.Text = doc?.Title ?? "Map Host";

        var themeId = scene?.EffectiveThemeId ?? doc?.ThemeId ?? "editorial_light";
        MapThemeText.Text = doc is not null
            ? $"Projection: {_viewModel.ActiveProjection} · Theme: {themeId} · rev {doc.Revision}"
            : string.Empty;
        MapSelectedEntryText.Text = $"Focused record: {_viewModel.SelectedEntry?.Title ?? "None"} ({_viewModel.SelectedEntryId ?? "-"})";

        var parity = _viewModel.LastParitySha256;
        var shortParity = parity.Length >= 12 ? parity[..12] : (string.IsNullOrEmpty(parity) ? "--" : parity);
        var featureCount = scene?.Features.Count ?? _viewModel.PlacedCount;
        MapParityBadge.Text = $"Parity: {shortParity} · {featureCount} pins";

        Style? accentStyle = null;
        if (Application.Current.Resources.TryGetValue("AccentButtonStyle", out var accentObj) &&
            accentObj is Style resolvedAccent)
        {
            accentStyle = resolvedAccent;
        }

        MapPlanar2dButton.Style = _viewModel.ActiveProjection == "planar2d" ? accentStyle : null;
        MapGlobe3dButton.Style = _viewModel.ActiveProjection == "globe3d" ? accentStyle : null;
        MapPickLocationButton.Style = _viewModel.PickLocationMode ? accentStyle : null;
        MapPickLocationButton.Content = _viewModel.PickLocationMode
            ? "取消点图定位"
            : "点图定位 (为选中行设坐标)";

        MapPinsList.ItemsSource = scene is not null
            ? scene.Features.Select(f => $"{f.Label} — ({f.Lat:F4}, {f.Lon:F4})").ToList()
            : _viewModel.Entries
                .Where(r => r.IsPlaced)
                .Select(r => $"{r.Title} — ({r.Latitude:F4}, {r.Longitude:F4})")
                .ToList();

        _ = PushMapStateToWebViewAsync(pushSelection, forceScenePush);
    }

    private async Task InitializeMapWebViewAsync()
    {
        if (_mapWebViewInitStarted)
        {
            return;
        }
        _mapWebViewInitStarted = true;

        try
        {
            await MapWebView.EnsureCoreWebView2Async();
            var core = MapWebView.CoreWebView2;
            if (core is null)
            {
                ShowMapFallback("WebView2 CoreWebView2 returned null.");
                return;
            }

            core.Settings.IsScriptEnabled = true;
            core.Settings.IsWebMessageEnabled = true;
            core.WebMessageReceived += OnMapWebMessageReceived;
            _mapWebViewReady = true;

            var hostPath = Path.Combine(AppContext.BaseDirectory, "Assets", "starmap-map-host.html");
            if (!File.Exists(hostPath))
            {
                ShowMapFallback($"Map host HTML not found at {hostPath}");
                return;
            }

            MapFallbackOverlay.Visibility = Visibility.Collapsed;
            core.Navigate(new Uri(hostPath).AbsoluteUri);
        }
        catch (Exception ex)
        {
            ShowMapFallback($"WebView2 Runtime unavailable ({ex.GetType().Name}: {ex.Message}). Showing resolved feature list.");
        }
    }

    private void ShowMapFallback(string reason)
    {
        _mapWebViewFailed = true;
        MapFallbackStatusText.Text = reason;
        MapFallbackOverlay.Visibility = Visibility.Visible;
    }

    private void OnMapWebMessageReceived(CoreWebView2 sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        string rawMessage;
        try
        {
            rawMessage = args.TryGetWebMessageAsString();
        }
        catch (ArgumentException)
        {
            rawMessage = args.WebMessageAsJson;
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
                    _mapHostReady = true;
                    _lastPushedSceneJson = null;
                    _lastPushedSelectedEntryId = _viewModel.SelectedEntryId;
                    if (_viewModel.CurrentScene is null)
                    {
                        _viewModel.RefreshMapScene();
                    }
                    UpdateMapHost(pushSelection: false, forceScenePush: true);
                    break;

                case "pick":
                    HandleWebViewPick(root);
                    break;

                case "place_coordinate":
                    HandleWebViewPlaceCoordinate(root);
                    break;

                case "projection_changed":
                    HandleWebViewProjectionChanged(root);
                    break;

                case "viewport_changed":
                    HandleWebViewViewportChanged(root);
                    break;
            }
        }
        catch (Exception ex)
        {
            WorkspaceErrorText.Text = $"Map bridge message error: {ex.Message}";
        }
    }

    private void HandleWebViewPick(JsonElement root)
    {
        if (!TryReadDouble(root, "lat", out var lat) || !TryReadDouble(root, "lon", out var lon))
        {
            return;
        }

        var toleranceDeg = TryReadDouble(root, "toleranceDeg", out var tol) ? tol : 0.05;
        string? hintEntryId = null;
        if (root.TryGetProperty("entryId", out var entryElem) && entryElem.ValueKind == JsonValueKind.String)
        {
            hintEntryId = entryElem.GetString();
        }

        try
        {
            _viewModel.HandleMapPick(lat, lon, toleranceDeg, hintEntryId);
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        _lastPushedSelectedEntryId = _viewModel.SelectedEntryId;
        SyncSelectionFromViewModel();
        WorkspaceStatusText.Text = _viewModel.LastStatusMessage;
        WorkspaceErrorText.Text = _viewModel.LastErrorMessage ?? string.Empty;
        UpdateMapHost(pushSelection: false);
    }

    private void HandleWebViewPlaceCoordinate(JsonElement root)
    {
        if (!TryReadDouble(root, "lat", out var lat) || !TryReadDouble(root, "lon", out var lon))
        {
            return;
        }

        if (string.IsNullOrWhiteSpace(_viewModel.SelectedEntryId))
        {
            _viewModel.SetPickLocationMode(false);
            WorkspaceErrorText.Text = "Select a record row before setting coordinates on the map.";
            UpdateMapHost(pushSelection: false);
            return;
        }

        try
        {
            _viewModel.PlaceSelectedEntryAt(lat, lon);
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        SyncUiFromViewModel();
    }

    private void HandleWebViewProjectionChanged(JsonElement root)
    {
        var projection = root.TryGetProperty("projection", out var projElem) && projElem.ValueKind == JsonValueKind.String
            ? projElem.GetString()
            : "planar2d";

        var normalized = WorkspaceViewModel.NormalizeProjection(projection);
        var viewport = TryReadViewport(root, "viewport");
        try
        {
            if (viewport is not null)
            {
                _viewModel.RefreshMapScene(viewport.WithProjection(normalized));
            }
            else
            {
                _viewModel.SetProjection(normalized);
            }
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        WorkspaceStatusText.Text = _viewModel.LastStatusMessage;
        WorkspaceErrorText.Text = _viewModel.LastErrorMessage ?? string.Empty;
        UpdateMapHost(pushSelection: false);
    }

    private void HandleWebViewViewportChanged(JsonElement root)
    {
        var viewport = TryReadViewport(root, "viewport");
        if (viewport is null)
        {
            return;
        }

        try
        {
            _viewModel.RefreshMapScene(viewport);
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        UpdateMapHost(pushSelection: false);
    }

    private async Task PushMapStateToWebViewAsync(bool pushSelection, bool forceScenePush)
    {
        if (!_mapWebViewReady || !_mapHostReady || _mapWebViewFailed || MapWebView.CoreWebView2 is null)
        {
            return;
        }

        var sceneJson = _viewModel.CurrentSceneJson;
        if (!string.IsNullOrEmpty(sceneJson) &&
            (forceScenePush || !string.Equals(sceneJson, _lastPushedSceneJson, StringComparison.Ordinal)))
        {
            _lastPushedSceneJson = sceneJson;
            var sceneArg = JsonSerializer.Serialize(sceneJson);
            await ExecuteMapScriptAsync(
                $"if (window.StarMapCanvas) window.StarMapCanvas.setScene({sceneArg});");
        }

        if (pushSelection &&
            !string.Equals(_viewModel.SelectedEntryId, _lastPushedSelectedEntryId, StringComparison.Ordinal))
        {
            _lastPushedSelectedEntryId = _viewModel.SelectedEntryId;
            var selectedArg = _viewModel.SelectedEntryId is null
                ? "null"
                : JsonSerializer.Serialize(_viewModel.SelectedEntryId);
            await ExecuteMapScriptAsync(
                $"if (window.StarMapCanvas) window.StarMapCanvas.setSelected({selectedArg});");
        }

        var modeArg = _viewModel.PickLocationMode ? "true" : "false";
        await ExecuteMapScriptAsync(
            $"if (window.StarMapCanvas) window.StarMapCanvas.setPickLocationMode({modeArg});");
    }

    private async Task ExecuteMapScriptAsync(string script)
    {
        if (!_mapWebViewReady || !_mapHostReady || _mapWebViewFailed || MapWebView.CoreWebView2 is null)
        {
            return;
        }

        try
        {
            await MapWebView.CoreWebView2.ExecuteScriptAsync(script);
        }
        catch (Exception)
        {
            // Best-effort JS bridge; ignore transient errors if WebView2 is closing.
        }
    }

    private static bool TryReadDouble(JsonElement root, string propertyName, out double value)
    {
        if (root.TryGetProperty(propertyName, out var elem) &&
            elem.ValueKind == JsonValueKind.Number &&
            elem.TryGetDouble(out value))
        {
            return true;
        }

        value = 0.0;
        return false;
    }

    private static ViewportBbox? TryReadViewport(JsonElement root, string propertyName)
    {
        if (!root.TryGetProperty(propertyName, out var vpElem) || vpElem.ValueKind != JsonValueKind.Object)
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
