use serde::{Deserialize, Serialize};
use starmap_application::{BatchPatchRequest, LibrarySession, OpenLibraryRequest, SaveEntryRequest};
use starmap_domain::map_doc::{MapChangeIntent, MapDocument};
use starmap_domain::rollup::RollupOp;
use starmap_domain::{
    validate_relation_acyclic, BoundPlaceSnapshot, DomainError, EntityRecord, EntryRecord,
    LayerDef, PlaceBinding, BRIDGE_CONTRACT_VERSION,
};
use starmap_render::{pick_scene_feature, resolve_map_scene, ResolveSceneRequest};
use std::collections::BTreeMap;
use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex, OnceLock,
};

static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);
static SESSIONS: OnceLock<Mutex<BTreeMap<u64, LibrarySession>>> = OnceLock::new();

fn sessions() -> &'static Mutex<BTreeMap<u64, LibrarySession>> {
    SESSIONS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

#[derive(Debug, Serialize)]
struct BridgeEnvelope<T: Serialize> {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<DomainError>,
}

fn to_c_json<T: Serialize>(res: Result<T, DomainError>) -> *mut c_char {
    let env = match res {
        Ok(data) => BridgeEnvelope {
            ok: true,
            data: Some(data),
            error: None,
        },
        Err(err) => BridgeEnvelope {
            ok: false,
            data: None,
            error: Some(err),
        },
    };
    let s = serde_json::to_string(&env).unwrap_or_else(|_| {
        "{\"ok\":false,\"error\":{\"code\":\"INVALID_REQUEST\",\"detail\":{\"message\":\"serialization failed\"}}}".to_string()
    });
    CString::new(s)
        .or_else(|_| {
            CString::new(
                "{\"ok\":false,\"error\":{\"code\":\"INVALID_REQUEST\",\"detail\":{\"message\":\"interior nul byte in response\"}}}",
            )
        })
        .expect("static fallback json has no interior nul bytes")
        .into_raw()
}

fn serialize_bridge_data<T: Serialize>(val: T) -> Result<serde_json::Value, DomainError> {
    serde_json::to_value(val).map_err(|e| DomainError::InvalidRequest {
        message: format!("response serialization failed: {e}"),
    })
}

fn catch_ffi_panic<F: FnOnce() -> *mut c_char>(f: F) -> *mut c_char {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(ptr) => ptr,
        Err(_) => to_c_json::<serde_json::Value>(Err(DomainError::InvalidRequest {
            message: "internal bridge panic".to_string(),
        })),
    }
}

unsafe fn read_c_str(ptr: *const c_char) -> Result<String, DomainError> {
    if ptr.is_null() {
        return Err(DomainError::InvalidRequest {
            message: "null input pointer".to_string(),
        });
    }
    CStr::from_ptr(ptr)
        .to_str()
        .map(|s| s.to_string())
        .map_err(|e| DomainError::InvalidRequest {
            message: format!("invalid utf-8 input: {e}"),
        })
}

fn default_chunk_size() -> usize {
    100
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum BridgeCommand {
    WorkspacePage { scope: String, page: starmap_application::WorkspaceCursor },
    Workspace { scope: String, change: Option<serde_json::Value> },
    CreateLayer { layer: LayerDef },
    DescribeLayer {
        #[serde(alias = "layerId")]
        layer_id: String,
    },
    ListLayers,
    UpsertEntity { entity: EntityRecord },
    SaveEntry { req: SaveEntryRequest },
    DeleteEntry {
        #[serde(alias = "entryId")]
        entry_id: String,
    },
    BindPlace { binding: PlaceBinding },
    PutBoundSnapshot {
        snapshot: BoundPlaceSnapshot,
        #[serde(default)]
        portable: bool,
    },
    BumpRestrictionEpoch { epoch: u64 },
    ReadBoundPlace {
        public_place_id: String,
        locale_chain: Vec<String>,
    },
    ResolveEntryPosition { entry_id: String },
    QueryView { layer_id: String },
    Undo,
    CancelTask { task_id: String },
    ValidateRelationAcyclic { edges: Vec<(String, String)> },
    UpsertMapDocument { doc: MapDocument },
    PreviewMapChange { intent: MapChangeIntent },
    ApplyMapChange { intent: MapChangeIntent, expected_preview_digest: String },
    PreviewBatchPatch { req: BatchPatchRequest },
    ApplyBatchPatch { req: BatchPatchRequest, expected_preview_digest: String },
    ComputeLayerRollup {
        source_layer_id: String,
        relation_field: String,
        target_id: String,
        rollup_op: RollupOp,
        value_field: Option<String>,
    },
    RuntimeAudit,
    ExportPortableBackup {
        #[serde(alias = "targetPath")]
        target_path: String,
    },
    BulkImportEntries {
        entries: Vec<EntryRecord>,
        #[serde(default = "default_chunk_size", alias = "chunkSize")]
        chunk_size: usize,
    },
    ImportLegacyV4 {
        #[serde(alias = "v4JsonPath")]
        v4_json_path: String,
    },
    ResolveMapScene {
        req: ResolveSceneRequest,
    },
    PickSceneFeature {
        req: ResolveSceneRequest,
        #[serde(alias = "queryLat")]
        query_lat: f64,
        #[serde(alias = "queryLon")]
        query_lon: f64,
        #[serde(alias = "hitRadiusDeg")]
        hit_radius_deg: f64,
    },
}

#[no_mangle]
pub extern "C" fn starmap_bridge_version() -> u32 {
    BRIDGE_CONTRACT_VERSION
}

/// Frees a C string previously returned by this bridge library.
///
/// # Safety
/// `ptr` must be either null or a pointer returned by a `starmap_*` bridge call
/// that has not already been freed.
#[no_mangle]
pub unsafe extern "C" fn starmap_string_free(ptr: *mut c_char) {
    if !ptr.is_null() {
        let _ = CString::from_raw(ptr);
    }
}

/// Opens a StarMap library session from a UTF-8 JSON [`OpenLibraryRequest`].
///
/// # Safety
/// `req_json` must be either null or a valid, NUL-terminated UTF-8 C string.
/// The returned pointer must be freed once via [`starmap_string_free`].
#[no_mangle]
pub unsafe extern "C" fn starmap_open_library(req_json: *const c_char) -> *mut c_char {
    catch_ffi_panic(|| {
        let raw = match read_c_str(req_json) {
            Ok(s) => s,
            Err(e) => return to_c_json::<serde_json::Value>(Err(e)),
        };
        let req: OpenLibraryRequest = match serde_json::from_str(&raw) {
            Ok(v) => v,
            Err(e) => {
                return to_c_json::<serde_json::Value>(Err(DomainError::InvalidRequest {
                    message: format!("invalid open_library json: {e}"),
                }));
            }
        };
        let session = match LibrarySession::open_for_bridge(req) {
            Ok(s) => s,
            Err(e) => return to_c_json::<serde_json::Value>(Err(e)),
        };
        let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
        let resp = session.open_response(handle);
        match sessions().lock() {
            Ok(mut map) => {
                map.insert(handle, session);
                to_c_json(Ok(resp))
            }
            Err(_) => to_c_json::<serde_json::Value>(Err(DomainError::InvalidRequest {
                message: "session lock poisoned".to_string(),
            })),
        }
    })
}

/// Invokes a JSON-encoded [`BridgeCommand`] against an open library handle.
///
/// # Safety
/// `cmd_json` must be either null or a valid, NUL-terminated UTF-8 C string.
/// The returned pointer must be freed once via [`starmap_string_free`].
#[no_mangle]
pub unsafe extern "C" fn starmap_invoke(handle: u64, cmd_json: *const c_char) -> *mut c_char {
    catch_ffi_panic(|| {
        let raw = match read_c_str(cmd_json) {
            Ok(s) => s,
            Err(e) => return to_c_json::<serde_json::Value>(Err(e)),
        };
        let cmd: BridgeCommand = match serde_json::from_str(&raw) {
            Ok(v) => v,
            Err(e) => {
                return to_c_json::<serde_json::Value>(Err(DomainError::InvalidRequest {
                    message: format!("invalid command json: {e}"),
                }));
            }
        };

        let mut guard = match sessions().lock() {
            Ok(g) => g,
            Err(_) => {
                return to_c_json::<serde_json::Value>(Err(DomainError::InvalidRequest {
                    message: "session lock poisoned".to_string(),
                }));
            }
        };
        let session = match guard.get_mut(&handle) {
            Some(s) => s,
            None => return to_c_json::<serde_json::Value>(Err(DomainError::LibraryClosed)),
        };

        // Everything except these storage/metadata operations sees a fully
        // populated domain session, including future commands by default.
        if !matches!(&cmd, BridgeCommand::WorkspacePage { .. } | BridgeCommand::Workspace { .. }
            | BridgeCommand::ListLayers | BridgeCommand::RuntimeAudit | BridgeCommand::DescribeLayer { .. }
            | BridgeCommand::UpsertMapDocument { .. }) {
            if let Err(err) = session.materialize_entries() {
                return to_c_json::<serde_json::Value>(Err(err));
            }
        }

        let result: Result<serde_json::Value, DomainError> = match cmd {
            BridgeCommand::WorkspacePage { scope, page } => return to_c_json(session.workspace_page(&scope, page)),
            BridgeCommand::Workspace { scope, change } => session.workspace(&scope,change),
            BridgeCommand::CreateLayer { layer } => session
                .create_layer(layer)
                .map(|rev| serde_json::json!({ "libraryRevision": rev })),
            BridgeCommand::DescribeLayer { layer_id } => session
                .describe_layer(&layer_id)
                .and_then(serialize_bridge_data),
            BridgeCommand::ListLayers => serialize_bridge_data(serde_json::json!({
                "libraryRevision": session.library_revision,
                "layers": session.list_layers(),
            })),
            BridgeCommand::UpsertEntity { entity } => {
                session.upsert_entity(entity).map(|rev| serde_json::json!({ "libraryRevision": rev }))
            }
            BridgeCommand::SaveEntry { req } => session
                .save_entry(req)
                .and_then(serialize_bridge_data),
            BridgeCommand::DeleteEntry { entry_id } => session
                .delete_entry(&entry_id)
                .and_then(serialize_bridge_data),
            BridgeCommand::BindPlace { binding } => session
                .bind_place(binding)
                .map(|rev| serde_json::json!({ "libraryRevision": rev })),
            BridgeCommand::PutBoundSnapshot { snapshot, portable } => {
                session.put_bound_snapshot_with_portability(snapshot, portable).map(|_|serde_json::json!({ "saved": true }))
            }
            BridgeCommand::BumpRestrictionEpoch { epoch } => {
                session.bump_restriction_epoch(epoch).map(|_|serde_json::json!({ "restrictionEpoch": session.restriction_epoch }))
            }
            BridgeCommand::ReadBoundPlace {
                public_place_id,
                locale_chain,
            } => session
                .read_bound_place(&public_place_id, &locale_chain)
                .and_then(serialize_bridge_data),
            BridgeCommand::ResolveEntryPosition { entry_id } => session
                .resolve_entry_position(&entry_id)
                .and_then(serialize_bridge_data),
            BridgeCommand::QueryView { layer_id } => session
                .query_view(&layer_id)
                .and_then(serialize_bridge_data),
            BridgeCommand::Undo => session.undo().and_then(serialize_bridge_data),
            BridgeCommand::CancelTask { task_id } => {
                session.cancel_task(task_id);
                Ok(serde_json::json!({ "cancelled": true }))
            }
            BridgeCommand::ValidateRelationAcyclic { edges } => {
                validate_relation_acyclic(&edges).map(|()| serde_json::json!({ "acyclic": true }))
            }
            BridgeCommand::UpsertMapDocument { doc } => session
                .upsert_map_document(doc)
                .map(|(rev, diagnostics)| {
                    serde_json::json!({ "libraryRevision": rev, "diagnostics": diagnostics })
                }),
            BridgeCommand::PreviewMapChange { intent } => session
                .preview_map_change(&intent)
                .and_then(serialize_bridge_data),
            BridgeCommand::ApplyMapChange {
                intent,
                expected_preview_digest,
            } => session
                .apply_map_change(&intent, &expected_preview_digest)
                .map(|(doc, diagnostics)| {
                    serde_json::json!({ "mapDocument": doc, "diagnostics": diagnostics })
                }),
            BridgeCommand::PreviewBatchPatch { req } => session
                .preview_batch_patch(&req)
                .and_then(serialize_bridge_data),
            BridgeCommand::ApplyBatchPatch {
                req,
                expected_preview_digest,
            } => session
                .apply_batch_patch(&req, &expected_preview_digest)
                .and_then(serialize_bridge_data),
            BridgeCommand::ComputeLayerRollup {
                source_layer_id,
                relation_field,
                target_id,
                rollup_op,
                value_field,
            } => session
                .compute_layer_rollup(
                    &source_layer_id,
                    &relation_field,
                    &target_id,
                    rollup_op,
                    value_field.as_deref(),
                )
                .and_then(serialize_bridge_data),
            BridgeCommand::RuntimeAudit => match session.runtime_audit() {
                Some(audit) => serialize_bridge_data(audit),
                None => Ok(serde_json::Value::Null),
            },
            BridgeCommand::ExportPortableBackup { target_path } => session
                .export_portable_backup(&target_path)
                .map(|()| serde_json::json!({ "exported": true, "targetPath": target_path })),
            BridgeCommand::BulkImportEntries {
                entries,
                chunk_size,
            } => session
                .bulk_import_entries(entries, chunk_size)
                .and_then(serialize_bridge_data),
            BridgeCommand::ImportLegacyV4 { v4_json_path } => session
                .import_legacy_v4(&v4_json_path)
                .and_then(serialize_bridge_data),
            BridgeCommand::ResolveMapScene { req } => {
                resolve_map_scene(session, &req).and_then(serialize_bridge_data)
            }
            BridgeCommand::PickSceneFeature {
                req,
                query_lat,
                query_lon,
                hit_radius_deg,
            } => resolve_map_scene(session, &req).and_then(|scene| {
                let pick = pick_scene_feature(&scene, query_lat, query_lon, hit_radius_deg);
                serialize_bridge_data(pick)
            }),
        };
        to_c_json(result)
    })
}

#[no_mangle]
pub extern "C" fn starmap_close_library(handle: u64) -> *mut c_char {
    catch_ffi_panic(|| {
        let removed = sessions()
            .lock()
            .ok()
            .and_then(|mut m| m.remove(&handle))
            .is_some();
        if removed {
            to_c_json(Ok(serde_json::json!({ "closed": true, "handle": handle })))
        } else {
            to_c_json::<serde_json::Value>(Err(DomainError::LibraryClosed))
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call_and_free(ptr: *mut c_char) -> serde_json::Value {
        unsafe {
            let s = CStr::from_ptr(ptr).to_str().unwrap().to_string();
            starmap_string_free(ptr);
            serde_json::from_str(&s).unwrap()
        }
    }

    #[test]
    fn c_abi_full_lifecycle_and_closed_handle_safety() {
        assert_eq!(starmap_bridge_version(), 1);

        let bad_open = CString::new(
            r#"{"libraryId":"lib-1","hostBridgeVersion":99,"distribution":"community"}"#,
        )
        .unwrap();
        let bad_resp = call_and_free(unsafe { starmap_open_library(bad_open.as_ptr()) });
        assert_eq!(bad_resp["ok"], false);
        assert_eq!(bad_resp["error"]["code"], "VERSION_MISMATCH");

        let ok_open = CString::new(
            r#"{"libraryId":"lib-abi","hostBridgeVersion":1,"distribution":"community"}"#,
        )
        .unwrap();
        let open_resp = call_and_free(unsafe { starmap_open_library(ok_open.as_ptr()) });
        assert_eq!(open_resp["ok"], true);
        let handle = open_resp["data"]["handle"].as_u64().unwrap();

        let close_resp = call_and_free(starmap_close_library(handle));
        assert_eq!(close_resp["ok"], true);

        let after_close = CString::new(r#"{"op":"undo"}"#).unwrap();
        let closed_resp = call_and_free(unsafe { starmap_invoke(handle, after_close.as_ptr()) });
        assert_eq!(closed_resp["ok"], false);
        assert_eq!(closed_resp["error"]["code"], "LIBRARY_CLOSED");
    }

    #[test]
    fn c_abi_disk_backed_v5_persistence_and_portable_backup() {
        use std::time::{SystemTime, UNIX_EPOCH};

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let db_path = std::env::temp_dir().join(format!("starmap_bridge_v5_{ts}.db"));
        let backup_path = std::env::temp_dir().join(format!("starmap_bridge_bak_{ts}.db"));
        let db_str = db_path.to_string_lossy().to_string();
        let backup_str = backup_path.to_string_lossy().to_string();

        let invoke_val = |h: u64, v: serde_json::Value| -> serde_json::Value {
            let c = CString::new(serde_json::to_string(&v).unwrap()).unwrap();
            call_and_free(unsafe { starmap_invoke(h, c.as_ptr()) })
        };

        let open_req = CString::new(
            serde_json::json!({
                "libraryId": "lib-bridge-disk",
                "hostBridgeVersion": 1,
                "distribution": "community",
                "dbPath": db_str
            })
            .to_string(),
        )
        .unwrap();
        let opened = call_and_free(unsafe { starmap_open_library(open_req.as_ptr()) });
        assert_eq!(opened["ok"], true, "{opened}");
        let h = opened["data"]["handle"].as_u64().unwrap();

        let audit = invoke_val(h, serde_json::json!({"op": "runtime_audit"}));
        assert_eq!(audit["ok"], true);
        assert_eq!(audit["data"]["walResetFixVerified"], true);
        assert_eq!(audit["data"]["journalMode"], "wal");
        assert!(audit["data"]["synchronousLevel"].as_i64().unwrap() >= 2);
        assert_eq!(audit["data"]["foreignKeys"], 1);

        let create_layer = invoke_val(
            h,
            serde_json::json!({
                "op": "create_layer",
                "layer": {
                    "layerId": "custom:architecture",
                    "name": {"en": "Architecture"},
                    "definitionRevision": 1,
                    "spatialMapping": {
                        "mode": "direct_or_binding",
                        "primaryGeometryField": "f_point",
                        "fallbackRelation": null,
                        "allowUnplaced": true
                    },
                    "fields": []
                }
            }),
        );
        assert_eq!(create_layer["ok"], true, "{create_layer}");

        let bulk_entries: Vec<serde_json::Value> = (0..10)
            .map(|i| {
                serde_json::json!({
                    "entryId": format!("bulk-{i:03}"),
                    "layerId": "custom:architecture",
                    "entityId": null,
                    "revision": 1,
                    "values": {"f_title": format!("Row {i}")}
                })
            })
            .collect();
        let bulk = invoke_val(
            h,
            serde_json::json!({
                "op": "bulk_import_entries",
                "entries": bulk_entries,
                "chunk_size": 5
            }),
        );
        assert_eq!(bulk["ok"], true, "{bulk}");
        assert_eq!(bulk["data"]["totalEntries"], 10);
        assert_eq!(bulk["data"]["committedBatches"], 2);

        let export = invoke_val(
            h,
            serde_json::json!({
                "op": "export_portable_backup",
                "target_path": backup_str
            }),
        );
        assert_eq!(export["ok"], true, "{export}");

        assert_eq!(call_and_free(starmap_close_library(h))["ok"], true);

        // Reopen and verify entries survived close
        let reopened = call_and_free(unsafe { starmap_open_library(open_req.as_ptr()) });
        assert_eq!(reopened["ok"], true);
        let h2 = reopened["data"]["handle"].as_u64().unwrap();
        // Reading the page should not materialize a second 100k-entry graph.
        // A later domain query must still see all intervening disk edits.
        let page = invoke_val(h2, serde_json::json!({
            "op": "workspace_page", "scope": "local", "page": {}
        }));
        assert_eq!(page["ok"], true, "{page}");
        assert_eq!(page["data"]["records"][0][4]["f_title"], "Row 0");
        let deleted = invoke_val(h2, serde_json::json!({
            "op": "workspace", "scope": "local",
            "change": {
                "expected": page["data"]["version"], "state": {}, "layers": [],
                "entries": [{"entryId": "bulk-000", "deleted": true}]
            }
        }));
        assert_eq!(deleted["ok"], true, "{deleted}");

        let view = invoke_val(
            h2,
            serde_json::json!({"op": "query_view", "layer_id": "custom:architecture"}),
        );
        assert_eq!(view["ok"], true);
        assert_eq!(view["data"]["totalCount"], 9);
        assert_eq!(call_and_free(starmap_close_library(h2))["ok"], true);

        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
        let _ = std::fs::remove_file(db_path.with_extension("db-shm"));
        let _ = std::fs::remove_file(&backup_path);
        let _ = std::fs::remove_file(backup_path.with_extension("db-wal"));
        let _ = std::fs::remove_file(backup_path.with_extension("db-shm"));
    }

    #[test]
    fn c_abi_list_layers_and_delete_entry_with_undo_persist_across_reopen() {
        use std::time::{SystemTime, UNIX_EPOCH};

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let db_path = std::env::temp_dir().join(format!("starmap_bridge_p04_{ts}.db"));
        let db_str = db_path.to_string_lossy().to_string();

        let invoke_val = |h: u64, v: serde_json::Value| -> serde_json::Value {
            let c = CString::new(serde_json::to_string(&v).unwrap()).unwrap();
            call_and_free(unsafe { starmap_invoke(h, c.as_ptr()) })
        };

        let open_req = CString::new(
            serde_json::json!({
                "libraryId": "lib-bridge-p04",
                "hostBridgeVersion": 1,
                "distribution": "community",
                "dbPath": db_str
            })
            .to_string(),
        )
        .unwrap();

        let opened = call_and_free(unsafe { starmap_open_library(open_req.as_ptr()) });
        assert_eq!(opened["ok"], true, "{opened}");
        let h = opened["data"]["handle"].as_u64().unwrap();

        for (id, name) in [
            ("custom:coffee", "Coffee"),
            ("custom:architecture", "Architecture"),
        ] {
            let created = invoke_val(
                h,
                serde_json::json!({
                    "op": "create_layer",
                    "layer": {
                        "layerId": id,
                        "name": {"en": name},
                        "definitionRevision": 1,
                        "spatialMapping": {
                            "mode": "direct_or_binding",
                            "primaryGeometryField": "f_point",
                            "fallbackRelation": null,
                            "allowUnplaced": true
                        },
                        "fields": []
                    }
                }),
            );
            assert_eq!(created["ok"], true, "{created}");
        }

        let listed = invoke_val(h, serde_json::json!({"op": "list_layers"}));
        assert_eq!(listed["ok"], true, "{listed}");
        let layer_ids: Vec<&str> = listed["data"]["layers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| l["layerId"].as_str().unwrap())
            .collect();
        assert_eq!(layer_ids, vec!["custom:architecture", "custom:coffee"]);

        let saved = invoke_val(
            h,
            serde_json::json!({
                "op": "save_entry",
                "req": {
                    "requestId": "req-del-1",
                    "layerId": "custom:architecture",
                    "entryId": "rec-del-1",
                    "entityId": null,
                    "expectedRevision": null,
                    "patch": {"f_title": "Temporary"},
                    "taskId": null
                }
            }),
        );
        assert_eq!(saved["ok"], true, "{saved}");

        // Delete -> Undo -> Delete again so final state is deleted
        let del1 = invoke_val(h, serde_json::json!({"op": "delete_entry", "entry_id": "rec-del-1"}));
        assert_eq!(del1["ok"], true, "{del1}");
        assert_eq!(del1["data"]["deleted"], true);

        let undo = invoke_val(h, serde_json::json!({"op": "undo"}));
        assert_eq!(undo["ok"], true, "{undo}");
        assert_eq!(undo["data"]["undone"], true);
        let view_after_undo = invoke_val(h, serde_json::json!({"op": "query_view", "layer_id": "custom:architecture"}));
        assert_eq!(view_after_undo["data"]["totalCount"], 1);

        let del2 = invoke_val(h, serde_json::json!({"op": "delete_entry", "entry_id": "rec-del-1"}));
        assert_eq!(del2["ok"], true, "{del2}");
        assert_eq!(call_and_free(starmap_close_library(h))["ok"], true);

        // Reopen and verify both layers exist and rec-del-1 stayed deleted
        let reopened = call_and_free(unsafe { starmap_open_library(open_req.as_ptr()) });
        let h2 = reopened["data"]["handle"].as_u64().unwrap();
        let listed2 = invoke_val(h2, serde_json::json!({"op": "list_layers"}));
        assert_eq!(listed2["data"]["layers"].as_array().unwrap().len(), 2);
        let view2 = invoke_val(h2, serde_json::json!({"op": "query_view", "layer_id": "custom:architecture"}));
        assert_eq!(view2["data"]["totalCount"], 0);
        assert_eq!(call_and_free(starmap_close_library(h2))["ok"], true);

        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
        let _ = std::fs::remove_file(db_path.with_extension("db-shm"));
    }
}
