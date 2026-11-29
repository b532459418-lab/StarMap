use std::{
    io::Write,
    process::ChildStdin,
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

pub type ServiceControl = Arc<Mutex<Option<ChildStdin>>>;
pub const REPLY_PREFIX: &str = "STARMAP_WANT_TO_GO_REPLY ";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WantToGoReply {
    request_id: String,
    status: u16,
    body: String,
}

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Operation {
    Add,
    Note,
    Visibility,
    Delete,
}

pub struct WantToGoBridge {
    control: ServiceControl,
    replies: Mutex<mpsc::Receiver<WantToGoReply>>,
}

impl WantToGoBridge {
    pub fn new(control: ServiceControl, replies: mpsc::Receiver<WantToGoReply>) -> Self {
        Self {
            control,
            replies: Mutex::new(replies),
        }
    }

    fn write(
        &self,
        operation: Operation,
        input: Value,
        request_id: &str,
        base_revision: &str,
    ) -> Result<(u16, String), String> {
        // Keep the command and its reply together on the sidecar's single pipe.
        let replies = self
            .replies
            .lock()
            .map_err(|_| "Desktop save reply lock is unavailable")?;
        let message = serde_json::json!({
            "operation": operation,
            "input": input,
            "requestId": request_id,
            "baseRevision": base_revision,
        });
        {
            let mut control = self
                .control
                .lock()
                .map_err(|_| "Desktop service input is unavailable")?;
            let input = control.as_mut().ok_or("Desktop service is closing")?;
            writeln!(input, "{message}").map_err(|error| error.to_string())?;
        }

        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let reply = replies
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .map_err(|error| error.to_string())?;
            // An earlier attempt may have finished after the client stopped waiting.
            if reply.request_id != request_id {
                continue;
            }
            if reply.status == 0 {
                return Err("The local store did not return a save response".into());
            }
            let marker = match operation {
                Operation::Add => "STARMAP_WANT_TO_GO_ADD_STATUS",
                Operation::Note => "STARMAP_NOTE_REPLY_STATUS",
                Operation::Visibility => "STARMAP_WANT_TO_GO_VISIBILITY_STATUS",
                Operation::Delete => "STARMAP_WANT_TO_GO_DELETE_STATUS",
            };
            println!("{marker} {}", reply.status);
            return Ok((reply.status, reply.body));
        }
    }
}

async fn write_to_store(
    state: State<'_, Option<Arc<WantToGoBridge>>>,
    operation: Operation,
    input: Value,
    request_id: String,
    base_revision: String,
) -> Result<(u16, String), String> {
    let bridge = state
        .inner()
        .clone()
        .ok_or("Desktop save bridge is unavailable")?;
    tauri::async_runtime::spawn_blocking(move || {
        bridge.write(operation, input, &request_id, &base_revision)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_want_to_go_note(
    state: State<'_, Option<Arc<WantToGoBridge>>>,
    id: String,
    note: String,
    request_id: String,
    base_revision: String,
) -> Result<(u16, String), String> {
    let input = serde_json::json!({ "id": id, "note": note });
    write_to_store(state, Operation::Note, input, request_id, base_revision).await
}

#[tauri::command]
pub async fn add_want_to_go(
    state: State<'_, Option<Arc<WantToGoBridge>>>,
    input: Value,
    request_id: String,
    base_revision: String,
) -> Result<(u16, String), String> {
    write_to_store(state, Operation::Add, input, request_id, base_revision).await
}

#[tauri::command]
pub async fn set_want_to_go_hidden(
    state: State<'_, Option<Arc<WantToGoBridge>>>,
    id: String,
    hidden: bool,
    request_id: String,
    base_revision: String,
) -> Result<(u16, String), String> {
    let input = serde_json::json!({ "id": id, "hidden": hidden });
    write_to_store(state, Operation::Visibility, input, request_id, base_revision).await
}

#[tauri::command]
pub async fn delete_hidden_want_to_go(
    state: State<'_, Option<Arc<WantToGoBridge>>>,
    ids: Vec<String>,
    request_id: String,
    base_revision: String,
) -> Result<(u16, String), String> {
    let input = serde_json::json!({ "ids": ids });
    write_to_store(state, Operation::Delete, input, request_id, base_revision).await
}
