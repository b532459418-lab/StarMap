use serde::{Deserialize, Serialize};
use starmap_application::{BatchPatchRequest, LibrarySession, OpenLibraryRequest, SaveEntryRequest};
use starmap_domain::map_doc::{MapChangeIntent, MapDocument};
use starmap_domain::rollup::RollupOp;
use starmap_domain::{
    validate_relation_acyclic, BoundPlaceSnapshot, DomainError, EntityRecord, LayerDef,
    PlaceBinding, BRIDGE_CONTRACT_VERSION,
};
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
        .unwrap_or_else(|_| CString::new("{\"ok\":false}").unwrap())
        .into_raw()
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

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum BridgeCommand {
    CreateLayer { layer: LayerDef },
    DescribeLayer { layer_id: String },
    UpsertEntity { entity: EntityRecord },
    SaveEntry { req: SaveEntryRequest },
    BindPlace { binding: PlaceBinding },
    PutBoundSnapshot { snapshot: BoundPlaceSnapshot },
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
}

#[no_mangle]
pub extern "C" fn starmap_bridge_version() -> u32 {
    BRIDGE_CONTRACT_VERSION
}

#[no_mangle]
pub unsafe extern "C" fn starmap_string_free(ptr: *mut c_char) {
    if !ptr.is_null() {
        let _ = CString::from_raw(ptr);
    }
}

#[no_mangle]
pub unsafe extern "C" fn starmap_open_library(req_json: *const c_char) -> *mut c_char {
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
    let session = match LibrarySession::open(req) {
        Ok(s) => s,
        Err(e) => return to_c_json::<serde_json::Value>(Err(e)),
    };
    let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
    let resp = session.open_response(handle);
    if let Ok(mut map) = sessions().lock() {
        map.insert(handle, session);
    }
    to_c_json(Ok(resp))
}

#[no_mangle]
pub unsafe extern "C" fn starmap_invoke(handle: u64, cmd_json: *const c_char) -> *mut c_char {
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

    let result: Result<serde_json::Value, DomainError> = match cmd {
        BridgeCommand::CreateLayer { layer } => session
            .create_layer(layer)
            .map(|rev| serde_json::json!({ "libraryRevision": rev })),
        BridgeCommand::DescribeLayer { layer_id } => session
            .describe_layer(&layer_id)
            .map(|d| serde_json::to_value(d).unwrap()),
        BridgeCommand::UpsertEntity { entity } => {
            let rev = session.upsert_entity(entity);
            Ok(serde_json::json!({ "libraryRevision": rev }))
        }
        BridgeCommand::SaveEntry { req } => session
            .save_entry(req)
            .map(|r| serde_json::to_value(r).unwrap()),
        BridgeCommand::BindPlace { binding } => session
            .bind_place(binding)
            .map(|rev| serde_json::json!({ "libraryRevision": rev })),
        BridgeCommand::PutBoundSnapshot { snapshot } => {
            session.put_bound_snapshot(snapshot);
            Ok(serde_json::json!({ "saved": true }))
        }
        BridgeCommand::BumpRestrictionEpoch { epoch } => {
            session.bump_restriction_epoch(epoch);
            Ok(serde_json::json!({ "restrictionEpoch": session.restriction_epoch }))
        }
        BridgeCommand::ReadBoundPlace {
            public_place_id,
            locale_chain,
        } => session
            .read_bound_place(&public_place_id, &locale_chain)
            .map(|p| serde_json::to_value(p).unwrap()),
        BridgeCommand::ResolveEntryPosition { entry_id } => session
            .resolve_entry_position(&entry_id)
            .map(|p| serde_json::to_value(p).unwrap()),
        BridgeCommand::QueryView { layer_id } => session
            .query_view(&layer_id)
            .map(|v| serde_json::to_value(v).unwrap()),
        BridgeCommand::Undo => Ok(serde_json::to_value(session.undo()).unwrap()),
        BridgeCommand::CancelTask { task_id } => {
            session.cancel_task(task_id);
            Ok(serde_json::json!({ "cancelled": true }))
        }
        BridgeCommand::ValidateRelationAcyclic { edges } => {
            validate_relation_acyclic(&edges).map(|()| serde_json::json!({ "acyclic": true }))
        }
        BridgeCommand::UpsertMapDocument { doc } => session
            .upsert_map_document(doc)
            .map(|(rev, diagnostics)| serde_json::json!({ "libraryRevision": rev, "diagnostics": diagnostics })),
        BridgeCommand::PreviewMapChange { intent } => session
            .preview_map_change(&intent)
            .map(|p| serde_json::to_value(p).unwrap()),
        BridgeCommand::ApplyMapChange {
            intent,
            expected_preview_digest,
        } => session
            .apply_map_change(&intent, &expected_preview_digest)
            .map(|(doc, diagnostics)| serde_json::json!({ "mapDocument": doc, "diagnostics": diagnostics })),
        BridgeCommand::PreviewBatchPatch { req } => session
            .preview_batch_patch(&req)
            .map(|p| serde_json::to_value(p).unwrap()),
        BridgeCommand::ApplyBatchPatch {
            req,
            expected_preview_digest,
        } => session
            .apply_batch_patch(&req, &expected_preview_digest)
            .map(|r| serde_json::to_value(r).unwrap()),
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
            .map(|r| serde_json::to_value(r).unwrap()),
    };
    to_c_json(result)
}

#[no_mangle]
pub extern "C" fn starmap_close_library(handle: u64) -> *mut c_char {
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
}
