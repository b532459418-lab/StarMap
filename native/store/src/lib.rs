mod workspace;
pub use workspace::{WorkspaceCursor, WorkspacePage};
mod portable;
use workspace::storage_error;
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use starmap_domain::{
    BoundPlaceSnapshot, DomainError, EntityRecord, EntryRecord, LayerDef, PlaceBinding,
    STORE_FORMAT_VERSION,
};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteRuntimeAudit {
    pub version: String,
    pub source_id: String,
    pub wal_reset_fix_verified: bool,
    pub journal_mode: String,
    pub synchronous_level: i64,
    pub foreign_keys: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchImportMetrics {
    pub total_entries: usize,
    pub committed_batches: usize,
    pub chunk_size: usize,
    pub foreground_yields: usize,
    pub final_library_revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyV4ImportReport {
    pub source_sha256: String,
    pub source_unmodified: bool,
    pub imported_cities: usize,
    pub imported_visits: usize,
    pub imported_placeless_media: usize,
    pub auto_matched_public_places: usize,
}

/// Validates v1.5 §10.2.1 SQLite WAL-reset fix gate:
/// version >= 3.51.3 OR officially backported 3.44.6 / 3.50.7.
pub fn is_sqlite_wal_reset_patched(version: &str) -> bool {
    let parts: Vec<u32> = version
        .split('.')
        .take(3)
        .filter_map(|p| p.parse::<u32>().ok())
        .collect();
    if parts.len() < 3 {
        return false;
    }
    let (maj, min, pat) = (parts[0], parts[1], parts[2]);
    if (maj, min, pat) >= (3, 51, 3) {
        return true;
    }
    (maj == 3 && min == 44 && pat >= 6) || (maj == 3 && min == 50 && pat >= 7)
}

/// Format v5 single-writer SQLite store (`WAL + synchronous=FULL`).
#[derive(Debug)]
pub struct V5Store {
    conn: Connection,
    audit: SqliteRuntimeAudit,
}

impl V5Store {
    pub fn open_file(path: &Path) -> Result<Self, DomainError> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| DomainError::InvalidRequest {
            message: format!("sqlite open failed: {e}"),
        })?;
        Self::init_connection(conn, false)
    }

    pub fn open_in_memory() -> Result<Self, DomainError> {
        let conn = Connection::open_in_memory().map_err(|e| DomainError::InvalidRequest {
            message: format!("sqlite open_in_memory failed: {e}"),
        })?;
        Self::init_connection(conn, true)
    }

    fn init_connection(conn: Connection, is_memory: bool) -> Result<Self, DomainError> {
        // 1. Audit actual SQLite runtime version & source_id (§10.2.1)
        let (version, source_id): (String, String) = conn
            .query_row("SELECT sqlite_version(), sqlite_source_id()", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("sqlite runtime audit failed: {e}"),
            })?;

        let patched = is_sqlite_wal_reset_patched(&version);
        if !patched {
            return Err(DomainError::InvalidRequest {
                message: format!(
                    "unpatched SQLite runtime {version} rejected by WAL-reset safety gate (need >=3.51.3 or 3.44.6/3.50.7)"
                ),
            });
        }

        // 2. Verify Format v5 user_version boundary BEFORE any mutating PRAGMAs (e.g. journal_mode=WAL)
        // so rejected legacy v4 or future v6+ files remain bit-for-bit unmodified (M2).
        let current_ver: u32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap_or(0);
        if current_ver > STORE_FORMAT_VERSION {
            return Err(DomainError::VersionMismatch {
                host: STORE_FORMAT_VERSION,
                core: current_ver,
            });
        }
        if current_ver > 0 && current_ver < STORE_FORMAT_VERSION {
            return Err(DomainError::InvalidRequest {
                message: format!(
                    "legacy format v{current_ver} cannot be opened for write; use read-only v4 importer (M2)"
                ),
            });
        }

        // 3. Apply durability pragmas and verify actual readback values
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("pragma foreign_keys failed: {e}"),
            })?;
        conn.pragma_update(None, "busy_timeout", 5000i64)
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("pragma busy_timeout failed: {e}"),
            })?;
        if !is_memory {
            let _: String = conn
                .pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get(0))
                .map_err(|e| DomainError::InvalidRequest {
                    message: format!("pragma journal_mode=WAL failed: {e}"),
                })?;
        }
        // Large workspace scans on 64-bit Android otherwise copy thousands
        // of pages through the emulator/device filesystem. This is only a
        // read hint. SQLite can cap or disable it and still use its pager.
        #[cfg(all(target_os = "android", target_pointer_width = "64"))]
        if !is_memory {
            let _ = conn.pragma_update(None, "mmap_size", 128_i64 * 1024 * 1024);
        }
        conn.pragma_update(None, "synchronous", "FULL")
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("pragma synchronous=FULL failed: {e}"),
            })?;

        let journal_mode: String = conn
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap_or_default();
        let synchronous_level: i64 = conn
            .pragma_query_value(None, "synchronous", |row| row.get(0))
            .unwrap_or(-1);
        let foreign_keys: i64 = conn
            .pragma_query_value(None, "foreign_keys", |row| row.get(0))
            .unwrap_or(0);

        if !is_memory && !journal_mode.eq_ignore_ascii_case("wal") {
            return Err(DomainError::InvalidRequest {
                message: format!("expected WAL journal_mode, got {journal_mode}"),
            });
        }
        if synchronous_level < 2 {
            return Err(DomainError::InvalidRequest {
                message: format!("expected synchronous=FULL (>=2), got {synchronous_level}"),
            });
        }

        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS layers (
                layer_id TEXT PRIMARY KEY,
                definition_revision INTEGER NOT NULL,
                json_payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS map_documents (
                map_id TEXT PRIMARY KEY, json_payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS entities (
                entity_id TEXT PRIMARY KEY,
                json_payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS entries (
                entry_id TEXT PRIMARY KEY,
                layer_id TEXT NOT NULL,
                entity_id TEXT,
                revision INTEGER NOT NULL,
                values_json TEXT NOT NULL,
                FOREIGN KEY(layer_id) REFERENCES layers(layer_id)
            );
            CREATE INDEX IF NOT EXISTS idx_entries_layer ON entries(layer_id);
            CREATE INDEX IF NOT EXISTS idx_entries_entity ON entries(entity_id);

            CREATE TABLE IF NOT EXISTS place_bindings (
                binding_id TEXT PRIMARY KEY,
                target_id TEXT NOT NULL,
                role TEXT NOT NULL,
                public_place_id TEXT,
                revision INTEGER NOT NULL,
                json_payload TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_bindings_target ON place_bindings(target_id);

            CREATE TABLE IF NOT EXISTS bound_place_snapshots (
                public_place_id TEXT PRIMARY KEY,
                restriction_epoch INTEGER NOT NULL,
                portable INTEGER NOT NULL DEFAULT 0,
                json_payload TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS request_receipts (
                request_id TEXT PRIMARY KEY,
                payload_digest TEXT NOT NULL,
                receipt_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS change_log (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                op_kind TEXT NOT NULL,
                target_id TEXT NOT NULL,
                library_revision INTEGER NOT NULL,
                payload_json TEXT NOT NULL
            );
            "#,
        )
        .map_err(|e| DomainError::InvalidRequest {
            message: format!("v5 schema init failed: {e}"),
        })?;

        conn.pragma_update(None, "user_version", STORE_FORMAT_VERSION)
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("set user_version failed: {e}"),
            })?;

        conn.execute(
            "INSERT OR IGNORE INTO meta(key, value) VALUES ('library_revision', '1')",
            [],
        )
        .map_err(storage_error)?;

        Ok(Self {
            conn,
            audit: SqliteRuntimeAudit {
                version,
                source_id,
                wal_reset_fix_verified: patched,
                journal_mode,
                synchronous_level,
                foreign_keys,
            },
        })
    }

    pub fn runtime_audit(&self) -> &SqliteRuntimeAudit {
        &self.audit
    }

    pub fn library_revision(&self) -> u64 {
        self.conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'library_revision'",
                [],
                |row| row.get::<_, String>(0),
            )
            .ok()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(1)
    }

    fn bump_revision(tx: &rusqlite::Transaction<'_>) -> Result<u64, DomainError> {
        let cur: u64 = tx
            .prepare_cached("SELECT value FROM meta WHERE key = 'library_revision'")
            .and_then(|mut stmt| stmt.query_row([], |row| row.get::<_, String>(0)))
            .map_err(storage_error)?
            .parse()
            .map_err(storage_error)?;
        let next = cur + 1;
        tx.prepare_cached("UPDATE meta SET value=?1 WHERE key='library_revision'")
            .and_then(|mut stmt| stmt.execute([next.to_string()]))
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("bump revision failed: {e}"),
            })?;
        Ok(next)
    }

    pub fn upsert_layer(&mut self, layer: &LayerDef) -> Result<u64, DomainError> {
        layer.spatial_mapping.validate(&layer.layer_id)?;
        let tx = self.conn.transaction().map_err(|e| DomainError::InvalidRequest {
            message: format!("begin tx failed: {e}"),
        })?;
        let payload = serde_json::to_string(layer).unwrap();
        tx.execute(
            "INSERT OR REPLACE INTO layers(layer_id, definition_revision, json_payload) VALUES (?1, ?2, ?3)",
            params![layer.layer_id, layer.definition_revision as i64, payload],
        )
        .map_err(|e| DomainError::InvalidRequest {
            message: format!("upsert layer failed: {e}"),
        })?;
        let rev = Self::bump_revision(&tx)?;
        tx.execute(
            "INSERT INTO change_log(op_kind, target_id, library_revision, payload_json) VALUES ('layer.upsert', ?1, ?2, ?3)",
            params![layer.layer_id, rev as i64, payload],
        )
        .map_err(storage_error)?;
        tx.commit().map_err(|e| DomainError::InvalidRequest {
            message: format!("commit failed: {e}"),
        })?;
        Ok(rev)
    }

    pub fn upsert_entity(&mut self, entity: &EntityRecord) -> Result<u64, DomainError> {
        let tx = self.conn.transaction().map_err(|e| DomainError::InvalidRequest {
            message: format!("begin tx failed: {e}"),
        })?;
        let payload = serde_json::to_string(entity).unwrap();
        tx.execute(
            "INSERT OR REPLACE INTO entities(entity_id, json_payload) VALUES (?1, ?2)",
            params![entity.entity_id, payload],
        )
        .map_err(|e| DomainError::InvalidRequest {
            message: format!("upsert entity failed: {e}"),
        })?;
        let rev = Self::bump_revision(&tx)?;
        tx.commit().map_err(|e| DomainError::InvalidRequest {
            message: format!("commit failed: {e}"),
        })?;
        Ok(rev)
    }

    pub fn upsert_entry(&mut self, entry: &EntryRecord) -> Result<u64, DomainError> {
        self.commit_entry(entry, None)
    }

    pub fn commit_entry(&mut self, entry: &EntryRecord, receipt: Option<(&str, &str, &str, u64)>) -> Result<u64, DomainError> {
        let tx = self.conn.transaction().map_err(|e| DomainError::InvalidRequest {
            message: format!("begin tx failed: {e}"),
        })?;
        let vals = serde_json::to_string(&entry.values).unwrap();
        tx.execute(
            "INSERT OR REPLACE INTO entries(entry_id, layer_id, entity_id, revision, values_json) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![entry.entry_id, entry.layer_id, entry.entity_id, entry.revision as i64, vals],
        )
        .map_err(|e| DomainError::InvalidRequest {
            message: format!("upsert entry failed: {e}"),
        })?;
        let rev = Self::bump_revision(&tx)?;
        tx.execute(
            "INSERT INTO change_log(op_kind, target_id, library_revision, payload_json) VALUES ('entry.upsert', ?1, ?2, ?3)",
            params![entry.entry_id, rev as i64, vals],
        )
        .map_err(storage_error)?;
        if let Some((id, digest, json, expected)) = receipt {
            if rev != expected { return Err(storage_error("stale session")); }
            tx.execute("INSERT INTO request_receipts VALUES(?1,?2,?3)", params![id,digest,json])
                .map_err(storage_error)?;
        }
        tx.commit().map_err(|e| DomainError::InvalidRequest {
            message: format!("commit failed: {e}"),
        })?;
        Ok(rev)
    }

    /// Commits bulk entries in bounded transactions (e.g. 100/250/500 rows) to respect WAL+FULL fsync budget
    /// and allow foreground saves to interleave between chunks (§10.2.2).
    pub fn bulk_import_entries<F>(
        &mut self,
        entries: &[EntryRecord],
        chunk_size: usize,
        mut on_chunk_yield: F,
    ) -> Result<BatchImportMetrics, DomainError>
    where
        F: FnMut(usize) -> bool,
    {
        let eff_chunk = chunk_size.clamp(1, 1000);
        let mut committed_batches = 0usize;
        let mut foreground_yields = 0usize;
        let mut final_rev = self.library_revision();

        for (batch_idx, chunk) in entries.chunks(eff_chunk).enumerate() {
            let tx = self.conn.transaction().map_err(|e| DomainError::InvalidRequest {
                message: format!("begin bulk tx failed: {e}"),
            })?;
            {
                let mut stmt = tx
                    .prepare_cached(
                        "INSERT OR REPLACE INTO entries(entry_id, layer_id, entity_id, revision, values_json) VALUES (?1, ?2, ?3, ?4, ?5)",
                    )
                    .map_err(|e| DomainError::InvalidRequest {
                        message: format!("prepare bulk stmt failed: {e}"),
                    })?;
                for e in chunk {
                    let vals = serde_json::to_string(&e.values).unwrap();
                    stmt.execute(params![
                        e.entry_id,
                        e.layer_id,
                        e.entity_id,
                        e.revision as i64,
                        vals
                    ])
                    .map_err(|err| DomainError::InvalidRequest {
                        message: format!("bulk insert failed: {err}"),
                    })?;
                }
            }
            final_rev = Self::bump_revision(&tx)?;
            tx.commit().map_err(|e| DomainError::InvalidRequest {
                message: format!("bulk commit failed: {e}"),
            })?;
            committed_batches += 1;
            if on_chunk_yield(batch_idx) {
                foreground_yields += 1;
            }
        }

        Ok(BatchImportMetrics {
            total_entries: entries.len(),
            committed_batches,
            chunk_size: eff_chunk,
            foreground_yields,
            final_library_revision: final_rev,
        })
    }

    pub fn list_map_documents(&self) -> Result<BTreeMap<String,starmap_domain::map_doc::MapDocument>,DomainError> {
        let mut query = self.conn.prepare("SELECT map_id,json_payload FROM map_documents").map_err(storage_error)?;
        let mut docs = BTreeMap::new();
        let mut rows = query.query([]).map_err(storage_error)?;
        while let Some(row) = rows.next().map_err(storage_error)? {
            let raw:String = row.get(1).map_err(storage_error)?;
            docs.insert(row.get(0).map_err(storage_error)?,serde_json::from_str(&raw).map_err(storage_error)?);
        }
        Ok(docs)
    }

    pub fn save_map_document(&mut self, id:&str, doc:Option<&starmap_domain::map_doc::MapDocument>) -> Result<u64,DomainError> {
        let tx = self.conn.transaction().map_err(storage_error)?;
        let revision = Self::bump_revision(&tx)?;
        let raw = serde_json::to_string(&doc).map_err(storage_error)?;
        if doc.is_some() {
            tx.execute("INSERT OR REPLACE INTO map_documents VALUES(?1,?2)",params![id,raw]).map_err(storage_error)?;
        } else {
            tx.execute("DELETE FROM map_documents WHERE map_id=?1",[id]).map_err(storage_error)?;
        }
        tx.execute("INSERT INTO change_log(op_kind,target_id,library_revision,payload_json) VALUES(?1,?2,?3,?4)",
            params![if doc.is_some() {"map.upsert"} else {"map.delete"},id,revision as i64,raw]).map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;
        Ok(revision)
    }

    pub fn list_layers(&self) -> Result<Vec<LayerDef>, DomainError> {
        let mut stmt = self
            .conn
            .prepare("SELECT json_payload FROM layers ORDER BY layer_id")
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list layers prepare failed: {e}"),
            })?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list layers query failed: {e}"),
            })?;
        let mut out = Vec::new();
        for r in rows {
            let raw = r.map_err(|e| DomainError::InvalidRequest {
                message: format!("layer row decode failed: {e}"),
            })?;
            let layer: LayerDef = serde_json::from_str(&raw).map_err(|e| {
                DomainError::InvalidRequest {
                    message: format!("layer json decode failed: {e}"),
                }
            })?;
            out.push(layer);
        }
        Ok(out)
    }

    pub fn list_entities(&self) -> Result<Vec<EntityRecord>, DomainError> {
        let mut stmt = self
            .conn
            .prepare("SELECT json_payload FROM entities ORDER BY entity_id")
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list entities prepare failed: {e}"),
            })?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list entities query failed: {e}"),
            })?;
        let mut out = Vec::new();
        for r in rows {
            let raw = r.map_err(|e| DomainError::InvalidRequest {
                message: format!("entity row decode failed: {e}"),
            })?;
            let entity: EntityRecord = serde_json::from_str(&raw).map_err(|e| {
                DomainError::InvalidRequest {
                    message: format!("entity json decode failed: {e}"),
                }
            })?;
            out.push(entity);
        }
        Ok(out)
    }

    pub fn list_entries(&self, layer_id: &str) -> Result<Vec<EntryRecord>, DomainError> {
        let mut stmt = self
            .conn
            .prepare("SELECT entry_id, layer_id, entity_id, revision, values_json FROM entries WHERE layer_id = ?1 ORDER BY entry_id")
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list entries prepare failed: {e}"),
            })?;
        let rows = stmt
            .query_map(params![layer_id], |row| {
                let vals_str: String = row.get(4)?;
                let vals: BTreeMap<String, serde_json::Value> =
                    serde_json::from_str(&vals_str).map_err(|e|rusqlite::Error::FromSqlConversionFailure(
                        4, rusqlite::types::Type::Text, Box::new(e)))?;
                Ok(EntryRecord {
                    entry_id: row.get(0)?,
                    layer_id: row.get(1)?,
                    entity_id: row.get(2)?,
                    revision: row.get::<_, i64>(3)? as u64,
                    values: vals,
                })
            })
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list entries query failed: {e}"),
            })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| DomainError::InvalidRequest {
                message: format!("row decode failed: {e}"),
            })?);
        }
        Ok(out)
    }

    pub fn list_all_entries(&self) -> Result<Vec<EntryRecord>, DomainError> {
        let mut stmt = self
            .conn
            .prepare("SELECT entry_id, layer_id, entity_id, revision, values_json FROM entries ORDER BY entry_id")
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list all entries prepare failed: {e}"),
            })?;
        let rows = stmt
            .query_map([], |row| {
                let vals_str: String = row.get(4)?;
                let vals: BTreeMap<String, serde_json::Value> =
                    serde_json::from_str(&vals_str).map_err(|e|rusqlite::Error::FromSqlConversionFailure(
                        4, rusqlite::types::Type::Text, Box::new(e)))?;
                Ok(EntryRecord {
                    entry_id: row.get(0)?,
                    layer_id: row.get(1)?,
                    entity_id: row.get(2)?,
                    revision: row.get::<_, i64>(3)? as u64,
                    values: vals,
                })
            })
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list all entries query failed: {e}"),
            })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| DomainError::InvalidRequest {
                message: format!("row decode failed: {e}"),
            })?);
        }
        Ok(out)
    }

    pub fn delete_entry(&mut self, entry_id: &str) -> Result<u64, DomainError> {
        let tx = self.conn.transaction().map_err(|e| DomainError::InvalidRequest {
            message: format!("begin tx failed: {e}"),
        })?;
        tx.execute("DELETE FROM entries WHERE entry_id = ?1", params![entry_id])
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("delete entry failed: {e}"),
            })?;
        let rev = Self::bump_revision(&tx)?;
        tx.execute(
            "INSERT INTO change_log(op_kind, target_id, library_revision, payload_json) VALUES ('entry.delete', ?1, ?2, '{}')",
            params![entry_id, rev as i64],
        )
        .map_err(storage_error)?;
        tx.commit().map_err(|e| DomainError::InvalidRequest {
            message: format!("commit failed: {e}"),
        })?;
        Ok(rev)
    }

    pub fn put_place_binding(&mut self, binding: &PlaceBinding) -> Result<u64, DomainError> {
        let tx = self.conn.transaction().map_err(|e| DomainError::InvalidRequest {
            message: format!("begin tx failed: {e}"),
        })?;
        let payload = serde_json::to_string(binding).unwrap();
        tx.execute(
            "INSERT OR REPLACE INTO place_bindings(binding_id, target_id, role, public_place_id, revision, json_payload) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                binding.binding_id,
                binding.target_id,
                binding.role,
                binding.public_place_id,
                binding.revision as i64,
                payload
            ],
        )
        .map_err(|e| DomainError::InvalidRequest {
            message: format!("put_place_binding failed: {e}"),
        })?;
        let rev = Self::bump_revision(&tx)?;
        tx.commit().map_err(|e| DomainError::InvalidRequest {
            message: format!("commit failed: {e}"),
        })?;
        Ok(rev)
    }

    pub fn list_bindings(&self) -> Result<Vec<PlaceBinding>, DomainError> {
        let mut stmt = self
            .conn
            .prepare("SELECT json_payload FROM place_bindings ORDER BY binding_id")
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list bindings prepare failed: {e}"),
            })?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list bindings query failed: {e}"),
            })?;
        let mut out = Vec::new();
        for r in rows {
            let raw = r.map_err(|e| DomainError::InvalidRequest {
                message: format!("binding row decode failed: {e}"),
            })?;
            let binding: PlaceBinding = serde_json::from_str(&raw).map_err(|e| {
                DomainError::InvalidRequest {
                    message: format!("binding json decode failed: {e}"),
                }
            })?;
            out.push(binding);
        }
        Ok(out)
    }

    pub fn delete_binding(&mut self, binding_id: &str) -> Result<u64, DomainError> {
        let tx = self.conn.transaction().map_err(|e| DomainError::InvalidRequest {
            message: format!("begin tx failed: {e}"),
        })?;
        tx.execute(
            "DELETE FROM place_bindings WHERE binding_id = ?1",
            params![binding_id],
        )
        .map_err(|e| DomainError::InvalidRequest {
            message: format!("delete binding failed: {e}"),
        })?;
        let rev = Self::bump_revision(&tx)?;
        tx.execute(
            "INSERT INTO change_log(op_kind, target_id, library_revision, payload_json) VALUES ('binding.delete', ?1, ?2, '{}')",
            params![binding_id, rev as i64],
        )
        .map_err(storage_error)?;
        tx.commit().map_err(|e| DomainError::InvalidRequest {
            message: format!("commit failed: {e}"),
        })?;
        Ok(rev)
    }

    pub fn put_l1_snapshot(&mut self, snap: &BoundPlaceSnapshot, portable: bool) -> Result<(), DomainError> {
        let payload = serde_json::to_string(snap).unwrap();
        let tx = self.conn.transaction().map_err(storage_error)?;
        tx
            .execute(
                "INSERT OR REPLACE INTO bound_place_snapshots(public_place_id, restriction_epoch, portable, json_payload) VALUES (?1, ?2, ?3, ?4)",
                params![snap.public_place_id, snap.restriction_epoch as i64, if portable { 1i64 } else { 0i64 }, payload],
            )
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("put_l1_snapshot failed: {e}"),
            })?;
        tx.execute("INSERT INTO meta VALUES ('restriction_epoch', ?1)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(meta.value AS INTEGER) < CAST(excluded.value AS INTEGER)",
             [snap.restriction_epoch.to_string()]).map_err(storage_error)?;
        tx.commit().map_err(storage_error)
    }

    pub fn list_l1_snapshots(&self) -> Result<Vec<BoundPlaceSnapshot>, DomainError> {
        let mut stmt = self
            .conn
            .prepare("SELECT json_payload FROM bound_place_snapshots ORDER BY public_place_id")
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list l1 snapshots prepare failed: {e}"),
            })?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list l1 snapshots query failed: {e}"),
            })?;
        let mut out = Vec::new();
        for r in rows {
            let raw = r.map_err(|e| DomainError::InvalidRequest {
                message: format!("snapshot row decode failed: {e}"),
            })?;
            let snap: BoundPlaceSnapshot = serde_json::from_str(&raw).map_err(|e| {
                DomainError::InvalidRequest {
                    message: format!("snapshot json decode failed: {e}"),
                }
            })?;
            out.push(snap);
        }
        Ok(out)
    }

    pub fn restriction_epoch(&self) -> u64 {
        self.conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'restriction_epoch'",
                [],
                |row| row.get::<_, String>(0),
            )
            .ok()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(1)
    }

    pub fn set_restriction_epoch(&mut self, epoch: u64) -> Result<(), DomainError> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO meta(key, value) VALUES ('restriction_epoch', ?1)",
                params![epoch.to_string()],
            )
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("set restriction_epoch failed: {e}"),
            })?;
        Ok(())
    }

    pub fn put_request_receipt(
        &mut self,
        request_id: &str,
        payload_digest: &str,
        receipt_json: &str,
    ) -> Result<(), DomainError> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO request_receipts(request_id, payload_digest, receipt_json) VALUES (?1, ?2, ?3)",
                params![request_id, payload_digest, receipt_json],
            )
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("put_request_receipt failed: {e}"),
            })?;
        Ok(())
    }

    pub fn list_request_receipts(&self) -> Result<Vec<(String, String, String)>, DomainError> {
        let mut stmt = self
            .conn
            .prepare("SELECT request_id, payload_digest, receipt_json FROM request_receipts")
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list request_receipts prepare failed: {e}"),
            })?;
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(|e| DomainError::InvalidRequest {
                message: format!("list request_receipts query failed: {e}"),
            })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| DomainError::InvalidRequest {
                message: format!("receipt row decode failed: {e}"),
            })?);
        }
        Ok(out)
    }

    pub fn count_l1_snapshots(&self) -> usize {
        self.conn
            .query_row("SELECT COUNT(*) FROM bound_place_snapshots", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap_or(0) as usize
    }


    /// M2: Strictly read-only import of a v4 JSON snapshot into a fresh v5 store.
    /// Verifies the source file SHA-256 is unchanged before and after import and never auto-matches public places.
    pub fn import_legacy_v4_json_readonly(
        &mut self,
        v4_json_path: &Path,
    ) -> Result<LegacyV4ImportReport, DomainError> {
        let bytes_before = std::fs::read(v4_json_path).map_err(|e| DomainError::InvalidRequest {
            message: format!("read v4 fixture failed: {e}"),
        })?;
        let sha_before: String = Sha256::digest(&bytes_before)
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect();

        let doc: serde_json::Value = serde_json::from_slice(&bytes_before).map_err(|e| {
            DomainError::InvalidRequest {
                message: format!("parse v4 json failed: {e}"),
            }
        })?;

        let layer = LayerDef {
            layer_id: "legacy:travel_city".to_string(),
            name: BTreeMap::from([
                ("en".to_string(), "Imported Travel Cities".to_string()),
                ("zh-Hans".to_string(), "导入旅行城市".to_string()),
            ]),
            definition_revision: 1,
            spatial_mapping: starmap_domain::SpatialMapping {
                mode: starmap_domain::SpatialMode::DirectOrBinding,
                primary_geometry_field: Some("f_point".to_string()),
                fallback_relation: None,
                allow_unplaced: true,
            },
            fields: vec![],
        };
        self.upsert_layer(&layer)?;

        let mut imported_cities = 0usize;
        let mut imported_visits = 0usize;
        if let Some(cities) = doc.get("cities").and_then(|v| v.as_array()) {
            let mut entries = Vec::new();
            for c in cities {
                let cid = c
                    .get("legacyCityId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("city:unknown")
                    .to_string();
                let lat = c.get("lat").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let lon = c.get("lon").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let visits = c.get("visits").and_then(|v| v.as_array());
                imported_visits += visits.map(|a| a.len()).unwrap_or(0);
                entries.push(EntryRecord {
                    entry_id: format!("v5-imp-{cid}"),
                    layer_id: "legacy:travel_city".to_string(),
                    entity_id: Some(cid),
                    revision: 1,
                    values: BTreeMap::from([
                        ("names".to_string(), c.get("names").cloned().unwrap_or(serde_json::Value::Null)),
                        (
                            "f_point".to_string(),
                            serde_json::json!({"lat": lat, "lon": lon, "precision": "city"}),
                        ),
                        (
                            "legacy_source_sha256".to_string(),
                            serde_json::json!(sha_before),
                        ),
                    ]),
                });
                imported_cities += 1;
            }
            self.bulk_import_entries(&entries, 100, |_| false)?;
        }

        let imported_placeless_media = doc
            .get("placelessMedia")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);

        let bytes_after = std::fs::read(v4_json_path).unwrap_or_default();
        let sha_after: String = Sha256::digest(&bytes_after)
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect();

        Ok(LegacyV4ImportReport {
            source_sha256: sha_before.clone(),
            source_unmodified: sha_before == sha_after,
            imported_cities,
            imported_visits,
            imported_placeless_media,
            auto_matched_public_places: 0,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use starmap_domain::{OfflineSnapshotStatus, SpatialMapping, SpatialMode};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_db_path(tag: &str) -> std::path::PathBuf {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("starmap_v5_{tag}_{ts}.db"))
    }

    #[test]
    fn backup_failure_preserves_previous_and_log_failure_rolls_back() {
        let db = temp_db_path("failure");
        let backup = temp_db_path("previous");
        let mut s = V5Store::open_file(&db).unwrap();
        assert!(s.export_portable_backup(&db).is_err());
        std::fs::write(&backup,b"previous backup").unwrap();
        s.conn.execute_batch("INSERT INTO bound_place_snapshots VALUES ('x',1,1,'bad');").unwrap();
        assert!(s.export_portable_backup(&backup).is_err());
        assert_eq!(std::fs::read(&backup).unwrap(),b"previous backup");
        s.conn.execute_batch("DELETE FROM bound_place_snapshots; DROP TABLE change_log;").unwrap();
        assert!(s.delete_entry("e").is_err());
        assert_eq!(s.library_revision(),1);
        s.export_portable_backup(&backup).unwrap();
        let restored = V5Store::open_file(&backup).unwrap();
        assert_eq!(restored.library_revision(),1);
        drop(restored);
        drop(s);
        std::fs::remove_file(db).unwrap();
        std::fs::remove_file(backup).unwrap();
    }

    #[test]
    fn failed_receipt_rolls_back_entry_log_and_revision() {
        let mut store = V5Store::open_in_memory().unwrap();
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../contracts/v15/fixtures/legacy-travel-v4.json");
        store.import_legacy_v4_json_readonly(&fixture).unwrap();
        let before = store.list_entries("legacy:travel_city").unwrap();
        let mut edit = before[0].clone();
        edit.revision += 1;
        edit.values.insert("f_title".into(), serde_json::json!("must roll back"));
        let rev = store.library_revision();
        let count = |s: &V5Store| -> i64 {
            s.conn.query_row("SELECT count(*) FROM change_log", [], |r| r.get(0)).unwrap()
        };
        let logs = count(&store);
        store.conn.execute_batch(
            "CREATE TRIGGER reject_receipt BEFORE INSERT ON request_receipts
             BEGIN SELECT RAISE(ABORT, 'receipt rejected'); END;"
        ).unwrap();
        let err = store.commit_entry(&edit, Some(("test", "digest", "{}", rev + 1))).unwrap_err();
        assert!(format!("{err:?}").contains("receipt rejected"));
        assert_eq!(store.library_revision(), rev);
        assert_eq!(count(&store), logs);
        let after = store.list_entries("legacy:travel_city").unwrap();
        assert_eq!(before[0].values, after[0].values);
        assert_eq!(before[0].revision, after[0].revision);
    }

    #[test]
    fn wal_reset_version_gate_logic() {
        assert!(!is_sqlite_wal_reset_patched("3.49.1"));
        assert!(!is_sqlite_wal_reset_patched("3.51.2"));
        assert!(is_sqlite_wal_reset_patched("3.51.3"));
        assert!(is_sqlite_wal_reset_patched("3.53.3"));
        assert!(is_sqlite_wal_reset_patched("3.44.6"));
        assert!(is_sqlite_wal_reset_patched("3.50.7"));
    }

    #[test]
    fn opens_v5_wal_full_reopens_and_sanitizes_portable_backup() {
        let db_path = temp_db_path("persist");
        let backup_path = temp_db_path("portable_backup");

        {
            let mut store = V5Store::open_file(&db_path).unwrap();
            let audit = store.runtime_audit();
            assert!(audit.wal_reset_fix_verified, "bundled sqlite must be patched: {:?}", audit);
            assert!(audit.journal_mode.eq_ignore_ascii_case("wal"));
            assert!(audit.synchronous_level >= 2);
            assert_eq!(audit.foreign_keys, 1);

            store
                .upsert_layer(&LayerDef {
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

            // Bulk import 250 entries in 100-row chunks with foreground yield hook
            let entries: Vec<EntryRecord> = (0..250)
                .map(|i| EntryRecord {
                    entry_id: format!("rec-{i:04}"),
                    layer_id: "custom:architecture".into(),
                    entity_id: None,
                    revision: 1,
                    values: BTreeMap::from([("f_title".into(), serde_json::json!(format!("Building {i}")))]),
                })
                .collect();
            let metrics = store.bulk_import_entries(&entries, 100, |_| true).unwrap();
            assert_eq!(metrics.total_entries, 250);
            assert_eq!(metrics.committed_batches, 3);
            assert_eq!(metrics.foreground_yields, 3);

            // Insert non-portable restricted L1 snapshot
            store
                .put_l1_snapshot(
                    &BoundPlaceSnapshot {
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
                        address: None,
                    },
                    false,
                )
                .unwrap();
            assert_eq!(store.count_l1_snapshots(), 1);

            store.export_portable_backup(&backup_path).unwrap();
        }

        // Reopen original v5 DB: entries + L1 snapshot persisted
        {
            let reopened = V5Store::open_file(&db_path).unwrap();
            assert_eq!(reopened.list_entries("custom:architecture").unwrap().len(), 250);
            assert_eq!(reopened.count_l1_snapshots(), 1);
        }

        // Open portable backup: entries intact, non-portable L1 snapshot stripped!
        {
            let backup = V5Store::open_file(&backup_path).unwrap();
            assert_eq!(backup.list_entries("custom:architecture").unwrap().len(), 250);
            assert_eq!(backup.count_l1_snapshots(), 0);
        }

        let _ = std::fs::remove_file(&db_path);
        let _ = std::fs::remove_file(db_path.with_extension("db-wal"));
        let _ = std::fs::remove_file(db_path.with_extension("db-shm"));
        let _ = std::fs::remove_file(&backup_path);
    }

    #[test]
    fn imports_v4_fixture_strictly_readonly() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../contracts/v15/fixtures/legacy-travel-v4.json");
        let mut store = V5Store::open_in_memory().unwrap();
        let report = store.import_legacy_v4_json_readonly(&fixture).unwrap();
        assert!(report.source_unmodified);
        assert_eq!(report.imported_cities, 2);
        assert_eq!(report.imported_visits, 1);
        assert_eq!(report.imported_placeless_media, 1);
        assert_eq!(report.auto_matched_public_places, 0);
        assert_eq!(store.list_entries("legacy:travel_city").unwrap().len(), 2);
    }

    #[test]
    fn rejects_legacy_v4_sqlite_open_without_mutating_bytes() {
        let v4_path = temp_db_path("legacy_v4_guard");
        {
            let conn = Connection::open(&v4_path).unwrap();
            conn.execute_batch(
                "PRAGMA journal_mode = DELETE;
                 PRAGMA user_version = 4;
                 CREATE TABLE legacy_cities (id TEXT PRIMARY KEY);",
            )
            .unwrap();
        }
        let before = std::fs::read(&v4_path).unwrap();
        let err = V5Store::open_file(&v4_path).unwrap_err();
        assert!(matches!(err, DomainError::InvalidRequest { .. }), "unexpected err: {err:?}");
        let after = std::fs::read(&v4_path).unwrap();
        assert_eq!(before, after, "rejected v4 open must not modify a single byte (M2)");
        let _ = std::fs::remove_file(&v4_path);
    }
}
