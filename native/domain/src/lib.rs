pub mod map_doc;
pub mod rollup;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use thiserror::Error;

pub const BRIDGE_CONTRACT_VERSION: u32 = 1;
pub const STORE_FORMAT_VERSION: u32 = 5;
pub const DEFINITION_SCHEMA_VERSION: u32 = 1;
pub const STYLE_CATALOG_VERSION: u32 = 1;

#[derive(Debug, Error, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "code", content = "detail")]
pub enum DomainError {
    #[error("bridge contract version mismatch: host={host}, core={core}")]
    #[serde(rename = "VERSION_MISMATCH")]
    VersionMismatch { host: u32, core: u32 },

    #[error("layer '{layer_id}' must define at least one valid spatial source")]
    #[serde(rename = "MISSING_SPATIAL_SOURCE")]
    MissingSpatialSource { layer_id: String },

    #[error("relation cycle detected at node '{node}'")]
    #[serde(rename = "SCHEMA_CYCLE_DETECTED")]
    SchemaCycleDetected { node: String },

    #[error("idempotency conflict for request '{request_id}': payload digest differs")]
    #[serde(rename = "IDEMPOTENCY_DIGEST_MISMATCH")]
    IdempotencyDigestMismatch { request_id: String },

    #[error("revision conflict on '{target_id}': expected={expected}, actual={actual}")]
    #[serde(rename = "REVISION_CONFLICT")]
    RevisionConflict {
        target_id: String,
        expected: u64,
        actual: u64,
    },

    #[error("entity or entry not found: '{id}'")]
    #[serde(rename = "NOT_FOUND")]
    NotFound { id: String },

    #[error("library handle is closed or invalid")]
    #[serde(rename = "LIBRARY_CLOSED")]
    LibraryClosed,

    #[error("operation cancelled before commit: '{task_id}'")]
    #[serde(rename = "CANCELLED")]
    Cancelled { task_id: String },

    #[error("invalid coordinate: lat={lat}, lon={lon}")]
    #[serde(rename = "INVALID_COORDINATE")]
    InvalidCoordinate { lat: String, lon: String },

    #[error("invalid request: {message}")]
    #[serde(rename = "INVALID_REQUEST")]
    InvalidRequest { message: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Distribution {
    Community,
    Official,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PositionPrecision {
    Exact,
    City,
    Region,
    Hidden,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GeoPoint {
    pub lat: f64,
    pub lon: f64,
    pub precision: PositionPrecision,
}

impl GeoPoint {
    pub fn validate(&self) -> Result<(), DomainError> {
        if !self.lat.is_finite()
            || !self.lon.is_finite()
            || self.lat < -90.0
            || self.lat > 90.0
            || self.lon < -180.0
            || self.lon > 180.0
        {
            return Err(DomainError::InvalidCoordinate {
                lat: self.lat.to_string(),
                lon: self.lon.to_string(),
            });
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpatialMode {
    DirectOrBinding,
    RelationInherited,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpatialMapping {
    pub mode: SpatialMode,
    pub primary_geometry_field: Option<String>,
    pub fallback_relation: Option<String>,
    pub allow_unplaced: bool,
}

impl SpatialMapping {
    pub fn validate(&self, layer_id: &str) -> Result<(), DomainError> {
        let has_geom = self
            .primary_geometry_field
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        let has_rel = self
            .fallback_relation
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        if !has_geom && !has_rel {
            return Err(DomainError::MissingSpatialSource {
                layer_id: layer_id.to_string(),
            });
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldDef {
    pub key: String,
    pub label: BTreeMap<String, String>,
    #[serde(rename = "type")]
    pub field_type: String,
    pub required: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerDef {
    pub layer_id: String,
    pub name: BTreeMap<String, String>,
    pub definition_revision: u64,
    pub spatial_mapping: SpatialMapping,
    pub fields: Vec<FieldDef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityRecord {
    pub entity_id: String,
    pub display_name: BTreeMap<String, String>,
    pub memberships: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryRecord {
    pub entry_id: String,
    pub layer_id: String,
    pub entity_id: Option<String>,
    pub revision: u64,
    pub values: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PositionMode {
    FollowPublic,
    PrivateAnchor,
    EventSnapshot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResolvedPositionStatus {
    Placed,
    Unplaced,
    NotCached,
    NeedsReview,
    Unavailable,
    Restricted,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceBinding {
    pub binding_id: String,
    pub target_id: String,
    pub role: String,
    pub public_place_id: Option<String>,
    pub bound_revision: u64,
    pub position_mode: PositionMode,
    pub private_anchor: Option<GeoPoint>,
    pub revision: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OfflineSnapshotStatus {
    Ready,
    Partial,
    Pending,
    OnlineOnly,
    Expired,
    Restricted,
    Removed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoundPlaceSnapshot {
    pub public_place_id: String,
    pub place_revision: u64,
    pub world_release_id: String,
    pub source_policy_revision: String,
    pub restriction_epoch: u64,
    pub status: OfflineSnapshotStatus,
    pub verified_at: String,
    pub expires_at: Option<String>,
    pub field_mask: Vec<String>,
    pub names: BTreeMap<String, String>,
    pub category: Option<String>,
    pub point: Option<GeoPoint>,
    pub address: Option<String>,
}

impl BoundPlaceSnapshot {
    /// Enforce field_mask & restriction_epoch projection so restricted/online-only fields never leak offline.
    pub fn project_offline(
        &self,
        current_restriction_epoch: u64,
        locale_chain: &[String],
    ) -> OfflinePlaceProjection {
        if self.restriction_epoch < current_restriction_epoch
            || matches!(
                self.status,
                OfflineSnapshotStatus::Restricted | OfflineSnapshotStatus::Expired | OfflineSnapshotStatus::Removed
            )
        {
            return OfflinePlaceProjection {
                public_place_id: self.public_place_id.clone(),
                status: OfflineSnapshotStatus::Restricted,
                resolved_name: None,
                category: None,
                point: None,
                address: None,
                verified_at: self.verified_at.clone(),
                world_release_id: self.world_release_id.clone(),
            };
        }

        let allowed: HashSet<&str> = self.field_mask.iter().map(|s| s.as_str()).collect();
        let resolved_name = if allowed.contains("names") {
            resolve_localized_name(&self.names, locale_chain)
        } else {
            None
        };
        let category = if allowed.contains("category") {
            self.category.clone()
        } else {
            None
        };
        let point = if allowed.contains("point") {
            self.point.clone()
        } else {
            None
        };
        let address = if allowed.contains("address") {
            self.address.clone()
        } else {
            None
        };

        OfflinePlaceProjection {
            public_place_id: self.public_place_id.clone(),
            status: self.status,
            resolved_name,
            category,
            point,
            address,
            verified_at: self.verified_at.clone(),
            world_release_id: self.world_release_id.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflinePlaceProjection {
    pub public_place_id: String,
    pub status: OfflineSnapshotStatus,
    pub resolved_name: Option<String>,
    pub category: Option<String>,
    pub point: Option<GeoPoint>,
    pub address: Option<String>,
    pub verified_at: String,
    pub world_release_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleResolution {
    pub requested_preset_id: String,
    pub effective_preset_id: String,
    pub fallback_applied: bool,
    pub preserved_raw_preset_id: String,
}

pub fn resolve_style_preset(requested: &str, known_presets: &[&str]) -> StyleResolution {
    if known_presets.contains(&requested) {
        StyleResolution {
            requested_preset_id: requested.to_string(),
            effective_preset_id: requested.to_string(),
            fallback_applied: false,
            preserved_raw_preset_id: requested.to_string(),
        }
    } else {
        StyleResolution {
            requested_preset_id: requested.to_string(),
            effective_preset_id: "pin.default.neutral".to_string(),
            fallback_applied: true,
            preserved_raw_preset_id: requested.to_string(),
        }
    }
}

pub fn resolve_localized_name(
    names: &BTreeMap<String, String>,
    fallback_chain: &[String],
) -> Option<String> {
    for tag in fallback_chain {
        if let Some(val) = names.get(tag) {
            if !val.trim().is_empty() {
                return Some(val.clone());
            }
        }
    }
    names.values().find(|v| !v.trim().is_empty()).cloned()
}

pub fn validate_relation_acyclic(edges: &[(String, String)]) -> Result<(), DomainError> {
    let mut adj: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    let mut nodes: HashSet<&str> = HashSet::new();
    for (u, v) in edges {
        adj.entry(u.as_str()).or_default().push(v.as_str());
        nodes.insert(u.as_str());
        nodes.insert(v.as_str());
    }
    // 0 = unvisited, 1 = visiting, 2 = done
    let mut color: BTreeMap<&str, u8> = BTreeMap::new();
    fn dfs<'a>(
        node: &'a str,
        adj: &BTreeMap<&'a str, Vec<&'a str>>,
        color: &mut BTreeMap<&'a str, u8>,
    ) -> Result<(), DomainError> {
        color.insert(node, 1);
        if let Some(neighbors) = adj.get(node) {
            for &nxt in neighbors {
                match color.get(nxt).copied().unwrap_or(0) {
                    1 => {
                        return Err(DomainError::SchemaCycleDetected {
                            node: nxt.to_string(),
                        });
                    }
                    0 => dfs(nxt, adj, color)?,
                    _ => {}
                }
            }
        }
        color.insert(node, 2);
        Ok(())
    }
    let mut sorted_nodes: Vec<&str> = nodes.into_iter().collect();
    sorted_nodes.sort_unstable();
    for n in sorted_nodes {
        if color.get(n).copied().unwrap_or(0) == 0 {
            dfs(n, &adj, &mut color)?;
        }
    }
    Ok(())
}

pub fn canonical_payload_digest(value: &serde_json::Value) -> String {
    let bytes = serde_json::to_vec(value).unwrap_or_default();
    let hash = Sha256::digest(&bytes);
    hash.iter().map(|b| format!("{:02x}", b)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_layer_without_spatial_source() {
        let m = SpatialMapping {
            mode: SpatialMode::DirectOrBinding,
            primary_geometry_field: None,
            fallback_relation: None,
            allow_unplaced: true,
        };
        assert_eq!(
            m.validate("custom:invalid"),
            Err(DomainError::MissingSpatialSource {
                layer_id: "custom:invalid".to_string()
            })
        );
    }

    #[test]
    fn detects_relation_cycle() {
        let edges = vec![
            ("A".into(), "B".into()),
            ("B".into(), "C".into()),
            ("C".into(), "A".into()),
        ];
        assert!(matches!(
            validate_relation_acyclic(&edges),
            Err(DomainError::SchemaCycleDetected { .. })
        ));
    }

    #[test]
    fn resolves_bcp47_fallback_without_mixing_scripts() {
        let mut names = BTreeMap::new();
        names.insert("zh-Hans".into(), "河湾图书馆".into());
        names.insert("zh-Hant".into(), "河灣圖書館".into());
        names.insert("en".into(), "Riverbend Library".into());

        let tw_chain = vec!["zh-Hant-TW".into(), "zh-Hant".into(), "en".into()];
        assert_eq!(
            resolve_localized_name(&names, &tw_chain).as_deref(),
            Some("河灣圖書館")
        );
    }

    #[test]
    fn strips_online_only_address_in_l1_projection() {
        let mut names = BTreeMap::new();
        names.insert("zh-Hans".into(), "河湾图书馆".into());
        let snap = BoundPlaceSnapshot {
            public_place_id: "P17".into(),
            place_revision: 8,
            world_release_id: "W42".into(),
            source_policy_revision: "policy-6".into(),
            restriction_epoch: 12,
            status: OfflineSnapshotStatus::Partial,
            verified_at: "2026-12-16T00:00:00Z".into(),
            expires_at: Some("2027-01-15T00:00:00Z".into()),
            field_mask: vec!["names".into(), "category".into()],
            names,
            category: Some("library".into()),
            point: Some(GeoPoint {
                lat: 35.681236,
                lon: 139.767125,
                precision: PositionPrecision::Exact,
            }),
            address: Some("1-2-3 Secret Online-Only Address".into()),
        };

        let proj = snap.project_offline(12, &["zh-Hans".into()]);
        assert_eq!(proj.resolved_name.as_deref(), Some("河湾图书馆"));
        assert!(proj.address.is_none());
        assert!(proj.point.is_none());

        // Bumping restriction epoch revokes offline snapshot immediately
        let revoked = snap.project_offline(13, &["zh-Hans".into()]);
        assert_eq!(revoked.status, OfflineSnapshotStatus::Restricted);
        assert!(revoked.resolved_name.is_none());
    }

    #[test]
    fn unknown_style_preset_falls_back_preserving_raw_value() {
        let res = resolve_style_preset("future.unknown.preset", &["pin.architectural.minimal"]);
        assert!(res.fallback_applied);
        assert_eq!(res.effective_preset_id, "pin.default.neutral");
        assert_eq!(res.preserved_raw_preset_id, "future.unknown.preset");
    }
}
