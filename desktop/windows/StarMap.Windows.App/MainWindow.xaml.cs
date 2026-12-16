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
    public string PositionSummary { get; set; } = "待定位";

    internal static WorkspaceRowItem From(WorkspaceEntryRow row) => new()
    {
        EntryId = row.EntryId,
        Title = row.Title,
        Material = string.IsNullOrWhiteSpace(row.Material) ? "未分类" : row.Material,
        BuiltYearDisplay = row.BuiltYearDisplay,
        Status = string.IsNullOrWhiteSpace(row.Status) ? "draft" : row.Status,
        PositionSummary = row.IsPlaced
            ? $"({row.Latitude!.Value:F4}, {row.Longitude!.Value:F4})"
            : "待定位",
    };
}

/// <summary>
/// XAML-bindable layer rail item with standard get/set properties for WinUI 3 compiled bindings.
/// </summary>
public sealed class LayerRailItem
{
    public string LayerId { get; set; } = string.Empty;
    public string DisplayName { get; set; } = string.Empty;
    public string CountLabel { get; set; } = "0";
}

public sealed partial class MainWindow : Window
{
    private enum WorkspaceViewMode
    {
        Map,
        Split,
        Table,
    }

    private readonly WorkspaceViewModel _viewModel;
    private readonly ObservableCollection<LayerRailItem> _layerItems = new();
    private readonly ObservableCollection<WorkspaceRowItem> _displayRows = new();
    private readonly ObservableCollection<WorkspaceRowItem> _unplacedRows = new();
    private WorkspaceViewMode _currentViewMode = WorkspaceViewMode.Map;
    private bool _isInspectorOpen;
    private bool _syncingSelection;
    private bool _mapWebViewInitStarted;
    private bool _mapWebViewReady;
    private bool _mapHostReady;
    private bool _mapWebViewFailed;
    private string? _lastPushedSceneJson;
    private string? _lastPushedSelectedEntryId;
    private bool? _lastPushedPickLocationMode;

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

        // Open directly onto the heroic full-bleed 3D Globe on startup.
        _viewModel.SwitchSurface(WorkspaceSurface.MapCanvas);
        _viewModel.SetProjection("globe3d");

        LayerRailList.ItemsSource = _layerItems;
        UnplacedList.ItemsSource = _unplacedRows;
        WorkspaceDataTable.ItemsSource = _displayRows;
        RootGrid.Loaded += OnRootGridLoaded;
        Closed += OnWindowClosed;

        ApplyViewMode(WorkspaceViewMode.Map);
        SetInspectorOpen(false);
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

    private void OnViewMapClicked(object sender, RoutedEventArgs e) => ApplyViewMode(WorkspaceViewMode.Map);

    private void OnViewSplitClicked(object sender, RoutedEventArgs e) => ApplyViewMode(WorkspaceViewMode.Split);

    private void OnViewTableClicked(object sender, RoutedEventArgs e) => ApplyViewMode(WorkspaceViewMode.Table);

    private void OnToggleInspectorClicked(object sender, RoutedEventArgs e) => SetInspectorOpen(!_isInspectorOpen);

    private void OnCloseInspectorClicked(object sender, RoutedEventArgs e) => SetInspectorOpen(false);

    private void OnSearchRecordsTextChanged(object sender, TextChangedEventArgs e)
    {
        _viewModel.SearchQuery = SearchRecordsBox.Text ?? string.Empty;
        RefreshRecordListsFromViewModel();
    }

    private void OnLayerSelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingSelection)
        {
            return;
        }

        if (LayerRailList.SelectedItem is LayerRailItem item &&
            !string.Equals(item.LayerId, _viewModel.ActiveLayerId, StringComparison.Ordinal))
        {
            _viewModel.TryLoadExistingLayer(item.LayerId);
            SyncUiFromViewModel();
        }
    }

    private void OnUnplacedSelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_syncingSelection)
        {
            return;
        }

        if (UnplacedList.SelectedItem is WorkspaceRowItem item)
        {
            _viewModel.SelectEntry(item.EntryId);
            SetInspectorOpen(true);
            SyncSelectionFromViewModel();
            UpdateMapHost(pushSelection: true);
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
            SetInspectorOpen(true);
            SyncSelectionFromViewModel();
            UpdateMapHost(pushSelection: true);
        }
    }

    private void OnPlaceUnplacedFromRailClicked(object sender, RoutedEventArgs e)
    {
        if (sender is Button button && button.Tag is string entryId && !string.IsNullOrWhiteSpace(entryId))
        {
            _viewModel.SelectEntry(entryId);
            SyncSelectionFromViewModel();
        }

        if (_currentViewMode == WorkspaceViewMode.Table)
        {
            ApplyViewMode(WorkspaceViewMode.Map);
        }

        _viewModel.SetPickLocationMode(true);
        WorkspaceStatusText.Text = _viewModel.LastStatusMessage;
        UpdatePickButtonVisuals();
        _ = SyncPickLocationModeToWebViewAsync(force: true);
    }

    private void OnPickOnMapFromInspectorClicked(object sender, RoutedEventArgs e)
    {
        if (_currentViewMode == WorkspaceViewMode.Table)
        {
            ApplyViewMode(WorkspaceViewMode.Split);
        }

        _viewModel.SetPickLocationMode(!_viewModel.PickLocationMode);
        WorkspaceStatusText.Text = _viewModel.LastStatusMessage;
        UpdatePickButtonVisuals();
        _ = SyncPickLocationModeToWebViewAsync(force: true);
    }

    private async void OnNewLayerClicked(object sender, RoutedEventArgs e)
    {
        if (RootGrid.XamlRoot is null)
        {
            return;
        }

        var nameBox = new TextBox
        {
            Header = "图层名称",
            PlaceholderText = "例如：湿地观鸟、城市建筑、影视取景",
        };

        var templateCombo = new ComboBox
        {
            Header = "图层模板",
            HorizontalAlignment = HorizontalAlignment.Stretch,
        };
        templateCombo.Items.Add(new ComboBoxItem { Content = "建筑观察", Tag = "architecture" });
        templateCombo.Items.Add(new ComboBoxItem { Content = "观鸟记录", Tag = "birding" });
        templateCombo.Items.Add(new ComboBoxItem { Content = "影视取景", Tag = "cinema" });
        templateCombo.Items.Add(new ComboBoxItem { Content = "旅行足迹", Tag = "travel" });
        templateCombo.Items.Add(new ComboBoxItem { Content = "空白图层", Tag = "blank" });
        templateCombo.SelectedIndex = 0;

        var dialogContent = new StackPanel { Spacing = 12 };
        dialogContent.Children.Add(nameBox);
        dialogContent.Children.Add(templateCombo);

        var dialog = new ContentDialog
        {
            Title = "新建自由图层",
            PrimaryButtonText = "创建图层",
            CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Primary,
            Content = dialogContent,
            XamlRoot = RootGrid.XamlRoot,
        };

        ContentDialogResult result;
        try
        {
            result = await dialog.ShowAsync();
        }
        catch (Exception)
        {
            return;
        }

        if (result != ContentDialogResult.Primary)
        {
            return;
        }

        var selectedItem = templateCombo.SelectedItem as ComboBoxItem;
        var templateKey = selectedItem?.Tag as string ?? "architecture";
        var fallbackLabel = selectedItem?.Content as string ?? "新图层";
        var displayName = string.IsNullOrWhiteSpace(nameBox.Text)
            ? fallbackLabel
            : nameBox.Text.Trim();
        var layerId = $"custom:{templateKey}_{Guid.NewGuid().ToString("N")[..8]}";

        try
        {
            _viewModel.CreateFreeLayer(layerId, displayName, templateKey);
            if (!string.IsNullOrEmpty(SearchRecordsBox.Text))
            {
                SearchRecordsBox.Text = string.Empty;
                _viewModel.SearchQuery = string.Empty;
            }
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        SyncUiFromViewModel();
        UpdateMapHost(pushSelection: false, forceScenePush: true);
    }

    private void OnNewRecordClicked(object sender, RoutedEventArgs e) => CreateAndEditNewRecord();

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
        var nextMode = _currentViewMode switch
        {
            WorkspaceViewMode.Map => WorkspaceViewMode.Split,
            WorkspaceViewMode.Split => WorkspaceViewMode.Table,
            _ => WorkspaceViewMode.Map,
        };
        ApplyViewMode(nextMode);
    }

    private void OnNewRecordAcceleratorInvoked(KeyboardAccelerator sender, KeyboardAcceleratorInvokedEventArgs args)
    {
        args.Handled = true;
        CreateAndEditNewRecord();
    }

    private void OnUndoClicked(object sender, RoutedEventArgs e) => ExecuteUndo();

    private void OnSaveClicked(object sender, RoutedEventArgs e) => SaveInspectorEdits();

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
            WorkspaceErrorText.Text = "请先选择一条记录后再保存坐标。";
            return;
        }

        if (!double.TryParse(InspectorLatBox.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out var lat) ||
            !double.TryParse(InspectorLonBox.Text, NumberStyles.Float, CultureInfo.InvariantCulture, out var lon))
        {
            WorkspaceErrorText.Text = "请输入有效的数字纬度和经度。";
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

    private void CreateAndEditNewRecord()
    {
        try
        {
            _viewModel.CreateRecord("未命名记录", string.Empty, DateTime.Now.Year, "draft");
            if (!string.IsNullOrEmpty(SearchRecordsBox.Text))
            {
                SearchRecordsBox.Text = string.Empty;
                _viewModel.SearchQuery = string.Empty;
            }
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        SetInspectorOpen(true);
        SyncUiFromViewModel();
        InspectorTitleBox.Focus(FocusState.Programmatic);
        InspectorTitleBox.SelectAll();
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

    private void ApplyViewMode(WorkspaceViewMode mode)
    {
        _currentViewMode = mode;

        switch (mode)
        {
            case WorkspaceViewMode.Map:
                TableStageColumn.Width = new GridLength(0);
                DataTableGrid.Visibility = Visibility.Collapsed;
                MapStageColumn.Width = new GridLength(1, GridUnitType.Star);
                MapStageBorder.Visibility = Visibility.Visible;
                _viewModel.SwitchSurface(WorkspaceSurface.MapCanvas);
                break;

            case WorkspaceViewMode.Split:
                if (_isInspectorOpen)
                {
                    SetInspectorOpen(false);
                }
                TableStageColumn.Width = new GridLength(1, GridUnitType.Star);
                DataTableGrid.Visibility = Visibility.Visible;
                MapStageColumn.Width = new GridLength(1.25, GridUnitType.Star);
                MapStageBorder.Visibility = Visibility.Visible;
                _viewModel.SwitchSurface(WorkspaceSurface.MapCanvas);
                break;

            case WorkspaceViewMode.Table:
                TableStageColumn.Width = new GridLength(1, GridUnitType.Star);
                DataTableGrid.Visibility = Visibility.Visible;
                MapStageColumn.Width = new GridLength(0);
                MapStageBorder.Visibility = Visibility.Collapsed;
                _viewModel.SwitchSurface(WorkspaceSurface.DataTable);
                break;
        }

        var accentStyle = ResolveAccentButtonStyle();
        ViewMapButton.Style = mode == WorkspaceViewMode.Map ? accentStyle : null;
        ViewSplitButton.Style = mode == WorkspaceViewMode.Split ? accentStyle : null;
        ViewTableButton.Style = mode == WorkspaceViewMode.Table ? accentStyle : null;

        if (mode != WorkspaceViewMode.Table)
        {
            _ = InitializeMapWebViewAsync();
            _ = NotifyMapResizeAsync();
        }

        WorkspaceStatusText.Text = _viewModel.LastStatusMessage;
    }

    private void SetInspectorOpen(bool open)
    {
        _isInspectorOpen = open;
        InspectorDrawerBorder.Visibility = open ? Visibility.Visible : Visibility.Collapsed;

        var accentStyle = ResolveAccentButtonStyle();
        ToggleInspectorButton.Style = open ? accentStyle : null;

        if (_currentViewMode != WorkspaceViewMode.Table)
        {
            _ = NotifyMapResizeAsync();
        }
    }

    private void SyncUiFromViewModel()
    {
        var audit = _viewModel.RuntimeAudit;
        SqliteAuditBadge.Text = audit is not null
            ? $"SQLite {audit.Version} · {(audit.WalResetFixVerified ? "离线就绪" : "审计异常")}"
            : "Format v5 · 离线就绪";

        PlacedCountText.Text = $"已定位 {_viewModel.PlacedCount}";
        UnplacedCountText.Text = $"待定位 {_viewModel.UnplacedCount}";
        UnplacedSectionCountText.Text = _viewModel.UnplacedCount.ToString(CultureInfo.InvariantCulture);
        LibraryRevisionText.Text = $"本地库 rev {_viewModel.LibraryRevision}";
        WorkspaceStatusText.Text = _viewModel.LastStatusMessage;
        WorkspaceErrorText.Text = _viewModel.LastErrorMessage ?? string.Empty;

        _syncingSelection = true;
        try
        {
            _layerItems.Clear();
            foreach (var layerId in _viewModel.LayerIds)
            {
                _layerItems.Add(new LayerRailItem
                {
                    LayerId = layerId,
                    DisplayName = _viewModel.GetLayerDisplayName(layerId),
                    CountLabel = _viewModel.GetLayerEntryCount(layerId).ToString(CultureInfo.InvariantCulture),
                });
            }

            LayerRailList.SelectedItem = _layerItems.FirstOrDefault(
                l => string.Equals(l.LayerId, _viewModel.ActiveLayerId, StringComparison.Ordinal));
        }
        finally
        {
            _syncingSelection = false;
        }

        RefreshRecordListsFromViewModel();
        UpdatePickButtonVisuals();
        UpdateMapHost(pushSelection: true);
    }

    private void RefreshRecordListsFromViewModel()
    {
        _syncingSelection = true;
        try
        {
            var filtered = _viewModel.GetFilteredEntries(_viewModel.SearchQuery);
            _displayRows.Clear();
            foreach (var entry in filtered)
            {
                _displayRows.Add(WorkspaceRowItem.From(entry));
            }

            _unplacedRows.Clear();
            foreach (var entry in _viewModel.Entries.Where(r => !r.IsPlaced))
            {
                _unplacedRows.Add(WorkspaceRowItem.From(entry));
            }

            var hasUnplaced = _unplacedRows.Count > 0;
            UnplacedEmptyHint.Visibility = hasUnplaced ? Visibility.Collapsed : Visibility.Visible;
            UnplacedList.Visibility = hasUnplaced ? Visibility.Visible : Visibility.Collapsed;

            var selectedRow = _viewModel.SelectedEntryId is null
                ? null
                : _viewModel.Entries.FirstOrDefault(r => r.EntryId == _viewModel.SelectedEntryId);

            WorkspaceDataTable.SelectedItem = selectedRow is null
                ? null
                : _displayRows.FirstOrDefault(r => r.EntryId == selectedRow.EntryId);
            UnplacedList.SelectedItem = selectedRow is null
                ? null
                : _unplacedRows.FirstOrDefault(r => r.EntryId == selectedRow.EntryId);

            PopulateInspector(selectedRow);
        }
        finally
        {
            _syncingSelection = false;
        }
    }

    private void SyncSelectionFromViewModel()
    {
        _syncingSelection = true;
        try
        {
            var selectedRow = _viewModel.SelectedEntryId is null
                ? null
                : _viewModel.Entries.FirstOrDefault(r => r.EntryId == _viewModel.SelectedEntryId);
            WorkspaceDataTable.SelectedItem = selectedRow is null
                ? null
                : _displayRows.FirstOrDefault(r => r.EntryId == selectedRow.EntryId);
            UnplacedList.SelectedItem = selectedRow is null
                ? null
                : _unplacedRows.FirstOrDefault(r => r.EntryId == selectedRow.EntryId);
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
            InspectorEntryIdText.Text = "未选择记录";
            InspectorTitleBox.Text = string.Empty;
            InspectorMaterialBox.Text = string.Empty;
            InspectorYearBox.Text = string.Empty;
            InspectorStatusBox.Text = string.Empty;
            InspectorLatBox.Text = string.Empty;
            InspectorLonBox.Text = string.Empty;
            InspectorPositionBadge.Text = "未选择";
            return;
        }

        InspectorEntryIdText.Text = $"{row.EntryId} · rev {row.Revision}";
        InspectorTitleBox.Text = row.Title;
        InspectorMaterialBox.Text = row.Material;
        InspectorYearBox.Text = row.BuiltYear?.ToString(CultureInfo.InvariantCulture) ?? string.Empty;
        InspectorStatusBox.Text = row.Status;
        InspectorLatBox.Text = row.Latitude?.ToString("F6", CultureInfo.InvariantCulture) ?? string.Empty;
        InspectorLonBox.Text = row.Longitude?.ToString("F6", CultureInfo.InvariantCulture) ?? string.Empty;
        InspectorPositionBadge.Text = row.IsPlaced ? "已定位" : "待定位";
    }

    private void UpdatePickButtonVisuals()
    {
        var accentStyle = ResolveAccentButtonStyle();
        PickOnMapButton.Style = _viewModel.PickLocationMode ? accentStyle : null;
        PickOnMapButton.Content = _viewModel.PickLocationMode
            ? "取消地图点选"
            : "在地图上点选位置";
    }

    private void UpdateMapHost(bool pushSelection = false, bool forceScenePush = false)
    {
        var scene = _viewModel.CurrentScene;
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

            var assetsDir = Path.Combine(AppContext.BaseDirectory, "Assets");
            var hostPath = Path.Combine(assetsDir, "starmap-map-host.html");
            if (!File.Exists(hostPath))
            {
                ShowMapFallback($"Map host HTML not found at {hostPath}");
                return;
            }

            core.SetVirtualHostNameToFolderMapping(
                "starmap.local",
                assetsDir,
                CoreWebView2HostResourceAccessKind.Allow);
            MapFallbackOverlay.Visibility = Visibility.Collapsed;
            core.Navigate("https://starmap.local/starmap-map-host.html");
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
                    _lastPushedPickLocationMode = false;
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
            WorkspaceErrorText.Text = $"地图桥接消息异常: {ex.Message}";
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

        var previousLayerId = _viewModel.ActiveLayerId;
        PickSceneResult? result = null;
        try
        {
            result = _viewModel.HandleMapPick(lat, lon, toleranceDeg, hintEntryId);
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        var hitMatched = (result is not null && result.Hits.Count > 0) ||
            (!string.IsNullOrEmpty(hintEntryId) &&
             string.Equals(_viewModel.SelectedEntryId, hintEntryId, StringComparison.Ordinal));

        _lastPushedSelectedEntryId = _viewModel.SelectedEntryId;

        if (hitMatched)
        {
            SetInspectorOpen(true);
        }

        if (!string.Equals(previousLayerId, _viewModel.ActiveLayerId, StringComparison.Ordinal))
        {
            SyncUiFromViewModel();
        }
        else
        {
            SyncSelectionFromViewModel();
            WorkspaceStatusText.Text = _viewModel.LastStatusMessage;
            WorkspaceErrorText.Text = _viewModel.LastErrorMessage ?? string.Empty;
            UpdateMapHost(pushSelection: false);
        }
    }

    private void HandleWebViewPlaceCoordinate(JsonElement root)
    {
        if (!TryReadDouble(root, "lat", out var lat) || !TryReadDouble(root, "lon", out var lon))
        {
            return;
        }

        try
        {
            if (!string.IsNullOrWhiteSpace(_viewModel.SelectedEntryId))
            {
                _viewModel.PlaceSelectedEntryAt(lat, lon);
            }
            else
            {
                _viewModel.SetPickLocationMode(false);
                _viewModel.CreateRecord("新标点", string.Empty, DateTime.Now.Year, "draft", lat, lon);
            }
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        _lastPushedPickLocationMode = false;
        SetInspectorOpen(true);
        SyncUiFromViewModel();
        UpdateMapHost(pushSelection: true, forceScenePush: true);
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

        var prevParity = _viewModel.LastParitySha256;
        var prevFeatureCount = _viewModel.CurrentScene?.Features.Count ?? -1;

        try
        {
            _viewModel.RefreshMapScene(viewport);
        }
        catch (StarMapBridgeException)
        {
            // Error details are captured on ViewModel.LastErrorMessage.
        }

        // Avoid pushing setScene back on pure pan/zoom when the resolved feature set is unchanged,
        // preventing redundant MapLibre projection re-applications during smooth 3D globe zooming.
        var nextFeatureCount = _viewModel.CurrentScene?.Features.Count ?? -1;
        if (string.Equals(prevParity, _viewModel.LastParitySha256, StringComparison.Ordinal) &&
            prevFeatureCount == nextFeatureCount)
        {
            _lastPushedSceneJson = _viewModel.CurrentSceneJson;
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

        await SyncPickLocationModeToWebViewAsync(force: false);
    }

    private async Task SyncPickLocationModeToWebViewAsync(bool force)
    {
        if (!_mapWebViewReady || !_mapHostReady || _mapWebViewFailed || MapWebView.CoreWebView2 is null)
        {
            return;
        }

        if (!force && _lastPushedPickLocationMode == _viewModel.PickLocationMode)
        {
            return;
        }

        _lastPushedPickLocationMode = _viewModel.PickLocationMode;
        var modeArg = _viewModel.PickLocationMode ? "true" : "false";
        await ExecuteMapScriptAsync(
            $"if (window.StarMapCanvas) window.StarMapCanvas.setPickLocationMode({modeArg});");
    }

    private async Task NotifyMapResizeAsync()
    {
        if (!_mapWebViewReady || !_mapHostReady || _mapWebViewFailed || MapWebView.CoreWebView2 is null)
        {
            return;
        }

        await ExecuteMapScriptAsync("window.dispatchEvent(new Event('resize'));");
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

    private static Style? ResolveAccentButtonStyle()
    {
        if (Application.Current.Resources.TryGetValue("AccentButtonStyle", out var accentObj) &&
            accentObj is Style resolvedAccent)
        {
            return resolvedAccent;
        }
        return null;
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
