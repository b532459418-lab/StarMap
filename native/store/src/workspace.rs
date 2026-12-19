use super::*;
use rusqlite::{OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};

pub(super) fn storage_error(e: impl std::fmt::Display) -> DomainError {
    DomainError::InvalidRequest {
        message: format!("workspace storage: {e}"),
    }
}

impl V5Store {
    /// A profile is a separate physical library. A host cannot supply a filename.
    pub fn workspace(&mut self, scope: &str, change: Option<Value>) -> Result<Value, DomainError> {
        if scope == "local" {
            return self.apply_workspace(change);
        }
        if scope.is_empty() || scope.len() > 256 {
            return Err(storage_error("invalid scope"));
        }
        let base = self
            .conn
            .path()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| storage_error("disk required"))?;
        let dir = Path::new(base)
            .parent()
            .ok_or_else(|| storage_error("invalid path"))?;
        let name = format!("profile-{:x}.db", Sha256::digest(scope.as_bytes()));
        Self::open_file(&dir.join(name))?.apply_workspace(change)
    }

    fn apply_workspace(&mut self, change: Option<Value>) -> Result<Value, DomainError> {
        let Some(change) = change else {
            let tx = self.conn.unchecked_transaction().map_err(storage_error)?;
            let revision = self.library_revision();
            let mut layers = Vec::new();
            let mut q = tx
                .prepare("SELECT json_payload FROM layers ORDER BY rowid")
                .map_err(storage_error)?;
            for row in q
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(storage_error)?
            {
                layers.push(
                    serde_json::from_str::<Value>(&row.map_err(storage_error)?)
                        .map_err(storage_error)?,
                );
            }
            let state: Option<String> = tx
                .query_row(
                    "SELECT value FROM meta WHERE key='workspace_state'",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .map_err(storage_error)?;
            let state: Value =
                serde_json::from_str(state.as_deref().unwrap_or("{}")).map_err(storage_error)?;
            return Ok(
                json!({"version":revision, "layers":layers, "entries": self.list_all_entries()?, "state": state}),
            );
        };
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let revision = Self::bump_revision(&tx)?;
        if change["expected"].as_u64() != Some(revision - 1) {
            return Err(DomainError::RevisionConflict {
                target_id: "workspace".into(),
                actual: revision - 1,
                expected: change["expected"].as_u64().unwrap_or_default(),
            });
        }
        let rows = |k: &str| {
            change[k]
                .as_array()
                .ok_or_else(|| storage_error("missing change list"))
        };
        for raw in rows("layers")? {
            let def: LayerDef = serde_json::from_value(raw.clone()).map_err(storage_error)?;
            def.spatial_mapping.validate(&def.layer_id)?;
            let mut keys = std::collections::HashSet::new();
            if def.layer_id.is_empty()
                || def
                    .fields
                    .iter()
                    .any(|f| f.key.is_empty() || !keys.insert(&f.key))
            {
                return Err(storage_error("invalid layer or duplicate field"));
            }
            tx.execute("INSERT INTO layers VALUES (?1,?2,?3) ON CONFLICT(layer_id) DO UPDATE SET definition_revision=excluded.definition_revision,json_payload=excluded.json_payload",
                params![def.layer_id,i64::try_from(def.definition_revision).map_err(storage_error)?,raw.to_string()]).map_err(storage_error)?;
            tx.execute("INSERT INTO change_log(op_kind,target_id,library_revision,payload_json) VALUES('layer.upsert',?1,?2,?3)",
                params![def.layer_id,revision as i64,raw.to_string()]).map_err(storage_error)?;
        }
        for raw in rows("entries")? {
            let id = raw["entryId"]
                .as_str()
                .filter(|id| !id.is_empty())
                .ok_or_else(|| storage_error("missing entry"))?;
            let kind = if raw["deleted"] == true {
                tx.execute("DELETE FROM entries WHERE entry_id=?1", [id])
                    .map_err(storage_error)?;
                "entry.delete"
            } else {
                let entry: EntryRecord =
                    serde_json::from_value(raw.clone()).map_err(storage_error)?;
                if let Some(point) = entry.values.get("f_point").filter(|v| !v.is_null()) {
                    serde_json::from_value::<starmap_domain::GeoPoint>(point.clone())
                        .map_err(storage_error)?
                        .validate()?;
                }
                tx.execute("INSERT INTO entries(entry_id,layer_id,entity_id,revision,values_json) VALUES(?1,?2,?3,?4,?5)
                  ON CONFLICT(entry_id) DO UPDATE SET layer_id=excluded.layer_id, entity_id=excluded.entity_id,
                  revision=excluded.revision,values_json=excluded.values_json",
                    params![id,entry.layer_id,entry.entity_id,i64::try_from(entry.revision).map_err(storage_error)?,raw["values"].to_string()]).map_err(storage_error)?;
                "entry.upsert"
            };
            tx.execute("INSERT INTO change_log(op_kind,target_id,library_revision,payload_json) VALUES(?1,?2,?3,?4)",
                params![kind,id,revision as i64,raw.to_string()]).map_err(storage_error)?;
        }
        if !change["state"].is_object() {
            return Err(storage_error("missing state"));
        }
        tx.execute(
            "INSERT OR REPLACE INTO meta VALUES ('workspace_state',?1)",
            [change["state"].to_string()],
        )
        .map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;
        Ok(json!({"version":revision}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_delta_restart_atomic_rollback_and_delete() {
        let dir = std::env::temp_dir().join(format!(
            "starmap-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("local.db");
        {
            let mut store = V5Store::open_file(&path).unwrap();
            let layer = json!({"layerId":"l","name":{"en":"Birds"},"definitionRevision":2,"spatialMapping":{"mode":"direct_or_binding","primaryGeometryField":"f_point","allowUnplaced":true},"fields":[{"key":"wings","label":{"en":"Wing"},"type":"number","required":false,"min":0}],"views":[{"type":"table"}]});
            let entry = json!({"entryId":"e","layerId":"l","revision":1,"values":{"f_note":"","wings":0,"more":[true,null]}});
            let delta =
                json!({"expected":1,"layers":[layer],"entries":[entry],"state":{"dirty":["e"]}});
            store.workspace("a/one", Some(delta.clone())).unwrap();
            assert!(store.workspace("a/one", Some(delta)).is_err());
            for scope in ["local", "b/one", "a/two"] {
                assert_eq!(store.workspace(scope, None).unwrap()["entries"], json!([]));
            }
        }
        let mut store = V5Store::open_file(&path).unwrap();
        let data = store.workspace("a/one", None).unwrap();
        assert_eq!(data["entries"][0]["values"]["wings"], 0);
        assert_eq!(data["layers"][0]["fields"][0]["min"], 0);
        let mut delta = json!({"expected":2,"layers":[],"entries":[{"entryId":"e","deleted":true},{}],"state":{"deleted":["e"]}});
        assert!(store.workspace("a/one", Some(delta.clone())).is_err());
        assert_eq!(store.workspace("a/one", None).unwrap(), data);
        delta["entries"].as_array_mut().unwrap().pop();
        store.workspace("a/one", Some(delta)).unwrap();
        assert_eq!(
            store.workspace("a/one", None).unwrap()["entries"],
            json!([])
        );
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
