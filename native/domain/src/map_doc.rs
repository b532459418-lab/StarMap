use crate::{resolve_style_preset, DomainError, StyleResolution};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const KNOWN_THEMES: &[&str] = &["editorial_light", "editorial_dark", "satellite_contrast"];
pub const KNOWN_PRESETS: &[&str] = &[
    "pin.default.neutral",
    "pin.architectural.minimal",
    "pin.reading.warm",
    "pin.cinema.slate",
    "pin.birding.amber",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EditScope {
    MapOnly,
    LayerDefault,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapLayerRef {
    pub ref_id: String,
    pub layer_id: String,
    pub preset_id: String,
    pub visible: bool,
    #[serde(default)]
    pub label_field_override: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapBlock {
    pub block_id: String,
    pub kind: String,
    pub order: i64,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub source_layer_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapDocument {
    pub map_id: String,
    pub title: String,
    pub revision: u64,
    pub theme_id: String,
    pub layer_refs: Vec<MapLayerRef>,
    pub blocks: Vec<MapBlock>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapStyleDiagnostic {
    pub target_id: String,
    pub requested: String,
    pub effective: String,
    pub fallback_applied: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapChangePreview {
    pub map_id: String,
    pub scope: EditScope,
    pub affected_layer_refs: Vec<String>,
    pub diagnostics: Vec<MapStyleDiagnostic>,
    pub preview_digest: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapChangeIntent {
    pub map_id: String,
    pub expected_revision: u64,
    pub scope: EditScope,
    pub target_scope_intent: EditScope,
    pub new_title: Option<String>,
    pub new_theme_id: Option<String>,
    pub layer_ref_preset_patch: BTreeMap<String, String>,
    pub reorder_block: Option<BlockReorder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockReorder {
    pub block_id: String,
    pub after_block_id: Option<String>,
}

impl MapDocument {
    pub fn validate(&self, existing_layers: &HashSet<String>) -> Result<Vec<MapStyleDiagnostic>, DomainError> {
        let mut diagnostics = Vec::new();
        let mut seen_refs = HashSet::new();
        for lref in &self.layer_refs {
            if !seen_refs.insert(lref.ref_id.as_str()) {
                return Err(DomainError::InvalidRequest {
                    message: format!("duplicate layerRef '{}'", lref.ref_id),
                });
            }
            if !existing_layers.contains(&lref.layer_id) {
                return Err(DomainError::NotFound {
                    id: lref.layer_id.clone(),
                });
            }
            let pres: StyleResolution = resolve_style_preset(&lref.preset_id, KNOWN_PRESETS);
            if pres.fallback_applied {
                diagnostics.push(MapStyleDiagnostic {
                    target_id: lref.ref_id.clone(),
                    requested: pres.requested_preset_id,
                    effective: pres.effective_preset_id,
                    fallback_applied: true,
                });
            }
        }

        if !KNOWN_THEMES.contains(&self.theme_id.as_str()) {
            diagnostics.push(MapStyleDiagnostic {
                target_id: self.map_id.clone(),
                requested: self.theme_id.clone(),
                effective: "editorial_light".to_string(),
                fallback_applied: true,
            });
        }

        let mut seen_blocks = HashSet::new();
        for b in &self.blocks {
            if !seen_blocks.insert(b.block_id.as_str()) {
                return Err(DomainError::InvalidRequest {
                    message: format!("duplicate blockId '{}'", b.block_id),
                });
            }
            if let Some(src) = b.source_layer_ref.as_deref() {
                if !seen_refs.contains(src) {
                    return Err(DomainError::NotFound {
                        id: src.to_string(),
                    });
                }
            }
        }
        Ok(diagnostics)
    }

    /// Reorders a block using immutable block IDs (anchor-based, never blind full-array overwrite).
    pub fn apply_reorder(&mut self, reorder: &BlockReorder) -> Result<(), DomainError> {
        let idx = self
            .blocks
            .iter()
            .position(|b| b.block_id == reorder.block_id)
            .ok_or_else(|| DomainError::NotFound {
                id: reorder.block_id.clone(),
            })?;
        let item = self.blocks.remove(idx);
        let insert_at = match reorder.after_block_id.as_deref() {
            None => 0,
            Some(anchor) => {
                let pos = self
                    .blocks
                    .iter()
                    .position(|b| b.block_id == anchor)
                    .ok_or_else(|| DomainError::NotFound {
                        id: anchor.to_string(),
                    })?;
                pos + 1
            }
        };
        self.blocks.insert(insert_at, item);
        for (i, blk) in self.blocks.iter_mut().enumerate() {
            blk.order = (i + 1) as i64;
        }
        Ok(())
    }
}
