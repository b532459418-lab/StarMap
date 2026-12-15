package app.starmap.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.starmap.mobile.EntryRecord
import app.starmap.mobile.OfflineCaptureController

enum class PlacementFilter {
    ALL,
    PLACED,
    UNPLACED,
}

data class LayerEntryItemUi(
    val entry: EntryRecord,
    val title: String,
    val subtitle: String,
    val positionStatus: String,
    val attachmentState: String?,
)

data class LayerListUiState(
    val layerId: String,
    val layerDisplayName: String,
    val totalCount: Int,
    val placedCount: Int,
    val unplacedCount: Int,
    val activeFilter: PlacementFilter = PlacementFilter.ALL,
    val items: List<LayerEntryItemUi> = emptyList(),
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LayerListScreen(
    uiState: LayerListUiState,
    onFilterSelected: (PlacementFilter) -> Unit,
    onEntryClick: (EntryRecord) -> Unit,
    onNewObservationClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val visibleItems = when (uiState.activeFilter) {
        PlacementFilter.ALL -> uiState.items
        PlacementFilter.PLACED -> uiState.items.filter { it.positionStatus == "placed" }
        PlacementFilter.UNPLACED -> uiState.items.filter { it.positionStatus != "placed" }
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            TopAppBar(
                title = { Text(text = uiState.layerDisplayName) },
            )
        },
        floatingActionButton = {
            FloatingActionButton(onClick = onNewObservationClick) {
                Text(
                    text = "+ Observe",
                    modifier = Modifier.padding(horizontal = 14.dp),
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = "Layer ${uiState.layerId} • Total ${uiState.totalCount} " +
                    "(Placed ${uiState.placedCount} / Unplaced ${uiState.unplacedCount})",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilterChip(
                    selected = uiState.activeFilter == PlacementFilter.ALL,
                    onClick = { onFilterSelected(PlacementFilter.ALL) },
                    label = { Text(text = "All (${uiState.totalCount})") },
                )
                FilterChip(
                    selected = uiState.activeFilter == PlacementFilter.PLACED,
                    onClick = { onFilterSelected(PlacementFilter.PLACED) },
                    label = { Text(text = "Placed (${uiState.placedCount})") },
                )
                FilterChip(
                    selected = uiState.activeFilter == PlacementFilter.UNPLACED,
                    onClick = { onFilterSelected(PlacementFilter.UNPLACED) },
                    label = { Text(text = "Unplaced (${uiState.unplacedCount})") },
                )
            }

            if (visibleItems.isEmpty()) {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                    ),
                ) {
                    Text(
                        text = "No entries match the selected filter.",
                        modifier = Modifier.padding(16.dp),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(bottom = 84.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(items = visibleItems, key = { it.entry.entryId }) { item ->
                        LayerEntryCard(
                            item = item,
                            onClick = { onEntryClick(item.entry) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LayerEntryCard(
    item: LayerEntryItemUi,
    onClick: () -> Unit,
) {
    Card(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = item.title,
                    style = MaterialTheme.typography.titleMedium,
                )
                AssistChip(
                    onClick = {},
                    label = {
                        Text(
                            text = item.positionStatus,
                            style = MaterialTheme.typography.labelSmall,
                        )
                    },
                )
            }

            if (item.subtitle.isNotBlank()) {
                Text(
                    text = item.subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "rev ${item.entry.revision}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                item.attachmentState?.let { attState ->
                    if (attState == OfflineCaptureController.ATTACHMENT_STATE_LOCAL_REGISTERED || attState.isNotBlank()) {
                        AttachmentStateBadge(state = attState)
                    }
                }
            }
        }
    }
}
