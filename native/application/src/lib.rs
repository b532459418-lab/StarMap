use serde::{Deserialize, Serialize};
use starmap_domain::{
    canonical_payload_digest, BoundPlaceSnapshot, Distribution, DomainError, EntityRecord,
    EntryRecord, GeoPoint, LayerDef, OfflinePlaceProjection, PlaceBinding, PositionMode,
    ResolvedPositionStatus, BRIDGE_CONTRACT_VERSION, DEFINITION_SCHEMA_VERSION,
    STORE_FORMAT_VERSION, STYLE_CATALOG_VERSION,
};
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenLibraryRequest {
    pub library_id: String,
    pub host_bridge_version: u32,
    pub distribution: Distribution,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenLibraryResponse {
    pub handle: u64,
    pub library_id: String,
    pub bridge_contract_version: u32,
    pub store_format_version: u32,
    pub definition_schema_version: u32,
    pub style_catalog_version: u32,
    pub library_revision: u64,
    pub distribution: Distribution,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveEntryRequest {
    pub request_id: String,
    pub layer_id: String,
    pub entry_id: String,
    pub entity_id: Option<String>,
    pub expected_revision: Option<u64>,
    pub patch: BTreeMap<String, serde_json::Value>,
    pub task_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveEntryReceipt {
    pub request_id: String,
    pub entry_id: String,
    pub entry_revision: u64,
    pub library_revision: u64,
    pub idempotent_replay: bool,
    pub position_status: ResolvedPositionStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedPosition {
    pub entry_id: String,
    pub status: ResolvedPositionStatus,
    pub points: Vec<GeoPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryViewResponse {
    pub layer_id: String,
    pub library_revision: u64,
    pub total_count: usize,
    pub placed_count: usize,
    pub unplaced_count: usize,
    pub entries: Vec<EntryRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoReceipt {
    pub undone: bool,
    pub library_revision: u64,
}

#[derive(Debug, Clone)]
enum UndoAction {
    RestoreEntry {
        entry_id: String,
        previous: Option<EntryRecord>,
    },
    RestoreBinding {
        binding_id: String,
        previous: Option<PlaceBinding>,
    },
}

#[derive(Debug, Clone)]
struct StoredReceipt {
    digest: String,
    receipt: SaveEntryReceipt,
}

#[derive(Debug, Clone)]
pub struct LibrarySession {
    pub library_id: String,
    pub distribution: Distribution,
    pub library_revision: u64,
    pub restriction_epoch: u64,
    pub layers: BTreeMap<String, LayerDef>,
    pub entities: BTreeMap<String, EntityRecord>,
    pub entries: BTreeMap<String, EntryRecord>,
    pub bindings: BTreeMap<String, PlaceBinding>,
    pub snapshots: BTreeMap<String, BoundPlaceSnapshot>,
    receipts: BTreeMap<String, StoredReceipt>,
    undo_stack: Vec<UndoAction>,
    cancelled_tasks: HashSet<String>,
}

impl LibrarySession {
    pub fn open(req: OpenLibraryRequest) -> Result<Self, DomainError> {
        if req.host_bridge_version != BRIDGE_CONTRACT_VERSION {
            return Err(DomainError::VersionMismatch {
                host: req.host_bridge_version,
                core: BRIDGE_CONTRACT_VERSION,
            });
        }
        if req.library_id.trim().is_empty() {
            return Err(DomainError::InvalidRequest {
                message: "libraryId must not be empty".to_string(),
            });
        }
        Ok(Self {
            library_id: req.library_id,
            distribution: req.distribution,
            library_revision: 1,
            restriction_epoch: 1,
            layers: BTreeMap::new(),
            entities: BTreeMap::new(),
            entries: BTreeMap::new(),
            bindings: BTreeMap::new(),
            snapshots: BTreeMap::new(),
            receipts: BTreeMap::new(),
            undo_stack: Vec::new(),
            cancelled_tasks: HashSet::new(),
        })
    }

    pub fn cancel_task(&mut self, task_id: String) {
        self.cancelled_tasks.insert(task_id);
    }

    pub fn create_layer(&mut self, layer: LayerDef) -> Result<u64, DomainError> {
        layer.spatial_mapping.validate(&layer.layer_id)?;
        self.layers.insert(layer.layer_id.clone(), layer);
        self.library_revision += 1;
        Ok(self.library_revision)
    }

    pub fn describe_layer(&self, layer_id: &str) -> Result<LayerDef, DomainError> {
        self.layers
            .get(layer_id)
            .cloned()
            .ok_or_else(|| DomainError::NotFound {
                id: layer_id.to_string(),
            })
    }

    pub fn upsert_entity(&mut self, entity: EntityRecord) -> u64 {
        self.entities.insert(entity.entity_id.clone(), entity);
        self.library_revision += 1;
        self.library_revision
    }

    pub fn save_entry(&mut self, req: SaveEntryRequest) -> Result<SaveEntryReceipt, DomainError> {
        if let Some(tid) = req.task_id.as_ref() {
            if self.cancelled_tasks.contains(tid) {
                return Err(DomainError::Cancelled {
                    task_id: tid.clone(),
                });
            }
        }
        if !self.layers.contains_key(&req.layer_id) {
            return Err(DomainError::NotFound {
                id: req.layer_id.clone(),
            });
        }

        let canonical_req = serde_json::json!({
            "layerId": &req.layer_id,
            "entryId": &req.entry_id,
            "entityId": &req.entity_id,
            "patch": &req.patch,
        });
        let digest = canonical_payload_digest(&canonical_req);

        if let Some(existing) = self.receipts.get(&req.request_id) {
            if existing.digest == digest {
                let mut replay = existing.receipt.clone();
                replay.idempotent_replay = true;
                return Ok(replay);
            } else {
                return Err(DomainError::IdempotencyDigestMismatch {
                    request_id: req.request_id,
                });
            }
        }

        // Validate any coordinate points present in patch
        if let Some(layer) = self.layers.get(&req.layer_id) {
            if let Some(geom_key) = layer.spatial_mapping.primary_geometry_field.as_ref() {
                if let Some(val) = req.patch.get(geom_key) {
                    if !val.is_null() {
                        let pt: GeoPoint = serde_json::from_value(val.clone()).map_err(|e| {
                            DomainError::InvalidRequest {
                                message: format!("invalid geometry field '{geom_key}': {e}"),
                            }
                        })?;
                        pt.validate()?;
                    }
                }
            }
        }

        let prev = self.entries.get(&req.entry_id).cloned();
        if let Some(exp) = req.expected_revision {
            let actual = prev.as_ref().map(|e| e.revision).unwrap_or(0);
            if actual != exp {
                return Err(DomainError::RevisionConflict {
                    target_id: req.entry_id,
                    expected: exp,
                    actual,
                });
            }
        }

        let next = match prev.clone() {
            Some(mut e) => {
                e.revision += 1;
                if req.entity_id.is_some() {
                    e.entity_id = req.entity_id.clone();
                }
                for (k, v) in &req.patch {
                    e.values.insert(k.clone(), v.clone());
                }
                e
            }
            None => EntryRecord {
                entry_id: req.entry_id.clone(),
                layer_id: req.layer_id.clone(),
                entity_id: req.entity_id.clone(),
                revision: 1,
                values: req.patch.clone(),
            },
        };

        let entry_rev = next.revision;
        let entry_id = next.entry_id.clone();
        self.entries.insert(entry_id.clone(), next.clone());
        self.undo_stack.push(UndoAction::RestoreEntry {
            entry_id: entry_id.clone(),
            previous: prev,
        });
        self.library_revision += 1;

        let pos = self.resolve_entry_position(&entry_id)?;
        let receipt = SaveEntryReceipt {
            request_id: req.request_id.clone(),
            entry_id,
            entry_revision: entry_rev,
            library_revision: self.library_revision,
            idempotent_replay: false,
            position_status: pos.status,
        };
        self.receipts.insert(
            req.request_id,
            StoredReceipt {
                digest,
                receipt: receipt.clone(),
            },
        );
        Ok(receipt)
    }

    pub fn bind_place(&mut self, binding: PlaceBinding) -> Result<u64, DomainError> {
        if let Some(anchor) = binding.private_anchor.as_ref() {
            anchor.validate()?;
        }
        let prev = self.bindings.get(&binding.binding_id).cloned();
        self.undo_stack.push(UndoAction::RestoreBinding {
            binding_id: binding.binding_id.clone(),
            previous: prev,
        });
        self.bindings.insert(binding.binding_id.clone(), binding);
        self.library_revision += 1;
        Ok(self.library_revision)
    }

    pub fn put_bound_snapshot(&mut self, snap: BoundPlaceSnapshot) {
        if snap.restriction_epoch > self.restriction_epoch {
            self.restriction_epoch = snap.restriction_epoch;
        }
        self.snapshots.insert(snap.public_place_id.clone(), snap);
    }

    pub fn bump_restriction_epoch(&mut self, epoch: u64) {
        if epoch > self.restriction_epoch {
            self.restriction_epoch = epoch;
        }
    }

    pub fn read_bound_place(
        &self,
        public_place_id: &str,
        locale_chain: &[String],
    ) -> Result<OfflinePlaceProjection, DomainError> {
        let snap = self
            .snapshots
            .get(public_place_id)
            .ok_or_else(|| DomainError::NotFound {
                id: public_place_id.to_string(),
            })?;
        Ok(snap.project_offline(self.restriction_epoch, locale_chain))
    }

    pub fn resolve_entry_position(&self, entry_id: &str) -> Result<ResolvedPosition, DomainError> {
        let entry = self
            .entries
            .get(entry_id)
            .ok_or_else(|| DomainError::NotFound {
                id: entry_id.to_string(),
            })?;
        let layer = self
            .layers
            .get(&entry.layer_id)
            .ok_or_else(|| DomainError::NotFound {
                id: entry.layer_id.clone(),
            })?;

        // 1. Direct geometry field on entry
        if let Some(geom_key) = layer.spatial_mapping.primary_geometry_field.as_ref() {
            if let Some(val) = entry.values.get(geom_key) {
                if !val.is_null() {
                    if let Ok(pt) = serde_json::from_value::<GeoPoint>(val.clone()) {
                        return Ok(ResolvedPosition {
                            entry_id: entry_id.to_string(),
                            status: ResolvedPositionStatus::Placed,
                            points: vec![pt],
                        });
                    }
                }
            }
        }

        // 2. Explicit place binding for entry or its entity
        let mut binding_points = Vec::new();
        for b in self.bindings.values() {
            let matches_target = b.target_id == entry.entry_id
                || entry
                    .entity_id
                    .as_deref()
                    .map(|eid| eid == b.target_id)
                    .unwrap_or(false);
            if !matches_target {
                continue;
            }
            match b.position_mode {
                PositionMode::PrivateAnchor | PositionMode::EventSnapshot => {
                    if let Some(pt) = b.private_anchor.clone() {
                        binding_points.push(pt);
                    }
                }
                PositionMode::FollowPublic => {
                    if let Some(pid) = b.public_place_id.as_ref() {
                        if let Some(snap) = self.snapshots.get(pid) {
                            let proj = snap.project_offline(self.restriction_epoch, &[]);
                            if let Some(pt) = proj.point {
                                binding_points.push(pt);
                            }
                        }
                    }
                }
            }
        }
        if !binding_points.is_empty() {
            return Ok(ResolvedPosition {
                entry_id: entry_id.to_string(),
                status: ResolvedPositionStatus::Placed,
                points: binding_points,
            });
        }

        // 3. Fallback relation inherited positions (e.g. observation -> building, film -> filming spots)
        if let Some(rel_key) = layer.spatial_mapping.fallback_relation.as_ref() {
            if let Some(rel_val) = entry.values.get(rel_key) {
                let target_ids: Vec<String> = match rel_val {
                    serde_json::Value::String(s) => vec![s.clone()],
                    serde_json::Value::Array(arr) => arr
                        .iter()
                        .filter_map(|v| v.as_str().map(|s| s.to_string()))
                        .collect(),
                    _ => Vec::new(),
                };
                let mut inherited = Vec::new();
                for tid in target_ids {
                    for other in self.entries.values() {
                        if other.entry_id == entry.entry_id {
                            continue;
                        }
                        let is_match = other.entry_id == tid
                            || other.entity_id.as_deref() == Some(tid.as_str());
                        if !is_match {
                            continue;
                        }
                        if let Some(other_layer) = self.layers.get(&other.layer_id) {
                            if let Some(gk) =
                                other_layer.spatial_mapping.primary_geometry_field.as_ref()
                            {
                                if let Some(val) = other.values.get(gk) {
                                    if let Ok(pt) = serde_json::from_value::<GeoPoint>(val.clone())
                                    {
                                        inherited.push(pt);
                                    }
                                }
                            }
                        }
                    }
                }
                if !inherited.is_empty() {
                    return Ok(ResolvedPosition {
                        entry_id: entry_id.to_string(),
                        status: ResolvedPositionStatus::Placed,
                        points: inherited,
                    });
                }
            }
        }

        Ok(ResolvedPosition {
            entry_id: entry_id.to_string(),
            status: ResolvedPositionStatus::Unplaced,
            points: Vec::new(),
        })
    }

    pub fn undo(&mut self) -> UndoReceipt {
        if let Some(action) = self.undo_stack.pop() {
            match action {
                UndoAction::RestoreEntry { entry_id, previous } => match previous {
                    Some(prev) => {
                        self.entries.insert(entry_id, prev);
                    }
                    None => {
                        self.entries.remove(&entry_id);
                    }
                },
                UndoAction::RestoreBinding {
                    binding_id,
                    previous,
                } => match previous {
                    Some(prev) => {
                        self.bindings.insert(binding_id, prev);
                    }
                    None => {
                        self.bindings.remove(&binding_id);
                    }
                },
            }
            self.library_revision += 1;
            UndoReceipt {
                undone: true,
                library_revision: self.library_revision,
            }
        } else {
            UndoReceipt {
                undone: false,
                library_revision: self.library_revision,
            }
        }
    }

    pub fn query_view(&self, layer_id: &str) -> Result<QueryViewResponse, DomainError> {
        if !self.layers.contains_key(layer_id) {
            return Err(DomainError::NotFound {
                id: layer_id.to_string(),
            });
        }
        let entries: Vec<EntryRecord> = self
            .entries
            .values()
            .filter(|e| e.layer_id == layer_id)
            .cloned()
            .collect();
        let mut placed_count = 0usize;
        for e in &entries {
            if let Ok(pos) = self.resolve_entry_position(&e.entry_id) {
                if pos.status == ResolvedPositionStatus::Placed {
                    placed_count += 1;
                }
            }
        }
        let total_count = entries.len();
        Ok(QueryViewResponse {
            layer_id: layer_id.to_string(),
            library_revision: self.library_revision,
            total_count,
            placed_count,
            unplaced_count: total_count.saturating_sub(placed_count),
            entries,
        })
    }

    pub fn open_response(&self, handle: u64) -> OpenLibraryResponse {
        OpenLibraryResponse {
            handle,
            library_id: self.library_id.clone(),
            bridge_contract_version: BRIDGE_CONTRACT_VERSION,
            store_format_version: STORE_FORMAT_VERSION,
            definition_schema_version: DEFINITION_SCHEMA_VERSION,
            style_catalog_version: STYLE_CATALOG_VERSION,
            library_revision: self.library_revision,
            distribution: self.distribution,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use starmap_domain::{FieldDef, PositionPrecision, SpatialMapping, SpatialMode};

    fn make_arch_session() -> LibrarySession {
        let mut sess = LibrarySession::open(OpenLibraryRequest {
            library_id: "lib-test-01".into(),
            host_bridge_version: BRIDGE_CONTRACT_VERSION,
            distribution: Distribution::Community,
        })
        .unwrap();

        sess.create_layer(LayerDef {
            layer_id: "custom:architecture".into(),
            name: BTreeMap::from([("zh-Hans".into(), "建筑观察".into())]),
            definition_revision: 1,
            spatial_mapping: SpatialMapping {
                mode: SpatialMode::DirectOrBinding,
                primary_geometry_field: Some("f_point".into()),
                fallback_relation: None,
                allow_unplaced: true,
            },
            fields: vec![FieldDef {
                key: "f_title".into(),
                label: BTreeMap::from([("en".into(), "Title".into())]),
                field_type: "text".into(),
                required: true,
            }],
        })
        .unwrap();
        sess
    }

    #[test]
    fn f1_roundtrip_unplaced_to_placed_and_undo() {
        let mut sess = make_arch_session();

        // 1. Write unplaced record
        let r1 = sess
            .save_entry(SaveEntryRequest {
                request_id: "req-1".into(),
                layer_id: "custom:architecture".into(),
                entry_id: "rec-northbank".into(),
                entity_id: Some("ent-northbank".into()),
                expected_revision: None,
                patch: BTreeMap::from([
                    ("f_title".into(), serde_json::json!("北岸旧仓 / Northbank")),
                    ("f_point".into(), serde_json::Value::Null),
                ]),
                task_id: None,
            })
            .unwrap();
        assert_eq!(r1.position_status, ResolvedPositionStatus::Unplaced);
        assert_eq!(sess.query_view("custom:architecture").unwrap().unplaced_count, 1);

        // 2. Patch coordinates (placed: 0 -> 1)
        let r2 = sess
            .save_entry(SaveEntryRequest {
                request_id: "req-2".into(),
                layer_id: "custom:architecture".into(),
                entry_id: "rec-northbank".into(),
                entity_id: None,
                expected_revision: Some(1),
                patch: BTreeMap::from([(
                    "f_point".into(),
                    serde_json::json!({"lat": 35.681236, "lon": 139.767125, "precision": "exact"}),
                )]),
                task_id: None,
            })
            .unwrap();
        assert_eq!(r2.position_status, ResolvedPositionStatus::Placed);
        assert_eq!(r2.entry_revision, 2);

        // 3. Idempotent retry returns same receipt
        let r2_retry = sess
            .save_entry(SaveEntryRequest {
                request_id: "req-2".into(),
                layer_id: "custom:architecture".into(),
                entry_id: "rec-northbank".into(),
                entity_id: None,
                expected_revision: Some(1),
                patch: BTreeMap::from([(
                    "f_point".into(),
                    serde_json::json!({"lat": 35.681236, "lon": 139.767125, "precision": "exact"}),
                )]),
                task_id: None,
            })
            .unwrap();
        assert!(r2_retry.idempotent_replay);
        assert_eq!(r2_retry.entry_revision, 2);

        // 4. Same requestId with different payload is rejected
        let r2_tampered = sess.save_entry(SaveEntryRequest {
            request_id: "req-2".into(),
            layer_id: "custom:architecture".into(),
            entry_id: "rec-northbank".into(),
            entity_id: None,
            expected_revision: Some(1),
            patch: BTreeMap::from([("f_title".into(), serde_json::json!("Tampered"))]),
            task_id: None,
        });
        assert!(matches!(
            r2_tampered,
            Err(DomainError::IdempotencyDigestMismatch { .. })
        ));

        // 5. Undo reverts back to unplaced
        let u = sess.undo();
        assert!(u.undone);
        assert_eq!(
            sess.resolve_entry_position("rec-northbank").unwrap().status,
            ResolvedPositionStatus::Unplaced
        );
    }

    #[test]
    fn rejects_incompatible_bridge_version() {
        let err = LibrarySession::open(OpenLibraryRequest {
            library_id: "lib-bad".into(),
            host_bridge_version: 999,
            distribution: Distribution::Official,
        });
        assert!(matches!(err, Err(DomainError::VersionMismatch { .. })));
    }

    #[test]
    fn cancels_task_before_commit() {
        let mut sess = make_arch_session();
        sess.cancel_task("task-cancel-1".into());
        let err = sess.save_entry(SaveEntryRequest {
            request_id: "req-c".into(),
            layer_id: "custom:architecture".into(),
            entry_id: "rec-c".into(),
            entity_id: None,
            expected_revision: None,
            patch: BTreeMap::from([("f_title".into(), serde_json::json!("Cancelled"))]),
            task_id: Some("task-cancel-1".into()),
        });
        assert!(matches!(err, Err(DomainError::Cancelled { .. })));
    }

    #[test]
    fn relation_inherited_position_works_for_s6_cinema_and_observations() {
        let mut sess = make_arch_session();
        sess.create_layer(LayerDef {
            layer_id: "custom:observation".into(),
            name: BTreeMap::from([("en".into(), "Observation".into())]),
            definition_revision: 1,
            spatial_mapping: SpatialMapping {
                mode: SpatialMode::RelationInherited,
                primary_geometry_field: None,
                fallback_relation: Some("rel_building".into()),
                allow_unplaced: true,
            },
            fields: vec![],
        })
        .unwrap();

        sess.save_entry(SaveEntryRequest {
            request_id: "req-b1".into(),
            layer_id: "custom:architecture".into(),
            entry_id: "rec-b1".into(),
            entity_id: Some("ent-b1".into()),
            expected_revision: None,
            patch: BTreeMap::from([(
                "f_point".into(),
                serde_json::json!({"lat": 47.376887, "lon": 8.541694, "precision": "exact"}),
            )]),
            task_id: None,
        })
        .unwrap();

        let obs = sess
            .save_entry(SaveEntryRequest {
                request_id: "req-obs1".into(),
                layer_id: "custom:observation".into(),
                entry_id: "rec-obs1".into(),
                entity_id: None,
                expected_revision: None,
                patch: BTreeMap::from([("rel_building".into(), serde_json::json!("ent-b1"))]),
                task_id: None,
            })
            .unwrap();
        assert_eq!(obs.position_status, ResolvedPositionStatus::Placed);
        let pos = sess.resolve_entry_position("rec-obs1").unwrap();
        assert_eq!(pos.points.len(), 1);
        assert_eq!(pos.points[0].precision, PositionPrecision::Exact);
    }
}
