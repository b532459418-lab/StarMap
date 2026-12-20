use super::*;
use rusqlite::{OptionalExtension, TransactionBehavior};
use serde_json::{json, value::RawValue, Value};

#[derive(Debug, Default, Deserialize)]
pub struct WorkspaceCursor {
    pub after: Option<String>,
    pub version: Option<u64>,
}

type WireEntry = (String, String, Option<String>, u64, Box<RawValue>);

#[derive(Debug, Serialize)]
pub struct WorkspacePage {
    pub version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layers: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<Value>,
    pub records: Vec<WireEntry>,
    pub next: Option<String>,
}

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
        self.profile_store(scope)?.apply_workspace(change)
    }

    fn profile_store(&self, scope: &str) -> Result<Self, DomainError> {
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
        Self::open_file(&dir.join(name))
    }

    fn read_header(tx: &rusqlite::Transaction<'_>) -> Result<(Vec<Value>, Value), DomainError> {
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
        Ok((layers, state))
    }

    /// Read a consistent window without decoding every field into a Rust object tree.
    /// The cursor is the last SQLite key, never a growing OFFSET. The caller replaces
    /// its existing snapshot only after the last window at the same revision.
    pub fn workspace_page(&mut self, scope: &str, page: WorkspaceCursor) -> Result<WorkspacePage, DomainError> {
        if scope != "local" {
            return self.profile_store(scope)?.workspace_page("local", page);
        }
        if page.after.is_some() != page.version.is_some() || page.after.as_deref() == Some("") {
            return Err(storage_error("cursor requires a key and revision"));
        }
        let tx = self.conn.unchecked_transaction().map_err(storage_error)?;
        let version: u64 = tx.query_row("SELECT value FROM meta WHERE key='library_revision'", [],
            |row| row.get::<_, String>(0)).map_err(storage_error)?.parse().map_err(storage_error)?;
        if let Some(expected) = page.version {
            if version != expected {
                return Err(DomainError::RevisionConflict {
                    target_id: "workspace".into(), actual: version, expected,
                });
            }
        }
        let (layers, state) = if page.after.is_none() {
            let (layers, state) = Self::read_header(&tx)?;
            (Some(layers), Some(state))
        } else {
            (None, None)
        };
        let mut stmt = tx.prepare("SELECT entry_id,layer_id,entity_id,revision,values_json
            FROM entries WHERE entry_id > ?1 ORDER BY entry_id LIMIT 4097").map_err(storage_error)?;
        let mut rows = stmt.query([page.after.as_deref().unwrap_or("")]).map_err(storage_error)?;
        let mut records: Vec<WireEntry> = Vec::new();
        let mut bytes = 0;
        let mut next = None;
        while let Some(row) = rows.next().map_err(storage_error)? {
            // A single oversized note still makes progress and is never truncated.
            let id: String = row.get(0).map_err(storage_error)?;
            let layer: String = row.get(1).map_err(storage_error)?;
            let entity: Option<String> = row.get(2).map_err(storage_error)?;
            let values: String = row.get(4).map_err(storage_error)?;
            bytes += id.len() + layer.len() + entity.as_ref().map_or(0, String::len) + values.len() + 40;
            if records.len() == 4096 || (bytes > 1024 * 1024 && !records.is_empty()) {
                next = records.last().map(|last| last.0.clone());
                break;
            }
            if !values.trim_start().starts_with('{') {
                return Err(storage_error("entry values must be an object"));
            }
            let values = RawValue::from_string(values).map_err(storage_error)?;
            let revision: i64 = row.get(3).map_err(storage_error)?;
            records.push((id, layer, entity, u64::try_from(revision).map_err(storage_error)?, values));
        }
        Ok(WorkspacePage { version, layers, state, records, next })
    }

    fn apply_workspace(&mut self, change: Option<Value>) -> Result<Value, DomainError> {
        let Some(change) = change else {
            let tx = self.conn.unchecked_transaction().map_err(storage_error)?;
            let revision = self.library_revision();
            let (layers, state) = Self::read_header(&tx)?;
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
    fn pages_round_trip_and_refuse_mixed_revisions() {
        let mut db = V5Store::open_in_memory().unwrap();
        let note = "新\n\"\\".repeat(250_000);
        let fields = json!({"layerId":"l","name":{"en":"Records"},"definitionRevision":1,
            "spatialMapping":{"mode":"direct_or_binding","primaryGeometryField":"f_point","allowUnplaced":true},
            "fields":[]});
        let delta = json!({"expected":1,"layers":[fields],"state":{"revision":9},
            "entries":[{"entryId":"z","layerId":"l","revision":2,"values":{"n":0,"flag":false}},
                       {"entryId":"a","layerId":"l","revision":1,"values":{"note":note}}]});
        db.workspace("local", Some(delta)).unwrap();
        let first = db.workspace_page("local", WorkspaceCursor::default()).unwrap();
        assert_eq!(first.next.as_deref(), Some("a"));
        assert_eq!(first.records.len(), 1);
        assert_eq!(first.state.unwrap()["revision"], 9);
        let values: Value = serde_json::from_str(first.records[0].4.get()).unwrap();
        assert_eq!(values["note"], note);
        let cursor = || WorkspaceCursor { after: first.next.clone(), version: Some(first.version) };
        let last = db.workspace_page("local", cursor()).unwrap();
        assert!(last.next.is_none() && last.layers.is_none() && last.state.is_none());
        assert_eq!(last.records[0].0, "z");
        let wire = serde_json::to_string(&last).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&wire).unwrap()["records"][0][4], json!({"n":0,"flag":false}));
        db.workspace("local", Some(json!({"expected":2,"layers":[],"entries":[],"state":{}}))).unwrap();
        assert!(matches!(db.workspace_page("local", cursor()), Err(DomainError::RevisionConflict{..})));
        assert!(db.workspace_page("local", WorkspaceCursor{after:Some("a".into()),version:None}).is_err());
    }

    #[test]
    fn cursor_starts_after_the_last_returned_id_on_a_full_page() {
        let mut db = V5Store::open_in_memory().unwrap();
        let rows: Vec<_> = (0..4097).rev().map(|n| {
            json!({"entryId":format!("entry-{n:04}"), "layerId":"test", "revision":1, "values":{}})
        }).collect();
        let delta = json!({
            "expected":1, "state":{}, "entries":rows,
            "layers":[{"layerId":"test", "name":{"en":"Test"}, "definitionRevision":1, "fields":[],
                "spatialMapping":{"mode":"direct_or_binding","primaryGeometryField":"f_point","allowUnplaced":true}}]
        });
        db.workspace("local", Some(delta)).unwrap();
        let first = db.workspace_page("local", WorkspaceCursor::default()).unwrap();
        assert_eq!(first.records.len(), 4096);
        assert_eq!(first.next.as_deref(), Some("entry-4095"));
        let cursor = WorkspaceCursor { after: first.next, version: Some(first.version) };
        let rest = db.workspace_page("local", cursor).unwrap();
        assert_eq!(rest.records.len(), 1);
        assert_eq!(rest.records[0].0, "entry-4096");
        assert!(rest.next.is_none());
    }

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
        let page = store.workspace_page("a/one", WorkspaceCursor::default()).unwrap();
        assert_eq!(page.records.len(), 1);
        assert!(store.workspace_page("local", WorkspaceCursor::default()).unwrap().records.is_empty());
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
