//! A running ACP agent: newline-delimited JSON-RPC 2.0 over its stdin and
//! stdout. Sinew sends requests (`initialize`, `session/prompt`…) and
//! notifications (`session/cancel`); the agent sends notifications
//! (`session/update`) and its own requests (`session/request_permission`).

use std::collections::{HashMap, VecDeque};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use serde_json::{json, Value};
use sinew_core::{AppError, Result};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot, Mutex};

/// Last lines of stderr kept for error messages.
const STDERR_TAIL_LINES: usize = 30;

type Reply = std::result::Result<Value, String>;
type Pending = Arc<StdMutex<HashMap<u64, oneshot::Sender<Reply>>>>;

/// A message the agent sent that is not the answer to one of Sinew's
/// requests.
#[derive(Debug, Clone)]
pub enum Incoming {
    Notification {
        method: String,
        params: Value,
    },
    Request {
        id: Value,
        method: String,
        params: Value,
    },
}

/// Writes to the agent. Cheap to clone.
#[derive(Clone)]
pub struct AcpSender {
    stdin: mpsc::UnboundedSender<String>,
    pending: Pending,
    next_id: Arc<AtomicU64>,
    name: Arc<str>,
}

impl AcpSender {
    fn send(&self, message: &Value) {
        let _ = self.stdin.send(message.to_string());
    }

    pub fn notify(&self, method: &str, params: Value) {
        self.send(&json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    pub fn respond(&self, id: &Value, result: Value) {
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }

    pub fn respond_error(&self, id: &Value, code: i64, message: &str) {
        self.send(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message },
        }));
    }

    /// Sends a request and waits for its answer; `timeout` `None` waits as
    /// long as the agent runs (a prompt turn can take hours).
    pub async fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Option<Duration>,
    ) -> Result<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        if let Ok(mut pending) = self.pending.lock() {
            pending.insert(id, sender);
        }
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        let outcome = match timeout {
            Some(timeout) => tokio::time::timeout(timeout, receiver).await.ok(),
            None => Some(receiver.await),
        };
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&id);
        }
        let name = &self.name;
        match outcome {
            Some(Ok(Ok(result))) => Ok(result),
            Some(Ok(Err(error))) => Err(AppError::Provider(format!("{name}: {error}"))),
            Some(Err(_)) => Err(AppError::Provider(format!("{name} exited"))),
            None => Err(AppError::Provider(format!(
                "{name} did not answer {method} in time"
            ))),
        }
    }
}

pub struct AcpProcess {
    child: Mutex<Option<Child>>,
    sender: AcpSender,
    incoming: Mutex<mpsc::UnboundedReceiver<Incoming>>,
    stderr: Arc<StdMutex<VecDeque<String>>>,
    exited: Arc<AtomicBool>,
}

impl AcpProcess {
    /// Starts `command` with piped stdio. `name` prefixes error messages.
    pub fn spawn(mut command: Command, name: &str) -> Result<Self> {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command
            .spawn()
            .map_err(|err| AppError::Provider(format!("unable to start {name}: {err}")))?;
        let mut stdin = child.stdin.take().expect("stdin is piped");
        let stdout = child.stdout.take().expect("stdout is piped");
        let stderr_pipe = child.stderr.take().expect("stderr is piped");

        let (stdin_tx, mut stdin_rx) = mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Some(line) = stdin_rx.recv().await {
                if stdin.write_all(line.as_bytes()).await.is_err()
                    || stdin.write_all(b"\n").await.is_err()
                    || stdin.flush().await.is_err()
                {
                    break;
                }
            }
        });

        let pending: Pending = Arc::default();
        let exited = Arc::new(AtomicBool::new(false));
        let (incoming_tx, incoming) = mpsc::unbounded_channel();
        let reader_pending = pending.clone();
        let reader_exited = exited.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(message) = serde_json::from_str::<Value>(line.trim()) else {
                    continue;
                };
                if let Some(incoming) = route(&message, &reader_pending) {
                    let _ = incoming_tx.send(incoming);
                }
            }
            reader_exited.store(true, Ordering::SeqCst);
            // Waiting requests learn the agent is gone.
            if let Ok(mut pending) = reader_pending.lock() {
                pending.clear();
            }
        });

        let stderr: Arc<StdMutex<VecDeque<String>>> = Arc::default();
        let stderr_tail = stderr.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr_pipe).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Ok(mut tail) = stderr_tail.lock() {
                    if tail.len() == STDERR_TAIL_LINES {
                        tail.pop_front();
                    }
                    tail.push_back(line);
                }
            }
        });

        Ok(Self {
            child: Mutex::new(Some(child)),
            sender: AcpSender {
                stdin: stdin_tx,
                pending,
                next_id: Arc::new(AtomicU64::new(1)),
                name: Arc::from(name),
            },
            incoming: Mutex::new(incoming),
            stderr,
            exited,
        })
    }

    pub fn sender(&self) -> AcpSender {
        self.sender.clone()
    }

    /// The agent's messages, for one reader at a time.
    pub fn incoming(&self) -> &Mutex<mpsc::UnboundedReceiver<Incoming>> {
        &self.incoming
    }

    pub fn has_exited(&self) -> bool {
        self.exited.load(Ordering::SeqCst)
    }

    pub fn stderr_tail(&self) -> String {
        self.stderr
            .lock()
            .map(|tail| tail.iter().cloned().collect::<Vec<_>>().join("\n"))
            .unwrap_or_default()
    }

    /// Lets the agent exit on its own (closed stdin), then kills it.
    pub async fn shutdown(&self, grace: Duration) {
        let Some(mut child) = self.child.lock().await.take() else {
            return;
        };
        drop(child.stdin.take());
        if tokio::time::timeout(grace, child.wait()).await.is_err() {
            let _ = child.kill().await;
        }
    }
}

/// Settles an answer to one of Sinew's requests, or returns what the agent
/// sent on its own.
fn route(message: &Value, pending: &Pending) -> Option<Incoming> {
    let method = message.get("method").and_then(Value::as_str);
    let id = message.get("id").filter(|id| !id.is_null());
    match (method, id) {
        (Some(method), Some(id)) => Some(Incoming::Request {
            id: id.clone(),
            method: method.to_string(),
            params: message.get("params").cloned().unwrap_or(Value::Null),
        }),
        (Some(method), None) => Some(Incoming::Notification {
            method: method.to_string(),
            params: message.get("params").cloned().unwrap_or(Value::Null),
        }),
        (None, Some(id)) => {
            let waiter = id.as_u64().and_then(|id| {
                pending
                    .lock()
                    .ok()
                    .and_then(|mut pending| pending.remove(&id))
            });
            if let Some(waiter) = waiter {
                let reply = match message.get("error") {
                    Some(error) if !error.is_null() => Err(error_text(error)),
                    _ => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                };
                let _ = waiter.send(reply);
            }
            None
        }
        (None, None) => None,
    }
}

/// `message`, plus the agent's details when it gave some.
fn error_text(error: &Value) -> String {
    let message = error["message"].as_str().unwrap_or("error").to_string();
    let data = &error["data"];
    let detail = data["details"]
        .as_str()
        .or_else(|| data["reason"].as_str())
        .or_else(|| data.as_str());
    match detail {
        Some(detail) if !detail.is_empty() && detail != message => format!("{message}: {detail}"),
        _ => message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_settle_their_request_and_the_rest_is_incoming() {
        let pending: Pending = Arc::default();
        let (sender, mut receiver) = oneshot::channel();
        pending.lock().unwrap().insert(7, sender);

        assert!(route(
            &json!({ "jsonrpc": "2.0", "id": 7, "result": { "ok": true } }),
            &pending
        )
        .is_none());
        assert_eq!(receiver.try_recv().unwrap().unwrap(), json!({ "ok": true }));

        let notification = route(
            &json!({ "jsonrpc": "2.0", "method": "session/update", "params": { "sessionId": "s" } }),
            &pending,
        );
        assert!(
            matches!(notification, Some(Incoming::Notification { method, .. }) if method == "session/update")
        );

        let request = route(
            &json!({ "jsonrpc": "2.0", "id": "a", "method": "session/request_permission", "params": {} }),
            &pending,
        );
        assert!(
            matches!(request, Some(Incoming::Request { method, .. }) if method == "session/request_permission")
        );
    }

    #[test]
    fn errors_carry_the_agent_details() {
        let pending: Pending = Arc::default();
        let (sender, mut receiver) = oneshot::channel();
        pending.lock().unwrap().insert(1, sender);
        route(
            &json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32603, "message": "Internal error", "data": { "details": "no model" } } }),
            &pending,
        );
        assert_eq!(
            receiver.try_recv().unwrap().unwrap_err(),
            "Internal error: no model"
        );
    }
}
