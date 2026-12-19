use super::workspace::storage_error;
use super::*;
use rusqlite::types::Value;
use std::fs;

struct Pending(std::path::PathBuf);
impl Drop for Pending {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

impl V5Store {
    pub fn snapshot_current(&self, snap: &BoundPlaceSnapshot) -> bool {
        use starmap_domain::OfflineSnapshotStatus::*;
        matches!(snap.status, Ready | Partial)
            && snap.expires_at.as_ref().is_none_or(|expiry| {
                self.conn
                    .query_row(
                        "SELECT COALESCE(julianday(?1) > julianday('now'),0)",
                        [expiry],
                        |row| row.get(0),
                    )
                    .unwrap_or(false)
            })
    }

    /// Write only portable rows to a new file. Publish only a closed, verified snapshot.
    pub fn export_portable_backup(&self, target: &Path) -> Result<(), DomainError> {
        let parent = target
            .parent()
            .ok_or_else(|| storage_error("invalid backup path"))?;
        let dir = if parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            parent
        };
        if let Some(path) = self.conn.path().filter(|p| !p.is_empty()) {
            let source = fs::canonicalize(path).map_err(storage_error)?;
            let dest = fs::canonicalize(dir).map_err(storage_error)?.join(
                target
                    .file_name()
                    .ok_or_else(|| storage_error("invalid destination"))?,
            );
            let dest = dest.to_string_lossy().to_lowercase();
            let source = source.to_string_lossy().to_lowercase();
            if ["", "-wal", "-shm", "-journal"]
                .iter()
                .any(|s| dest == format!("{source}{s}"))
            {
                return Err(storage_error("cannot replace live library"));
            }
        }
        if fs::symlink_metadata(target).is_ok_and(|s| !s.is_file())
            || ["-wal", "-shm", "-journal"].iter().any(|suffix| {
                let mut file = target.as_os_str().to_owned();
                file.push(suffix);
                Path::new(&file).exists()
            })
        {
            return Err(storage_error("destination is not an idle file"));
        }
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(storage_error)?
            .as_nanos();
        let path = dir.join(format!(".starmap-{}-{stamp}.partial", std::process::id()));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options.open(&path).map_err(storage_error)?;
        let tmp = Pending(path);
        {
            let source = self.conn.unchecked_transaction().map_err(storage_error)?;
            let mut out = Self::open_file(&tmp.0)?;
            out.conn
                .pragma_update(None, "journal_mode", "DELETE")
                .map_err(storage_error)?;
            let dest = out.conn.transaction().map_err(storage_error)?;
            for (table,columns,filter) in [
                ("meta",2,"key IN ('library_revision','restriction_epoch')"),
                ("layers",3,"1"), ("map_documents",2,"1"), ("entities",2,"1"), ("entries",5,"1"),
                ("place_bindings",6,"1"), ("request_receipts",3,"1"),
                ("bound_place_snapshots",4,"portable=1 AND restriction_epoch >= coalesce((SELECT CAST(value AS INTEGER) FROM meta WHERE key='restriction_epoch'),1)"),
            ] {
                let mut select = source.prepare(&format!("SELECT * FROM {table} WHERE {filter}")).map_err(storage_error)?;
                let mut rows = select.query([]).map_err(storage_error)?;
                let params = vec!["?";columns].join(",");
                let mut write = dest.prepare(&format!("INSERT OR REPLACE INTO {table} VALUES ({params})")).map_err(storage_error)?;
                while let Some(row) = rows.next().map_err(storage_error)? {
                    let mut cells = (0..columns).map(|i|row.get::<_,Value>(i)).collect::<Result<Vec<_>,_>>().map_err(storage_error)?;
                    if table == "bound_place_snapshots" {
                        let Value::Text(raw) = &cells[3] else {return Err(storage_error("invalid snapshot"))};
                        let mut snap: BoundPlaceSnapshot = serde_json::from_str(raw).map_err(storage_error)?;
                        use starmap_domain::OfflineSnapshotStatus::*;
                        if !matches!(snap.status, Ready|Partial) || !self.snapshot_current(&snap) {continue;}
                        if !snap.field_mask.iter().any(|s|s=="names"){snap.names.clear();}
                        let projection = snap.project_offline(self.restriction_epoch(), &[]);
                        snap.category = projection.category;
                        snap.point = projection.point;
                        snap.address = projection.address;
                        cells[3] = Value::Text(serde_json::to_string(&snap).map_err(storage_error)?);
                    }
                    write.execute(rusqlite::params_from_iter(cells)).map_err(storage_error)?;
                }
            }
            dest.commit().map_err(storage_error)?;
            let status: String = out
                .conn
                .query_row("PRAGMA integrity_check", [], |r| r.get(0))
                .map_err(storage_error)?;
            if status != "ok"
                || out
                    .conn
                    .prepare("PRAGMA foreign_key_check")
                    .map_err(storage_error)?
                    .exists([])
                    .map_err(storage_error)?
            {
                return Err(storage_error("backup validation failed"));
            }
            out.conn.close().map_err(|(_, e)| storage_error(e))?;
        }
        fs::OpenOptions::new()
            .write(true)
            .open(&tmp.0)
            .and_then(|f| f.sync_all())
            .map_err(storage_error)?;
        fs::rename(&tmp.0, target).map_err(storage_error)?;
        #[cfg(unix)]
        fs::File::open(dir)
            .and_then(|d| d.sync_all())
            .map_err(storage_error)?;
        Ok(())
    }
}
