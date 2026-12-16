package app.starmap.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.starmap.mobile.CaptureObservationResult
import app.starmap.mobile.GeoPoint
import app.starmap.mobile.OfflineCaptureController
import app.starmap.mobile.PhotoHandleRef

/**
 * Immutable UI state for [CaptureObservationScreen].
 *
 * Notice [draftRequestId] is stable for the lifetime of a draft so Android OS process death or
 * configuration retry replays the same `requestId` idempotently in Rust Format v5 SQLite (S2).
 */
data class CaptureObservationUiState(
    val draftEntryId: String,
    val draftRequestId: String,
    val targetBuildingEntityId: String,
    val targetBuildingDisplayName: String,
    val note: String = "",
    val observedAtIso: String = OfflineCaptureController.DEFAULT_OBSERVED_AT,
    val locationPermissionGranted: Boolean = false,
    val currentCoordinates: GeoPoint? = null,
    val attachedPhoto: PhotoHandleRef? = null,
    val attachmentState: String? = null,
    val lastCaptureResult: CaptureObservationResult? = null,
    val isSaving: Boolean = false,
    val statusMessage: String? = null,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CaptureObservationScreen(
    uiState: CaptureObservationUiState,
    onNoteChanged: (String) -> Unit,
    onPickPhoto: () -> Unit,
    onClearPhoto: () -> Unit,
    onSaveOffline: () -> Unit,
    onExportPortableBackup: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            TopAppBar(
                title = { Text(text = "Offline Field Observation") },
            )
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .padding(horizontal = 16.dp, vertical = 12.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!uiState.locationPermissionGranted) {
                LocationDeniedBanner()
            }

            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
                ),
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = "Linked Building",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = uiState.targetBuildingDisplayName,
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Text(
                        text = "Entity: ${uiState.targetBuildingEntityId}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            OutlinedTextField(
                value = uiState.note,
                onValueChange = onNoteChanged,
                modifier = Modifier.fillMaxWidth(),
                label = { Text(text = "Observation Note") },
                placeholder = { Text(text = "Record facade, joinery, lighting, or site notes offline...") },
                minLines = 3,
                maxLines = 6,
            )

            AttachmentSection(
                photo = uiState.attachedPhoto,
                attachmentState = uiState.attachmentState,
                onPickPhoto = onPickPhoto,
                onClearPhoto = onClearPhoto,
            )

            uiState.lastCaptureResult?.let { result ->
                CaptureReceiptCard(result = result)
            }

            uiState.statusMessage?.let { message ->
                Text(
                    text = message,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.primary,
                )
            }

            Spacer(modifier = Modifier.height(4.dp))

            Button(
                onClick = onSaveOffline,
                enabled = !uiState.isSaving && uiState.targetBuildingEntityId.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = if (uiState.isSaving) {
                        "Saving to Format v5 SQLite..."
                    } else {
                        "Save Observation Offline"
                    },
                )
            }

            OutlinedButton(
                onClick = onExportPortableBackup,
                enabled = !uiState.isSaving,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(text = "Export Portable Exchange Backup (.db)")
            }
        }
    }
}

@Composable
private fun LocationDeniedBanner() {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.secondaryContainer,
        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = "Location Denied — Saving Without GPS",
                style = MaterialTheme.typography.titleSmall,
            )
            Text(
                text = "Offline capture stays enabled. Your observation will inherit the linked " +
                    "building's position or save cleanly in the Unplaced list.",
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}

@Composable
private fun AttachmentSection(
    photo: PhotoHandleRef?,
    attachmentState: String?,
    onPickPhoto: () -> Unit,
    onClearPhoto: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        ),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Photo Attachment (Handle Only)",
                    style = MaterialTheme.typography.titleSmall,
                )
                AttachmentStateBadge(state = attachmentState ?: if (photo != null) "local_registered" else "none")
            }

            if (photo == null) {
                Text(
                    text = "Select a photo via Android Photo Picker. Raw photo bytes never cross starmap_bridge.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedButton(onClick = onPickPhoto) {
                    Text(text = "Choose Photo (Photo Picker)")
                }
            } else {
                Text(
                    text = photo.displayName ?: photo.attachmentId,
                    style = MaterialTheme.typography.bodyMedium,
                )
                Text(
                    text = "${photo.mimeType} • ${photo.handleUri}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onPickPhoto) {
                        Text(text = "Replace Photo")
                    }
                    OutlinedButton(onClick = onClearPhoto) {
                        Text(text = "Remove")
                    }
                }
            }
        }
    }
}

@Composable
fun AttachmentStateBadge(
    state: String,
    modifier: Modifier = Modifier,
) {
    val label = when (state) {
        OfflineCaptureController.ATTACHMENT_STATE_LOCAL_REGISTERED -> "local_registered"
        "none" -> "no_attachment"
        else -> state
    }
    AssistChip(
        onClick = {},
        label = { Text(text = label, style = MaterialTheme.typography.labelSmall) },
        modifier = modifier,
    )
}

@Composable
private fun CaptureReceiptCard(result: CaptureObservationResult) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.tertiaryContainer,
            contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
        ),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = "Saved Locally (rev ${result.receipt.entryRevision})",
                style = MaterialTheme.typography.titleSmall,
            )
            Text(
                text = "Position: ${result.resolvedPosition.status} • " +
                    "Idempotent replay: ${result.receipt.idempotentReplay}",
                style = MaterialTheme.typography.bodySmall,
            )
            result.attachmentState?.let { attState ->
                Text(
                    text = "Attachment state: $attState",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}
