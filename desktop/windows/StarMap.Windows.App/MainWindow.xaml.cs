using System.Collections.ObjectModel;
using System.Globalization;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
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

        LayerRailList.ItemsSource = _viewModel.LayerIds;
        WorkspaceDataTable.ItemsSource = _displayRows;
        Closed += OnWindowClosed;

        SyncUiFromViewModel();
    }

    private void OnWindowClosed(object sender, WindowEventArgs args)
    {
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
            UpdateMapHost();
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
        ToggleMapButton.Content = isMapActive ? "Show Table (Ctrl+M)" : "Toggle Map (Ctrl+M)";

        UpdateMapHost();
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

    private void UpdateMapHost()
    {
        var doc = _viewModel.ActiveMapDocument;
        MapTitleText.Text = doc?.Title ?? "Map Host";
        MapThemeText.Text = doc is not null ? $"Theme: {doc.ThemeId} · rev {doc.Revision}" : string.Empty;
        MapSelectedEntryText.Text = $"Focused record: {_viewModel.SelectedEntry?.Title ?? "None"} ({_viewModel.SelectedEntryId ?? "-"})";

        MapPinsList.ItemsSource = _viewModel.Entries
            .Where(r => r.IsPlaced)
            .Select(r => $"{r.Title} — ({r.Latitude:F4}, {r.Longitude:F4})")
            .ToList();
    }
}
