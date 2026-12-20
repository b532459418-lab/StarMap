use serde::{Deserialize, Serialize};
use starmap_domain::map_doc::{MapChangeIntent, MapChangePreview, MapDocument, MapStyleDiagnostic};
use starmap_domain::rollup::{compute_relation_rollup, RollupOp, RollupResult};
use starmap_domain::{
    canonical_payload_digest, BoundPlaceSnapshot, Distribution, DomainError, EntityRecord,
    EntryRecord, GeoPoint, LayerDef, OfflinePlaceProjection, PlaceBinding, PositionMode,
    ResolvedPositionStatus, BRIDGE_CONTRACT_VERSION, DEFINITION_SCHEMA_VERSION,
    STORE_FORMAT_VERSION, STYLE_CATALOG_VERSION,
};
pub use starmap_store::{WorkspaceCursor, WorkspacePage, BatchImportMetrics, LegacyV4ImportReport, SqliteRuntimeAudit, V5Store};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenLibraryRequest {
    pub library_id: String,
    pub host_bridge_version: u32,
    pub distribution: Distribution,
    #[serde(default)]
    pub db_path: Option<String>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteEntryReceipt {
    pub entry_id: String,
    pub deleted: bool,
    pub library_revision: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchPatchRequest {
    pub layer_id: String,
    pub entry_ids: Vec<String>,
    pub field_key: String,
    pub new_value: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchPatchPreview {
    pub layer_id: String,
    pub field_key: String,
    pub affected_count: usize,
    pub invalid_entry_ids: Vec<String>,
    pub preview_digest: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchPatchReceipt {
    pub updated_count: usize,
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
    RestoreMapDocument {
        map_id: String,
        previous: Option<MapDocument>,
    },
    RestoreBatchEntries {
        previous_entries: Vec<(String, EntryRecord)>,
    },
}

#[derive(Debug, Clone)]
struct StoredReceipt {
    digest: String,
    receipt: SaveEntryReceipt,
}

#[derive(Debug)]
pub struct LibrarySession {
    pub library_id: String,
    pub distribution: Distribution,
    pub library_revision: u64,
    pub restriction_epoch: u64,
    pub layers: BTreeMap<String, LayerDef>,
    pub entities: BTreeMap<String, EntityRecord>,
    pub entries: BTreeMap<String, EntryRecord>,
    pub bindings: BTreeMap<String, PlaceBinding>,
    pub map_documents: BTreeMap<String, MapDocument>,
    pub snapshots: BTreeMap<String, BoundPlaceSnapshot>,
    receipts: BTreeMap<String, StoredReceipt>,
    undo_stack: Vec<UndoAction>,
    cancelled_tasks: HashSet<String>,
    store: Option<V5Store>,
    deferred_entries: bool,
}

impl LibrarySession {
    pub fn open(req: OpenLibraryRequest) -> Result<Self, DomainError> {
        Self::open_impl(req, false)
    }

    /// The bridge can serve the workspace directly from disk. A command that
    /// consults the domain entry graph must call materialize_entries first.
    pub fn open_for_bridge(req: OpenLibraryRequest) -> Result<Self, DomainError> {
        Self::open_impl(req, true)
    }

    fn open_impl(req: OpenLibraryRequest, defer: bool) -> Result<Self, DomainError> {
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

        if let Some(db_path) = req.db_path {
            if db_path.trim().is_empty() {
                return Err(DomainError::InvalidRequest {
                    message: "dbPath must not be empty when provided".to_string(),
                });
            }
            let store = V5Store::open_file(Path::new(&db_path))?;
            let library_revision = store.library_revision();
            let mut restriction_epoch = store.restriction_epoch();

            let mut layers = BTreeMap::new();
            for layer in store.list_layers()? {
                layers.insert(layer.layer_id.clone(), layer);
            }

            let mut entities = BTreeMap::new();
            for entity in store.list_entities()? {
                entities.insert(entity.entity_id.clone(), entity);
            }

            let mut entries = BTreeMap::new();
            if !defer {
                for entry in store.list_all_entries()? {
                    entries.insert(entry.entry_id.clone(), entry);
                }
            }

            let mut bindings = BTreeMap::new();
            for binding in store.list_bindings()? {
                bindings.insert(binding.binding_id.clone(), binding);
            }

            let mut snapshots = BTreeMap::new();
            for snap in store.list_l1_snapshots()? {
                if snap.restriction_epoch > restriction_epoch {
                    restriction_epoch = snap.restriction_epoch;
                }
                snapshots.insert(snap.public_place_id.clone(), snap);
            }

            let mut receipts = BTreeMap::new();
            for (req_id, digest, receipt_json) in store.list_request_receipts()? {
                if let Ok(receipt) = serde_json::from_str::<SaveEntryReceipt>(&receipt_json) {
                    receipts.insert(req_id, StoredReceipt { digest, receipt });
                }
            }

            return Ok(Self {
                library_id: req.library_id,
                distribution: req.distribution,
                library_revision,
                restriction_epoch,
                layers,
                entities,
                entries,
                bindings,
                map_documents: store.list_map_documents()?,
                snapshots,
                receipts,
                undo_stack: Vec::new(),
                cancelled_tasks: HashSet::new(),
                store: Some(store),
                deferred_entries: defer,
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
            map_documents: BTreeMap::new(),
            snapshots: BTreeMap::new(),
            receipts: BTreeMap::new(),
            undo_stack: Vec::new(),
            cancelled_tasks: HashSet::new(),
            store: None,
            deferred_entries: false,
        })
    }

    pub fn materialize_entries(&mut self) -> Result<(), DomainError> {
        if self.deferred_entries {
            let store = self.store.as_ref().ok_or(DomainError::LibraryClosed)?;
            self.entries = store.list_all_entries()?.into_iter()
                .map(|e| (e.entry_id.clone(), e)).collect();
            self.deferred_entries = false;
        }
        Ok(())
    }

    pub fn workspace_page(&mut self, scope: &str, page: WorkspaceCursor) -> Result<WorkspacePage, DomainError> {
        self.store.as_mut().ok_or(DomainError::LibraryClosed)?.workspace_page(scope, page)
    }

    pub fn workspace(&mut self, scope: &str, change: Option<serde_json::Value>) -> Result<serde_json::Value, DomainError> {
        let store = self.store.as_mut().ok_or_else(||DomainError::InvalidRequest{message:"disk required".into()})?;
        let result = store.workspace(scope, change.clone())?;
        if scope == "local" {
            if let Some(delta) = change {
                self.library_revision = result["version"].as_u64().unwrap();
                for item in delta["layers"].as_array().unwrap() {
                    let layer: LayerDef = serde_json::from_value(item.clone()).unwrap();
                    self.layers.insert(layer.layer_id.clone(),layer);
                }
                if self.deferred_entries {
                    self.undo_stack.clear();
                    return Ok(result);
                }
                for item in delta["entries"].as_array().unwrap() {
                    if item["deleted"] == true {
                        self.entries.remove(item["entryId"].as_str().unwrap());
                    } else {
                        let entry: EntryRecord = serde_json::from_value(item.clone()).unwrap();
                        self.entries.insert(entry.entry_id.clone(), entry);
                    }
                }
                self.undo_stack.clear();
            }
        }
        Ok(result)
    }

    pub fn runtime_audit(&self) -> Option<SqliteRuntimeAudit> {
        self.store.as_ref().map(|s| s.runtime_audit().clone())
    }

    pub fn export_portable_backup(&self, target_path: &str) -> Result<(), DomainError> {
        if target_path.trim().is_empty() {
            return Err(DomainError::InvalidRequest {
                message: "targetPath must not be empty".to_string(),
            });
        }
        let store = self.store.as_ref().ok_or_else(|| DomainError::InvalidRequest {
            message: "export_portable_backup requires a disk-backed v5 store (open with dbPath)"
                .to_string(),
        })?;
        store.export_portable_backup(Path::new(target_path))
    }

    pub fn bulk_import_entries(
        &mut self,
        entries: Vec<EntryRecord>,
        chunk_size: usize,
    ) -> Result<BatchImportMetrics, DomainError> {
        for entry in &entries {
            if !self.layers.contains_key(&entry.layer_id) {
                return Err(DomainError::NotFound {
                    id: entry.layer_id.clone(),
                });
            }
        }

        if let Some(store) = self.store.as_mut() {
            let metrics = store.bulk_import_entries(&entries, chunk_size, |_| false)?;
            for entry in entries {
                self.entries.insert(entry.entry_id.clone(), entry);
            }
            self.library_revision = metrics.final_library_revision;
            return Ok(metrics);
        }

        let eff_chunk = chunk_size.clamp(1, 1000);
        let total_entries = entries.len();
        let mut committed_batches = 0usize;
        for chunk in entries.chunks(eff_chunk) {
            for entry in chunk {
                self.entries.insert(entry.entry_id.clone(), entry.clone());
            }
            self.library_revision += 1;
            committed_batches += 1;
        }
        Ok(BatchImportMetrics {
            total_entries,
            committed_batches,
            chunk_size: eff_chunk,
            foreground_yields: 0,
            final_library_revision: self.library_revision,
        })
    }

    pub fn import_legacy_v4(
        &mut self,
        v4_json_path: &str,
    ) -> Result<LegacyV4ImportReport, DomainError> {
        if v4_json_path.trim().is_empty() {
            return Err(DomainError::InvalidRequest {
                message: "v4JsonPath must not be empty".to_string(),
            });
        }
        let path = Path::new(v4_json_path);
        if let Some(store) = self.store.as_mut() {
            let report = store.import_legacy_v4_json_readonly(path)?;
            for layer in store.list_layers()? {
                self.layers.insert(layer.layer_id.clone(), layer);
            }
            for entry in store.list_all_entries()? {
                self.entries.insert(entry.entry_id.clone(), entry);
            }
            self.library_revision = store.library_revision();
            return Ok(report);
        }

        let mut tmp_store = V5Store::open_in_memory()?;
        let report = tmp_store.import_legacy_v4_json_readonly(path)?;
        for layer in tmp_store.list_layers()? {
            self.layers.insert(layer.layer_id.clone(), layer);
        }
        for entry in tmp_store.list_all_entries()? {
            self.entries.insert(entry.entry_id.clone(), entry);
        }
        self.library_revision += 1;
        Ok(report)
    }

    pub fn cancel_task(&mut self, task_id: String) {
        self.cancelled_tasks.insert(task_id);
    }

    pub fn create_layer(&mut self, layer: LayerDef) -> Result<u64, DomainError> {
        layer.spatial_mapping.validate(&layer.layer_id)?;
        if let Some(store) = self.store.as_mut() {
            let rev = store.upsert_layer(&layer)?;
            self.layers.insert(layer.layer_id.clone(), layer);
            self.library_revision = rev;
        } else {
            self.layers.insert(layer.layer_id.clone(), layer);
            self.library_revision += 1;
        }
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

    pub fn list_layers(&self) -> Vec<LayerDef> {
        self.layers.values().cloned().collect()
    }

    pub fn delete_entry(&mut self, entry_id: &str) -> Result<DeleteEntryReceipt, DomainError> {
        let prev = self
            .entries
            .get(entry_id)
            .cloned()
            .ok_or_else(|| DomainError::NotFound {
                id: entry_id.to_string(),
            })?;
        if let Some(store) = self.store.as_mut() {
            let rev = store.delete_entry(entry_id)?;
            self.library_revision = rev;
        } else {
            self.library_revision += 1;
        }
        self.entries.remove(entry_id);
        self.undo_stack.push(UndoAction::RestoreEntry {
            entry_id: entry_id.to_string(),
            previous: Some(prev),
        });
        Ok(DeleteEntryReceipt {
            entry_id: entry_id.to_string(),
            deleted: true,
            library_revision: self.library_revision,
        })
    }

    pub fn upsert_entity(&mut self, entity: EntityRecord) -> Result<u64,DomainError> {
        self.library_revision = if let Some(store)=self.store.as_mut() {
            store.upsert_entity(&entity)?
        } else { self.library_revision+1 };
        self.entities.insert(entity.entity_id.clone(), entity);
        Ok(self.library_revision)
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
        let saved = (|| {
            let pos = self.resolve_entry_position(&entry_id)?;
            let receipt = SaveEntryReceipt {
                request_id: req.request_id.clone(),
                entry_id: entry_id.clone(),
                entry_revision: entry_rev,
                library_revision: self.library_revision + 1,
                idempotent_replay: false,
                position_status: pos.status,
            };
            if let Some(store) = self.store.as_mut() {
                let raw = serde_json::to_string(&receipt).unwrap();
                store.commit_entry(&next, Some((&req.request_id, &digest, &raw, receipt.library_revision)))?;
            }
            Ok(receipt)
        })();
        let receipt = match saved {
            Ok(r) => r,
            Err(e) => {
                if let Some(old) = prev { self.entries.insert(entry_id,old); }
                else { self.entries.remove(&entry_id); }
                return Err(e);
            }
        };
        self.library_revision = receipt.library_revision;
        self.undo_stack.push(UndoAction::RestoreEntry {entry_id, previous:prev});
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
        if let Some(store) = self.store.as_mut() {
            let rev = store.put_place_binding(&binding)?;
            self.library_revision = rev;
        } else {
            self.library_revision += 1;
        }
        let prev = self.bindings.get(&binding.binding_id).cloned();
        self.undo_stack.push(UndoAction::RestoreBinding {
            binding_id: binding.binding_id.clone(),
            previous: prev,
        });
        self.bindings.insert(binding.binding_id.clone(), binding);
        Ok(self.library_revision)
    }

    pub fn put_bound_snapshot(&mut self, snap: BoundPlaceSnapshot) -> Result<(), DomainError> {
        self.put_bound_snapshot_with_portability(snap, false)
    }

    pub fn put_bound_snapshot_with_portability(
        &mut self,
        snap: BoundPlaceSnapshot,
        portable: bool,
    ) -> Result<(), DomainError> {
        if let Some(store) = self.store.as_mut() {
            store.put_l1_snapshot(&snap, portable)?;
        }
        self.restriction_epoch = self.restriction_epoch.max(snap.restriction_epoch);
        self.snapshots.insert(snap.public_place_id.clone(), snap);
        Ok(())
    }

    pub fn bump_restriction_epoch(&mut self, epoch: u64) -> Result<(), DomainError> {
        if epoch > self.restriction_epoch {
            if let Some(store) = self.store.as_mut() { store.set_restriction_epoch(epoch)?; }
            self.restriction_epoch = epoch;
        }
        Ok(())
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
        if self.store.as_ref().is_some_and(|store| !store.snapshot_current(snap)) {
            let mut unavailable = snap.clone();
            unavailable.status = starmap_domain::OfflineSnapshotStatus::Restricted;
            return Ok(unavailable.project_offline(self.restriction_epoch, locale_chain));
        }
        Ok(snap.project_offline(self.restriction_epoch, locale_chain))
    }

    /// Resolve the common path without cloning geometry or allocating a point list.
    pub fn direct_point(layer: &LayerDef, entry: &EntryRecord) -> Option<GeoPoint> {
        let key = layer.spatial_mapping.primary_geometry_field.as_ref()?;
        GeoPoint::deserialize(entry.values.get(key)?).ok()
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

        if let Some(pt) = Self::direct_point(layer, entry) {
            return Ok(ResolvedPosition {
                entry_id: entry_id.to_string(),
                status: ResolvedPositionStatus::Placed,
                points: vec![pt],
            });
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
                        if let Ok(proj) = self.read_bound_place(pid,&[]) {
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

    pub fn undo(&mut self) -> Result<UndoReceipt,DomainError> {
        // Keep both the in-memory state and the undo item intact on I/O failure.
        let Some(action) = self.undo_stack.last() else {
            return Ok(UndoReceipt {undone:false,library_revision:self.library_revision});
        };
        self.library_revision = if let Some(store) = self.store.as_mut() {
            match action {
                UndoAction::RestoreEntry{previous:Some(entry),..}=>store.upsert_entry(entry)?,
                UndoAction::RestoreEntry{entry_id,previous:None}=>store.delete_entry(entry_id)?,
                UndoAction::RestoreBinding{previous:Some(binding),..}=>store.put_place_binding(binding)?,
                UndoAction::RestoreBinding{binding_id,previous:None}=>store.delete_binding(binding_id)?,
                UndoAction::RestoreMapDocument{map_id,previous}=>store.save_map_document(map_id,previous.as_ref())?,
                UndoAction::RestoreBatchEntries{previous_entries}=>{
                    let restored:Vec<_>=previous_entries.iter().map(|(_,v)|v.clone()).collect();
                    store.bulk_import_entries(&restored,restored.len(),|_|false)?.final_library_revision
                }
            }
        } else { self.library_revision+1 };
        match self.undo_stack.pop().unwrap() {
            UndoAction::RestoreEntry{entry_id,previous}=>{
                if let Some(value)=previous {self.entries.insert(entry_id,value);}
                else {self.entries.remove(&entry_id);}
            }
            UndoAction::RestoreBinding{binding_id,previous}=>{
                if let Some(value)=previous {self.bindings.insert(binding_id,value);}
                else {self.bindings.remove(&binding_id);}
            }
            UndoAction::RestoreMapDocument{map_id,previous}=>{
                if let Some(value)=previous {self.map_documents.insert(map_id,value);}
                else {self.map_documents.remove(&map_id);}
            }
            UndoAction::RestoreBatchEntries{previous_entries}=>self.entries.extend(previous_entries),
        }
        Ok(UndoReceipt {undone:true,library_revision:self.library_revision})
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

    pub fn upsert_map_document(
        &mut self,
        doc: MapDocument,
    ) -> Result<(u64, Vec<MapStyleDiagnostic>), DomainError> {
        let existing_layers: HashSet<String> = self.layers.keys().cloned().collect();
        let diags = doc.validate(&existing_layers)?;
        let prev = self.map_documents.get(&doc.map_id).cloned();
        self.library_revision = if let Some(store) = self.store.as_mut() {
            store.save_map_document(&doc.map_id,Some(&doc))?
        } else { self.library_revision + 1 };
        self.undo_stack.push(UndoAction::RestoreMapDocument {
            map_id: doc.map_id.clone(),
            previous: prev,
        });
        self.map_documents.insert(doc.map_id.clone(), doc);
        Ok((self.library_revision, diags))
    }

    pub fn preview_map_change(
        &self,
        intent: &MapChangeIntent,
    ) -> Result<MapChangePreview, DomainError> {
        if intent.scope != intent.target_scope_intent {
            return Err(DomainError::InvalidRequest {
                message: "map change scope mismatch: cannot commit map-only override into layer defaults".to_string(),
            });
        }
        let cur = self
            .map_documents
            .get(&intent.map_id)
            .ok_or_else(|| DomainError::NotFound {
                id: intent.map_id.clone(),
            })?;
        if cur.revision != intent.expected_revision {
            return Err(DomainError::RevisionConflict {
                target_id: intent.map_id.clone(),
                expected: intent.expected_revision,
                actual: cur.revision,
            });
        }
        let mut candidate = cur.clone();
        if let Some(t) = intent.new_title.as_ref() {
            candidate.title = t.clone();
        }
        if let Some(th) = intent.new_theme_id.as_ref() {
            candidate.theme_id = th.clone();
        }
        let mut affected = Vec::new();
        for lref in &mut candidate.layer_refs {
            if let Some(preset) = intent.layer_ref_preset_patch.get(&lref.ref_id) {
                lref.preset_id = preset.clone();
                affected.push(lref.ref_id.clone());
            }
        }
        if let Some(reorder) = intent.reorder_block.as_ref() {
            candidate.apply_reorder(reorder)?;
        }
        let existing_layers: HashSet<String> = self.layers.keys().cloned().collect();
        let diagnostics = candidate.validate(&existing_layers)?;
        let digest = canonical_payload_digest(&serde_json::to_value(&candidate).unwrap());
        Ok(MapChangePreview {
            map_id: intent.map_id.clone(),
            scope: intent.scope,
            affected_layer_refs: affected,
            diagnostics,
            preview_digest: digest,
        })
    }

    pub fn apply_map_change(
        &mut self,
        intent: &MapChangeIntent,
        expected_preview_digest: &str,
    ) -> Result<(MapDocument, Vec<MapStyleDiagnostic>), DomainError> {
        let preview = self.preview_map_change(intent)?;
        if preview.preview_digest != expected_preview_digest {
            return Err(DomainError::InvalidRequest {
                message: "map preview digest mismatch; re-preview before applying".to_string(),
            });
        }
        let cur = self.map_documents.get(&intent.map_id).cloned().unwrap();
        let mut next = cur.clone();
        next.revision += 1;
        if let Some(t) = intent.new_title.as_ref() {
            next.title = t.clone();
        }
        if let Some(th) = intent.new_theme_id.as_ref() {
            next.theme_id = th.clone();
        }
        for lref in &mut next.layer_refs {
            if let Some(preset) = intent.layer_ref_preset_patch.get(&lref.ref_id) {
                lref.preset_id = preset.clone();
            }
        }
        if let Some(reorder) = intent.reorder_block.as_ref() {
            next.apply_reorder(reorder)?;
        }
        self.upsert_map_document(next.clone())?;
        Ok((next, preview.diagnostics))
    }

    pub fn preview_batch_patch(
        &self,
        req: &BatchPatchRequest,
    ) -> Result<BatchPatchPreview, DomainError> {
        let layer = self
            .layers
            .get(&req.layer_id)
            .ok_or_else(|| DomainError::NotFound {
                id: req.layer_id.clone(),
            })?;
        let field_def = layer
            .fields
            .iter()
            .find(|f| f.key == req.field_key)
            .ok_or_else(|| DomainError::NotFound {
                id: req.field_key.clone(),
            })?;

        let value_ok = match field_def.field_type.as_str() {
            "number" => req.new_value.is_null() || req.new_value.is_number(),
            "boolean" => req.new_value.is_null() || req.new_value.is_boolean(),
            "text" | "single_select" | "datetime" => {
                req.new_value.is_null() || req.new_value.is_string()
            }
            _ => true,
        };

        let mut invalid = Vec::new();
        let mut valid_count = 0usize;
        for eid in &req.entry_ids {
            match self.entries.get(eid) {
                Some(e) if e.layer_id == req.layer_id => {
                    if value_ok {
                        valid_count += 1;
                    } else {
                        invalid.push(eid.clone());
                    }
                }
                _ => invalid.push(eid.clone()),
            }
        }
        let digest = canonical_payload_digest(&serde_json::to_value(req).unwrap());
        Ok(BatchPatchPreview {
            layer_id: req.layer_id.clone(),
            field_key: req.field_key.clone(),
            affected_count: valid_count,
            invalid_entry_ids: invalid,
            preview_digest: digest,
        })
    }

    pub fn apply_batch_patch(
        &mut self,
        req: &BatchPatchRequest,
        expected_preview_digest: &str,
    ) -> Result<BatchPatchReceipt, DomainError> {
        let preview = self.preview_batch_patch(req)?;
        if preview.preview_digest != expected_preview_digest {
            return Err(DomainError::InvalidRequest {
                message: "batch preview digest mismatch".to_string(),
            });
        }
        if !preview.invalid_entry_ids.is_empty() {
            return Err(DomainError::InvalidRequest {
                message: format!(
                    "batch patch rejected atomically: {} invalid target(s) for field '{}'",
                    preview.invalid_entry_ids.len(),
                    req.field_key
                ),
            });
        }
        let mut previous_entries = Vec::new();
        let mut updated_entries = Vec::new();
        for eid in &req.entry_ids {
            if let Some(entry) = self.entries.get(eid) {
                previous_entries.push((eid.clone(), entry.clone()));
                let mut next = entry.clone();
                next.values
                    .insert(req.field_key.clone(), req.new_value.clone());
                next.revision += 1;
                updated_entries.push(next);
            }
        }
        if let Some(store) = self.store.as_mut() {
            if !updated_entries.is_empty() {
                let metrics = store.bulk_import_entries(
                    &updated_entries,
                    updated_entries.len(),
                    |_| false,
                )?;
                self.library_revision = metrics.final_library_revision;
            }
        } else {
            self.library_revision += 1;
        }
        for next in updated_entries {
            self.entries.insert(next.entry_id.clone(), next);
        }
        let updated_count = previous_entries.len();
        self.undo_stack.push(UndoAction::RestoreBatchEntries { previous_entries });
        Ok(BatchPatchReceipt {
            updated_count,
            library_revision: self.library_revision,
        })
    }

    pub fn compute_layer_rollup(
        &self,
        source_layer_id: &str,
        relation_field: &str,
        target_id: &str,
        op: RollupOp,
        value_field: Option<&str>,
    ) -> Result<RollupResult, DomainError> {
        if !self.layers.contains_key(source_layer_id) {
            return Err(DomainError::NotFound {
                id: source_layer_id.to_string(),
            });
        }
        let src: Vec<EntryRecord> = self
            .entries
            .values()
            .filter(|e| e.layer_id == source_layer_id)
            .cloned()
            .collect();
        Ok(compute_relation_rollup(
            &src,
            relation_field,
            target_id,
            op,
            value_field,
        ))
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
            db_path: None,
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
        let u = sess.undo().unwrap();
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
            db_path: None,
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

    #[test]
    fn s11_s12_map_documents_reuse_layer_without_duplicating_and_guard_scope() {
        use starmap_domain::map_doc::{BlockReorder, EditScope, MapBlock, MapLayerRef};

        let mut sess = make_arch_session();
        let doc1 = MapDocument {
            map_id: "map-1".into(),
            title: "Concrete Study".into(),
            revision: 1,
            theme_id: "editorial_light".into(),
            layer_refs: vec![MapLayerRef {
                ref_id: "ref-1".into(),
                layer_id: "custom:architecture".into(),
                preset_id: "pin.architectural.minimal".into(),
                visible: true,
                label_field_override: None,
            }],
            blocks: vec![
                MapBlock { block_id: "b1".into(), kind: "heading".into(), order: 1, text: Some("Intro".into()), source_layer_ref: None },
                MapBlock { block_id: "b2".into(), kind: "legend".into(), order: 2, text: None, source_layer_ref: Some("ref-1".into()) },
            ],
        };
        let doc2 = MapDocument {
            map_id: "map-2".into(),
            title: "Unknown Theme & Preset".into(),
            revision: 1,
            theme_id: "future_theme_v99".into(),
            layer_refs: vec![MapLayerRef {
                ref_id: "ref-2".into(),
                layer_id: "custom:architecture".into(),
                preset_id: "future.unknown.preset".into(),
                visible: true,
                label_field_override: None,
            }],
            blocks: vec![],
        };

        let (_, diags1) = sess.upsert_map_document(doc1).unwrap();
        assert!(diags1.is_empty());
        let (_, diags2) = sess.upsert_map_document(doc2).unwrap();
        assert_eq!(diags2.len(), 2); // unknown theme + unknown preset both diagnosed, raw preserved!
        assert_eq!(sess.map_documents["map-2"].theme_id, "future_theme_v99");

        // Scope mismatch rejected: cannot commit MapOnly override as LayerDefault
        let bad_scope = MapChangeIntent {
            map_id: "map-1".into(),
            expected_revision: 1,
            scope: EditScope::MapOnly,
            target_scope_intent: EditScope::LayerDefault,
            new_title: Some("Wrong Scope".into()),
            new_theme_id: None,
            layer_ref_preset_patch: BTreeMap::new(),
            reorder_block: None,
        };
        assert!(matches!(
            sess.preview_map_change(&bad_scope),
            Err(DomainError::InvalidRequest { .. })
        ));

        // Valid preview + apply block reorder + preset change + undo
        let ok_intent = MapChangeIntent {
            map_id: "map-1".into(),
            expected_revision: 1,
            scope: EditScope::MapOnly,
            target_scope_intent: EditScope::MapOnly,
            new_title: Some("Concrete & Light".into()),
            new_theme_id: None,
            layer_ref_preset_patch: BTreeMap::from([("ref-1".into(), "pin.reading.warm".into())]),
            reorder_block: Some(BlockReorder { block_id: "b2".into(), after_block_id: None }),
        };
        let preview = sess.preview_map_change(&ok_intent).unwrap();
        let (updated, _) = sess.apply_map_change(&ok_intent, &preview.preview_digest).unwrap();
        assert_eq!(updated.revision, 2);
        assert_eq!(updated.blocks[0].block_id, "b2");
        assert_eq!(updated.blocks[1].block_id, "b1");

        // Undo restores original order and title
        assert!(sess.undo().unwrap().undone);
        assert_eq!(sess.map_documents["map-1"].blocks[0].block_id, "b1");
        assert_eq!(sess.map_documents["map-1"].title, "Concrete Study");
    }

    #[test]
    fn s4_batch_patch_rejects_type_error_atomically_and_supports_batch_undo() {
        let mut sess = LibrarySession::open(OpenLibraryRequest {
            library_id: "lib-batch".into(),
            host_bridge_version: BRIDGE_CONTRACT_VERSION,
            distribution: Distribution::Community,
            db_path: None,
        })
        .unwrap();
        sess.create_layer(LayerDef {
            layer_id: "custom:architecture".into(),
            name: BTreeMap::from([("en".into(), "Architecture".into())]),
            definition_revision: 1,
            spatial_mapping: SpatialMapping {
                mode: SpatialMode::DirectOrBinding,
                primary_geometry_field: Some("f_point".into()),
                fallback_relation: None,
                allow_unplaced: true,
            },
            fields: vec![
                FieldDef { key: "f_year".into(), label: BTreeMap::new(), field_type: "number".into(), required: false },
            ],
        })
        .unwrap();

        for i in 1..=2 {
            sess.save_entry(SaveEntryRequest {
                request_id: format!("seed-{i}"),
                layer_id: "custom:architecture".into(),
                entry_id: format!("e-{i}"),
                entity_id: None,
                expected_revision: None,
                patch: BTreeMap::from([("f_year".into(), serde_json::json!(2000 + i))]),
                task_id: None,
            })
            .unwrap();
        }

        // Invalid string for number field -> rejected atomically, original values untouched
        let bad_batch = BatchPatchRequest {
            layer_id: "custom:architecture".into(),
            entry_ids: vec!["e-1".into(), "e-2".into()],
            field_key: "f_year".into(),
            new_value: serde_json::json!("not-a-year"),
        };
        let bad_preview = sess.preview_batch_patch(&bad_batch).unwrap();
        assert_eq!(bad_preview.invalid_entry_ids.len(), 2);
        assert!(sess.apply_batch_patch(&bad_batch, &bad_preview.preview_digest).is_err());
        assert_eq!(sess.entries["e-1"].values["f_year"], serde_json::json!(2001));

        // Valid batch patch + single-step atomic undo
        let ok_batch = BatchPatchRequest {
            layer_id: "custom:architecture".into(),
            entry_ids: vec!["e-1".into(), "e-2".into()],
            field_key: "f_year".into(),
            new_value: serde_json::json!(2025),
        };
        let ok_preview = sess.preview_batch_patch(&ok_batch).unwrap();
        let receipt = sess.apply_batch_patch(&ok_batch, &ok_preview.preview_digest).unwrap();
        assert_eq!(receipt.updated_count, 2);
        assert_eq!(sess.entries["e-1"].values["f_year"], serde_json::json!(2025));
        assert_eq!(sess.entries["e-2"].values["f_year"], serde_json::json!(2025));

        assert!(sess.undo().unwrap().undone);
        assert_eq!(sess.entries["e-1"].values["f_year"], serde_json::json!(2001));
        assert_eq!(sess.entries["e-2"].values["f_year"], serde_json::json!(2002));
    }

    #[test]
    fn s0_s6_cross_layer_relation_rollup_counts_independently() {
        let mut sess = make_arch_session();
        sess.create_layer(LayerDef {
            layer_id: "custom:observation".into(),
            name: BTreeMap::from([("en".into(), "Observations".into())]),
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

        for (i, target) in [(1, "ent-lib"), (2, "ent-lib"), (3, "ent-nb")] {
            sess.save_entry(SaveEntryRequest {
                request_id: format!("obs-{i}"),
                layer_id: "custom:observation".into(),
                entry_id: format!("obs-{i}"),
                entity_id: None,
                expected_revision: None,
                patch: BTreeMap::from([
                    ("rel_building".into(), serde_json::json!(target)),
                    ("f_score".into(), serde_json::json!(i * 10)),
                ]),
                task_id: None,
            })
            .unwrap();
        }

        let r_lib = sess
            .compute_layer_rollup("custom:observation", "rel_building", "ent-lib", RollupOp::Count, None)
            .unwrap();
        let r_pav = sess
            .compute_layer_rollup("custom:observation", "rel_building", "ent-pav", RollupOp::Count, None)
            .unwrap();
        let r_nb = sess
            .compute_layer_rollup("custom:observation", "rel_building", "ent-nb", RollupOp::Count, None)
            .unwrap();
        let r_avg = sess
            .compute_layer_rollup("custom:observation", "rel_building", "ent-lib", RollupOp::Avg, Some("f_score"))
            .unwrap();

        assert_eq!(r_lib.matched_records, 2);
        assert_eq!(r_pav.matched_records, 0);
        assert_eq!(r_nb.matched_records, 1);
        assert_eq!(r_avg.numeric_value, Some(15.0));
    }

    #[test]
    fn disk_backed_session_persists_mutations_undo_bulk_import_and_portable_backup() {
        use starmap_domain::OfflineSnapshotStatus;
        use std::time::{SystemTime, UNIX_EPOCH};

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let db_path = std::env::temp_dir().join(format!("starmap_app_persist_{ts}.db"));
        let backup_path = std::env::temp_dir().join(format!("starmap_app_backup_{ts}.db"));
        let db_str = db_path.to_string_lossy().to_string();
        let backup_str = backup_path.to_string_lossy().to_string();

        {
            let mut sess = LibrarySession::open(OpenLibraryRequest {
                library_id: "lib-disk-01".into(),
                host_bridge_version: BRIDGE_CONTRACT_VERSION,
                distribution: Distribution::Community,
                db_path: Some(db_str.clone()),
            })
            .unwrap();

            let audit = sess.runtime_audit().expect("disk session must expose runtime_audit");
            assert!(audit.wal_reset_fix_verified);
            assert!(audit.journal_mode.eq_ignore_ascii_case("wal"));
            assert!(audit.synchronous_level >= 2);
            assert_eq!(audit.foreign_keys, 1);

            sess.create_layer(LayerDef {
                layer_id: "custom:architecture".into(),
                name: BTreeMap::from([("en".into(), "Architecture".into())]),
                definition_revision: 1,
                spatial_mapping: SpatialMapping {
                    mode: SpatialMode::DirectOrBinding,
                    primary_geometry_field: Some("f_point".into()),
                    fallback_relation: None,
                    allow_unplaced: true,
                },
                fields: vec![],
            })
            .unwrap();

            sess.upsert_entity(EntityRecord {
                entity_id: "ent-01".into(),
                display_name: BTreeMap::from([("en".into(), "Harbor Hall".into())]),
                memberships: vec!["custom:architecture".into()],
            }).unwrap();

            // Save entry, then save a second entry and undo it -> only first should survive reopen
            sess.save_entry(SaveEntryRequest {
                request_id: "disk-req-1".into(),
                layer_id: "custom:architecture".into(),
                entry_id: "rec-keep".into(),
                entity_id: Some("ent-01".into()),
                expected_revision: None,
                patch: BTreeMap::from([("f_title".into(), serde_json::json!("Keep"))]),
                task_id: None,
            })
            .unwrap();

            sess.save_entry(SaveEntryRequest {
                request_id: "disk-req-undo".into(),
                layer_id: "custom:architecture".into(),
                entry_id: "rec-transient".into(),
                entity_id: None,
                expected_revision: None,
                patch: BTreeMap::from([("f_title".into(), serde_json::json!("Undo Me"))]),
                task_id: None,
            })
            .unwrap();
            assert!(sess.undo().unwrap().undone);
            assert!(!sess.entries.contains_key("rec-transient"));

            // Place binding + undo + re-bind
            sess.bind_place(PlaceBinding {
                binding_id: "bind-01".into(),
                target_id: "ent-01".into(),
                role: "primary".into(),
                public_place_id: Some("P17".into()),
                bound_revision: 1,
                position_mode: PositionMode::PrivateAnchor,
                private_anchor: Some(GeoPoint {
                    lat: 35.681236,
                    lon: 139.767125,
                    precision: PositionPrecision::Exact,
                }),
                revision: 1,
            })
            .unwrap();

            // Non-portable L1 snapshot
            sess.put_bound_snapshot(BoundPlaceSnapshot {
                public_place_id: "P17".into(),
                place_revision: 8,
                world_release_id: "W42".into(),
                source_policy_revision: "policy-6".into(),
                restriction_epoch: 12,
                status: OfflineSnapshotStatus::Partial,
                verified_at: "2026-12-16T00:00:00Z".into(),
                expires_at: None,
                field_mask: vec!["names".into()],
                names: BTreeMap::from([("en".into(), "Riverbend Library".into())]),
                category: Some("library".into()),
                point: None,
                address: Some("Online-only address".into()),
            }).unwrap();

            // Bulk import 20 rows in 10-row chunks
            let bulk: Vec<EntryRecord> = (0..20)
                .map(|i| EntryRecord {
                    entry_id: format!("bulk-{i:03}"),
                    layer_id: "custom:architecture".into(),
                    entity_id: None,
                    revision: 1,
                    values: BTreeMap::from([("f_title".into(), serde_json::json!(format!("Item {i}")))]),
                })
                .collect();
            let metrics = sess.bulk_import_entries(bulk, 10).unwrap();
            assert_eq!(metrics.total_entries, 20);
            assert_eq!(metrics.committed_batches, 2);

            sess.export_portable_backup(&backup_str).unwrap();
        }

        // Reopen original DB -> all persisted state hydrated intact, undone entry stays deleted
        {
            let reopened = LibrarySession::open(OpenLibraryRequest {
                library_id: "lib-disk-01".into(),
                host_bridge_version: BRIDGE_CONTRACT_VERSION,
                distribution: Distribution::Community,
                db_path: Some(db_str.clone()),
            })
            .unwrap();
            assert_eq!(reopened.layers.len(), 1);
            assert_eq!(reopened.entities.len(), 1);
            assert_eq!(reopened.bindings.len(), 1);
            assert_eq!(reopened.entries.len(), 21);
            assert!(!reopened.entries.contains_key("rec-transient"));
            assert_eq!(
                reopened.resolve_entry_position("rec-keep").unwrap().status,
                ResolvedPositionStatus::Placed
            );
            let proj = reopened.read_bound_place("P17", &["en".into()]).unwrap();
            assert_eq!(proj.resolved_name.as_deref(), Some("Riverbend Library"));
            assert!(proj.address.is_none());
        }

        // Open portable backup -> 21 entries intact, non-portable L1 snapshot stripped
        {
            let backup = LibrarySession::open(OpenLibraryRequest {
                library_id: "lib-disk-01".into(),
                host_bridge_version: BRIDGE_CONTRACT_VERSION,
                distribution: Distribution::Community,
                db_path: Some(backup_str.clone()),
            })
            .unwrap();
            assert_eq!(backup.entries.len(), 21);
            assert!(backup.snapshots.is_empty());
            assert!(matches!(
                backup.read_bound_place("P17", &["en".into()]),
                Err(DomainError::NotFound { .. })
            ));
        }

        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
        let _ = std::fs::remove_file(db_path.with_extension("db-shm"));
        let _ = std::fs::remove_file(&backup_path);
        let _ = std::fs::remove_file(backup_path.with_extension("db-wal"));
        let _ = std::fs::remove_file(backup_path.with_extension("db-shm"));
    }

    #[test]
    fn disk_backed_session_imports_legacy_v4_readonly_and_survives_reopen() {
        use std::time::{SystemTime, UNIX_EPOCH};

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let db_path = std::env::temp_dir().join(format!("starmap_app_v4imp_{ts}.db"));
        let db_str = db_path.to_string_lossy().to_string();
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../contracts/v15/fixtures/legacy-travel-v4.json");
        let fixture_str = fixture.to_string_lossy().to_string();

        {
            let mut sess = LibrarySession::open(OpenLibraryRequest {
                library_id: "lib-v4-imp".into(),
                host_bridge_version: BRIDGE_CONTRACT_VERSION,
                distribution: Distribution::Community,
                db_path: Some(db_str.clone()),
            })
            .unwrap();
            let report = sess.import_legacy_v4(&fixture_str).unwrap();
            assert!(report.source_unmodified);
            assert_eq!(report.imported_cities, 2);
            assert_eq!(report.auto_matched_public_places, 0);
            assert_eq!(sess.query_view("legacy:travel_city").unwrap().total_count, 2);
        }

        {
            let reopened = LibrarySession::open(OpenLibraryRequest {
                library_id: "lib-v4-imp".into(),
                host_bridge_version: BRIDGE_CONTRACT_VERSION,
                distribution: Distribution::Community,
                db_path: Some(db_str.clone()),
            })
            .unwrap();
            assert_eq!(reopened.query_view("legacy:travel_city").unwrap().total_count, 2);
        }

        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
        let _ = std::fs::remove_file(db_path.with_extension("db-shm"));
    }

    #[test]
    fn list_layers_persists_all_created_layers_across_reopen() {
        use std::time::{SystemTime, UNIX_EPOCH};

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let db_path = std::env::temp_dir().join(format!("starmap_app_layers_{ts}.db"));
        let db_str = db_path.to_string_lossy().to_string();

        let make_layer = |id: &str, name: &str| LayerDef {
            layer_id: id.into(),
            name: BTreeMap::from([("en".into(), name.into())]),
            definition_revision: 1,
            spatial_mapping: SpatialMapping {
                mode: SpatialMode::DirectOrBinding,
                primary_geometry_field: Some("f_point".into()),
                fallback_relation: None,
                allow_unplaced: true,
            },
            fields: vec![],
        };

        {
            let mut sess = LibrarySession::open(OpenLibraryRequest {
                library_id: "lib-layers-persist".into(),
                host_bridge_version: BRIDGE_CONTRACT_VERSION,
                distribution: Distribution::Community,
                db_path: Some(db_str.clone()),
            })
            .unwrap();

            assert!(sess.list_layers().is_empty());
            sess.create_layer(make_layer("custom:wetland_birds", "Wetland Birds"))
                .unwrap();
            sess.create_layer(make_layer("custom:architecture", "Architecture"))
                .unwrap();
            sess.create_layer(make_layer("custom:coffee_walk", "Coffee Walk"))
                .unwrap();

            let ids: Vec<String> = sess.list_layers().into_iter().map(|l| l.layer_id).collect();
            assert_eq!(
                ids,
                vec![
                    "custom:architecture",
                    "custom:coffee_walk",
                    "custom:wetland_birds",
                ]
            );
        }

        {
            let reopened = LibrarySession::open(OpenLibraryRequest {
                library_id: "lib-layers-persist".into(),
                host_bridge_version: BRIDGE_CONTRACT_VERSION,
                distribution: Distribution::Community,
                db_path: Some(db_str.clone()),
            })
            .unwrap();

            let layers = reopened.list_layers();
            let ids: Vec<String> = layers.iter().map(|l| l.layer_id.clone()).collect();
            assert_eq!(
                ids,
                vec![
                    "custom:architecture",
                    "custom:coffee_walk",
                    "custom:wetland_birds",
                ]
            );
            assert_eq!(layers[1].name.get("en").map(String::as_str), Some("Coffee Walk"));
        }

        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
        let _ = std::fs::remove_file(db_path.with_extension("db-shm"));
    }

    #[test]
    fn delete_entry_persists_across_reopen_and_undo_restores_cleanly() {
        use std::time::{SystemTime, UNIX_EPOCH};

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let db_path = std::env::temp_dir().join(format!("starmap_app_delete_{ts}.db"));
        let db_str = db_path.to_string_lossy().to_string();

        // 1. Create entry, delete it, then undo -> verify restored both in memory & after reopen.
        {
            let mut sess = LibrarySession::open(OpenLibraryRequest {
                library_id: "lib-delete-persist".into(),
                host_bridge_version: BRIDGE_CONTRACT_VERSION,
                distribution: Distribution::Community,
                db_path: Some(db_str.clone()),
            })
            .unwrap();

            sess.create_layer(LayerDef {
                layer_id: "custom:architecture".into(),
                name: BTreeMap::from([("en".into(), "Architecture".into())]),
                definition_revision: 1,
                spatial_mapping: SpatialMapping {
                    mode: SpatialMode::DirectOrBinding,
                    primary_geometry_field: Some("f_point".into()),
                    fallback_relation: None,
                    allow_unplaced: true,
                },
                fields: vec![],
            })
            .unwrap();

            for (id, title) in [("rec-keep", "Keep Me"), ("rec-del", "Delete Me")] {
                sess.save_entry(SaveEntryRequest {
                    request_id: format!("req-{id}"),
                    layer_id: "custom:architecture".into(),
                    entry_id: id.into(),
                    entity_id: None,
                    expected_revision: None,
                    patch: BTreeMap::from([("f_title".into(), serde_json::json!(title))]),
                    task_id: None,
                })
                .unwrap();
            }

            // Missing entry returns NotFound
            assert!(matches!(
                sess.delete_entry("rec-missing"),
                Err(DomainError::NotFound { .. })
            ));

            // Delete rec-del then undo -> must restore rec-del with its original values
            let del_receipt = sess.delete_entry("rec-del").unwrap();
            assert!(del_receipt.deleted);
            assert_eq!(del_receipt.entry_id, "rec-del");
            assert_eq!(sess.query_view("custom:architecture").unwrap().total_count, 1);

            let undo_receipt = sess.undo().unwrap();
            assert!(undo_receipt.undone);
            assert_eq!(sess.query_view("custom:architecture").unwrap().total_count, 2);
            assert_eq!(
                sess.entries["rec-del"].values.get("f_title"),
                Some(&serde_json::json!("Delete Me"))
            );
        }

        // 2. Reopen: verify undo restoration persisted, then delete rec-del permanently (without undo)
        {
            let mut reopened = LibrarySession::open(OpenLibraryRequest {
                library_id: "lib-delete-persist".into(),
                host_bridge_version: BRIDGE_CONTRACT_VERSION,
                distribution: Distribution::Community,
                db_path: Some(db_str.clone()),
            })
            .unwrap();
            assert_eq!(reopened.query_view("custom:architecture").unwrap().total_count, 2);
            assert!(reopened.entries.contains_key("rec-del"));

            let del2 = reopened.delete_entry("rec-del").unwrap();
            assert!(del2.deleted);
            assert_eq!(reopened.query_view("custom:architecture").unwrap().total_count, 1);
        }

        // 3. Reopen again: verify deletion persisted across restart
        {
            let reopened2 = LibrarySession::open(OpenLibraryRequest {
                library_id: "lib-delete-persist".into(),
                host_bridge_version: BRIDGE_CONTRACT_VERSION,
                distribution: Distribution::Community,
                db_path: Some(db_str.clone()),
            })
            .unwrap();
            let view = reopened2.query_view("custom:architecture").unwrap();
            assert_eq!(view.total_count, 1);
            assert_eq!(view.entries[0].entry_id, "rec-keep");
            assert!(!reopened2.entries.contains_key("rec-del"));
        }

        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
        let _ = std::fs::remove_file(db_path.with_extension("db-shm"));
    }
}
