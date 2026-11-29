//! Agent turns with Unharnessed, over the Agent Client Protocol.
//!
//! Sinew starts the user's own `unharnessed --mode acp` (natively or in WSL)
//! and the agent runs the whole turn with its own loop, Python kernel,
//! goals, compaction and sign-ins. Sinew renders its `session/update`
//! stream as the usual chat, thinking and tool cards.
//!
//! One agent process holds one session, and its kernel keeps its variables
//! and background commands between cells, so the process stays alive
//! between turns of a conversation (stopped after a long idle, like the
//! agent's own panel does). The saved session is kept on the turn's last
//! assistant message, so a conversation reopened after Sinew restarted
//! resumes it (`--resume`), kernel variables included.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use sinew_acp::{AcpProcess, AcpSender, Incoming, Launch};
use sinew_anthropic::render_transcript;
use sinew_core::{ChatMessage, Part, Role, Usage};
use tokio::sync::{mpsc, oneshot, Mutex};

use crate::McpServerConfig;

use super::cancel::EngineCommand;
use super::context::{AgentMode, TurnContext, TurnOutput};
use super::events::{send_event, AgentEvent, AgentEventScope};

pub(super) const PROVIDER: &str = sinew_acp::PROVIDER_ID;
const NAME: &str = "Unharnessed";
/// Key of the session record in a part's `meta`.
const SESSION_META: &str = "unharnessed";
/// Card name for a cell of the agent's Python kernel.
const PYTHON_TOOL: &str = "python";
/// An idle agent is stopped after this long; its kernel's variables are
/// saved and come back on the next turn.
const IDLE_LIMIT: Duration = Duration::from_secs(90 * 60);
/// Starting the agent includes starting its Python kernel.
const START_TIMEOUT: Duration = Duration::from_secs(120);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a cancelled turn may take to wind down before the agent is
/// stopped.
const INTERRUPT_GRACE: Duration = Duration::from_secs(10);
/// Longest earlier conversation replayed into a new session.
const TRANSCRIPT_LIMIT: usize = 400_000;

/// A running agent and the session it holds.
struct LiveSession {
    process: Arc<AcpProcess>,
    /// The id ACP requests name (`session/prompt`, `session/cancel`…).
    acp_id: String,
    /// The saved session's id, which `--resume` and `session/load` take.
    session_id: String,
    /// The saved session file, for `--resume`.
    path: Option<String>,
    root: PathBuf,
    config: ConfigState,
    last_used: Instant,
    /// The MCP servers the session opened with (tokens included).
    mcp_fingerprint: String,
}

/// The agent's model and effort pickers, as last published.
#[derive(Default, Clone)]
struct ConfigState {
    model: Option<String>,
    thought_level: Option<String>,
    thought_levels: Vec<String>,
}

impl ConfigState {
    fn update(&mut self, options: &Value) {
        let Some(options) = options.as_array() else {
            return;
        };
        let mut levels = None;
        for option in options {
            match option["id"].as_str() {
                Some("model") => self.model = option["currentValue"].as_str().map(str::to_string),
                Some("thought_level") => {
                    self.thought_level = option["currentValue"].as_str().map(str::to_string);
                    levels = Some(
                        option["options"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|level| level["value"].as_str().map(str::to_string))
                            .collect(),
                    );
                }
                _ => {}
            }
        }
        // A model without effort levels publishes no `thought_level`.
        self.thought_levels = levels.unwrap_or_default();
        if self.thought_levels.is_empty() {
            self.thought_level = None;
        }
    }
}

fn sessions() -> &'static Mutex<HashMap<String, LiveSession>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, LiveSession>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Stops the agents idle for too long.
async fn stop_idle_sessions() {
    let idle: Vec<LiveSession> = {
        let mut sessions = sessions().lock().await;
        let keys: Vec<String> = sessions
            .iter()
            .filter(|(_, live)| live.last_used.elapsed() > IDLE_LIMIT || live.process.has_exited())
            .map(|(key, _)| key.clone())
            .collect();
        keys.into_iter()
            .filter_map(|key| sessions.remove(&key))
            .collect()
    };
    for live in idle {
        tokio::spawn(async move { live.process.shutdown(Duration::from_secs(10)).await });
    }
}

/// Where the previous Unharnessed session left off.
#[derive(Debug, Clone, PartialEq)]
struct SessionRecord {
    session_id: String,
    path: Option<String>,
    conversation: Option<String>,
}

pub(super) async fn run_unharnessed_turn(ctx: TurnContext) -> TurnOutput {
    let TurnContext {
        model,
        cache_key,
        mode,
        system_prompt,
        history,
        todo_list,
        goal_workflow,
        bash,
        mcp,
        question,
        tool_settings,
        event_scope,
        event_tx,
        cancel,
        mut cmd_rx,
        ..
    } = ctx;
    let scope = event_scope.as_ref();
    send_event(&event_tx, scope, AgentEvent::TurnStarted);
    let started = Instant::now();
    stop_idle_sessions().await;
    let root = bash.workspace_root().to_path_buf();
    let mut output = TurnOutput {
        history,
        todo_list,
        goal_workflow,
        interrupted: false,
        compacted: false,
    };

    // A forked conversation starts its own session instead of continuing
    // the original's.
    let (record, prompt_start) = resume_point(&output.history);
    let record =
        record.filter(|record| record.conversation.is_none() || record.conversation == cache_key);
    let servers = mcp.enabled_servers();

    let opened = open_session(
        cache_key.as_deref(),
        record.as_ref(),
        &root,
        &model.name,
        &servers,
        &event_tx,
        scope,
    )
    .await;
    let (mut live, resumed) = match opened {
        Ok(opened) => opened,
        Err(message) => {
            send_event(&event_tx, scope, AgentEvent::Error { message });
            return finish(output, &event_tx, scope, started);
        }
    };

    if let Err(err) = apply_model(&mut live, &model).await {
        send_event(
            &event_tx,
            scope,
            AgentEvent::Error {
                message: format!("Unharnessed could not switch to {}: {err}", model.name),
            },
        );
    }

    let replay_before = (!resumed).then_some(prompt_start);
    let mut prompt = Vec::new();
    if mode == AgentMode::Plan {
        prompt.push(json!({
            "type": "text",
            "text": super::mode::plan_mode_prompt_for_text_agent(tool_settings.plan_mode_prompt()),
        }));
    }
    if let Some(reminder) = tagged_block(&system_prompt, "plan_implementation_turn") {
        prompt.push(json!({ "type": "text", "text": reminder }));
    }
    prompt.extend(prompt_blocks(&output.history, replay_before, prompt_start));

    let sender = live.process.sender();
    let session_id = live.acp_id.clone();
    let mut turn = Turn {
        event_tx: event_tx.clone(),
        scope: event_scope.clone(),
        model: model.clone(),
        history_start: output.history.len(),
        current: Vec::new(),
        open: None,
        tools: HashMap::new(),
        failed: false,
        hide_questions: mode == AgentMode::Plan && question.is_some(),
        shown: 0,
    };
    let process = live.process.clone();
    let mut interrupted = false;
    let mut answered;
    let mut repaired = false;
    // One prompt, then one more after each questions block the user answers.
    loop {
        let (prompt_tx, mut prompt_rx) = oneshot::channel();
        {
            let sender = sender.clone();
            let params = json!({ "sessionId": session_id, "prompt": std::mem::take(&mut prompt) });
            tokio::spawn(async move {
                let _ = prompt_tx.send(sender.request("session/prompt", params, None).await);
            });
        }
        let mut deadline: Option<tokio::time::Instant> = None;
        let mut finished = None;
        {
            let mut incoming = process.incoming().lock().await;
            loop {
                tokio::select! {
                    biased;
                    command = cmd_rx.recv(), if !interrupted => {
                        if matches!(command, Some(EngineCommand::Cancel)) {
                            interrupted = true;
                            deadline = Some(tokio::time::Instant::now() + INTERRUPT_GRACE);
                            sender.notify("session/cancel", json!({ "sessionId": session_id }));
                        }
                    }
                    _ = sleep_until(deadline) => break,
                    result = &mut prompt_rx => {
                        // Updates sent before the answer are already queued.
                        while let Ok(message) = incoming.try_recv() {
                            turn.on_incoming(message, &sender, &mut output.history, &mut live.config);
                        }
                        finished = Some(result.unwrap_or_else(|_| {
                            Err(sinew_core::AppError::Provider("Unharnessed exited".into()))
                        }));
                        break;
                    }
                    message = incoming.recv() => {
                        let Some(message) = message else {
                            // The agent exited: the prompt request fails with it.
                            let result = (&mut prompt_rx).await.unwrap_or_else(|_| {
                                Err(sinew_core::AppError::Provider("Unharnessed exited".into()))
                            });
                            finished = Some(result);
                            break;
                        };
                        turn.on_incoming(message, &sender, &mut output.history, &mut live.config);
                    }
                }
            }
        }

        turn.close_open();
        answered = finished.is_some();
        let ended = matches!(
            &finished,
            Some(Ok(result)) if matches!(result["stopReason"].as_str(), None | Some("end_turn"))
        );
        match finished {
            Some(Ok(result)) => match result["stopReason"].as_str() {
                Some("cancelled") => interrupted = true,
                Some("refusal") => turn.error("The model refused to answer.".into()),
                Some("max_tokens") => {
                    turn.error("The answer was cut at the model's output limit.".into())
                }
                Some("max_turn_requests") => turn.error(
                    "Unharnessed stopped after its limit of model requests for one turn.".into(),
                ),
                _ => {}
            },
            Some(Err(err)) if !interrupted => {
                let detail = process.stderr_tail();
                turn.error(if process.has_exited() && !detail.trim().is_empty() {
                    format!("{err}\n{detail}")
                } else {
                    err.to_string()
                });
            }
            // Cancelled: the agent did not wind down in time, or its answer
            // was an error caused by the cancel.
            _ => {}
        }
        turn.flush(&mut output.history);

        let Some(question) = question
            .as_deref()
            .filter(|_| ended && turn.hide_questions && !interrupted)
        else {
            break;
        };
        let start = turn.history_start.min(output.history.len());
        let Some(asked) = find_questions(&output.history[start..]) else {
            break;
        };
        match asked.parsed.clone() {
            Ok(input) => {
                asked.strip(&mut output.history[start..]);
                match ask(&turn, question, &cancel, input, &mut output.history).await {
                    Some(answers) => prompt.push(json!({ "type": "text", "text": answers })),
                    None => {
                        // Stop dismisses the card too.
                        if matches!(cmd_rx.try_recv(), Ok(EngineCommand::Cancel)) {
                            interrupted = true;
                        }
                        break;
                    }
                }
            }
            // The model gets one chance to fix its block; after that, its
            // questions stay as it wrote them.
            Err(reason) if !repaired => {
                repaired = true;
                asked.strip(&mut output.history[start..]);
                prompt.push(json!({
                    "type": "text",
                    "text": format!(
                        "Sinew could not show your questions block: {reason}. Send it again, valid, every question with 2 to 4 options. Do not repeat the rest of your reply."
                    ),
                }));
            }
            Err(_) => break,
        }
    }
    if mode == AgentMode::Plan {
        let start = turn.history_start.min(output.history.len());
        mark_plan(&mut output.history[start..]);
    }
    let record = SessionRecord {
        session_id: live.session_id.clone(),
        path: live.path.clone(),
        conversation: cache_key.clone(),
    };
    record_session(&mut output.history, turn.history_start, &record);

    // Keep the agent for the next turn, unless it is gone or stuck.
    let keep = !process.has_exited() && (answered || !interrupted);
    match cache_key.filter(|_| keep) {
        Some(key) => {
            live.last_used = Instant::now();
            sessions().lock().await.insert(key, live);
        }
        None => process.shutdown(Duration::from_secs(10)).await,
    }
    output.interrupted = interrupted;
    if interrupted {
        send_event(&event_tx, scope, AgentEvent::Interrupted);
    }
    finish(output, &event_tx, scope, started)
}

async fn sleep_until(deadline: Option<tokio::time::Instant>) {
    match deadline {
        Some(deadline) => tokio::time::sleep_until(deadline).await,
        None => std::future::pending().await,
    }
}

fn finish(
    mut output: TurnOutput,
    event_tx: &mpsc::UnboundedSender<AgentEvent>,
    scope: Option<&AgentEventScope>,
    started: Instant,
) -> TurnOutput {
    send_event(
        event_tx,
        scope,
        AgentEvent::TurnFinished {
            duration_ms: Some(started.elapsed().as_millis() as i64),
        },
    );
    output.todo_list.normalize();
    output
}

/// `<tag>…</tag>` out of a prompt, tags included.
fn tagged_block(prompt: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = prompt.find(&open)?;
    let end = prompt[start..].find(&close)? + start + close.len();
    Some(prompt[start..end].to_string())
}

/// The live agent for this conversation, or a new one: resuming the
/// recorded session when there is one. `true` when the session already
/// holds the conversation (live or resumed).
async fn open_session(
    key: Option<&str>,
    record: Option<&SessionRecord>,
    root: &Path,
    model: &str,
    servers: &[McpServerConfig],
    event_tx: &mpsc::UnboundedSender<AgentEvent>,
    scope: Option<&AgentEventScope>,
) -> Result<(LiveSession, bool), String> {
    let launch = sinew_acp::launch_for(Some(root)).await.ok_or_else(|| {
        "Unharnessed is not installed. Install it (https://unharnessed.dev), sign in to a provider with `unharnessed`, then pick an Unharnessed model again.".to_string()
    })?;
    let cwd = sinew_acp::agent_cwd(&launch, root);
    let servers = with_fresh_sign_ins(servers).await;
    let mcp_servers = acp_mcp_servers(&servers, &launch);
    let mcp_fingerprint = Value::Array(mcp_servers.clone()).to_string();

    if let Some(key) = key {
        let existing = sessions().lock().await.remove(key);
        if let Some(live) = existing {
            // A renewed sign-in or a changed server list restarts the agent
            // on the same saved session: MCP servers are fixed when a
            // session opens.
            let current = record.is_some_and(|record| record.session_id == live.session_id)
                && live.root == root
                && live.mcp_fingerprint == mcp_fingerprint
                && !live.process.has_exited();
            if current {
                // What the agent sent between turns (a background command
                // that ended) belongs to no turn Sinew shows.
                let mut incoming = live.process.incoming().lock().await;
                while incoming.try_recv().is_ok() {}
                drop(incoming);
                return Ok((live, true));
            }
            tokio::spawn(async move { live.process.shutdown(Duration::from_secs(10)).await });
        }
    }

    let started = |mut live: LiveSession, servers: &[Value]| {
        live.mcp_fingerprint = Value::Array(servers.to_vec()).to_string();
        live
    };
    if let Some(record) = record.filter(|record| record.path.is_some()) {
        match start_session(&launch, root, &cwd, model, Some(record), &mcp_servers).await {
            Ok(live) => return Ok((started(live, &mcp_servers), true)),
            Err(err) => tracing::warn!("unable to resume the Unharnessed session: {err}"),
        }
    }
    match start_session(&launch, root, &cwd, model, None, &mcp_servers).await {
        Ok(live) => Ok((started(live, &mcp_servers), false)),
        Err(err) if !mcp_servers.is_empty() => {
            // A server the agent refuses must not block the conversation.
            // The fingerprint stays that of the refused list, so the next
            // turn does not restart the agent to be refused again.
            let mut live = start_session(&launch, root, &cwd, model, None, &[]).await?;
            live.mcp_fingerprint = mcp_fingerprint;
            send_event(
                event_tx,
                scope,
                AgentEvent::Error {
                    message: format!("Unharnessed refused your MCP servers, so this conversation runs without them: {err}"),
                },
            );
            Ok((live, false))
        }
        Err(err) => Err(err),
    }
}

/// Starts the agent and opens a session: a new one, or `record` loaded.
async fn start_session(
    launch: &Launch,
    root: &Path,
    cwd: &str,
    model: &str,
    record: Option<&SessionRecord>,
    mcp_servers: &[Value],
) -> Result<LiveSession, String> {
    let mut args = vec!["--mode".to_string(), "acp".to_string()];
    if let Some(path) = record.and_then(|record| record.path.as_ref()) {
        args.extend(["--resume".into(), path.clone()]);
    }
    if let Some((provider, id)) = sinew_acp::split_model(model) {
        args.extend([
            "--provider".into(),
            provider.into(),
            "--model".into(),
            id.into(),
        ]);
    }
    let process = AcpProcess::spawn(sinew_acp::command(launch, Some(root), &args), NAME)
        .map_err(|err| err.to_string())?;
    let process = Arc::new(process);
    let sender = process.sender();
    let fail = |err: sinew_core::AppError, process: &AcpProcess| {
        let detail = process.stderr_tail();
        if detail.trim().is_empty() {
            err.to_string()
        } else {
            format!("{err}\n{detail}")
        }
    };
    if let Err(err) = sender
        .request(
            "initialize",
            sinew_acp::initialize_params(),
            Some(START_TIMEOUT),
        )
        .await
    {
        let message = fail(err, &process);
        process.shutdown(Duration::from_secs(2)).await;
        return Err(message);
    }
    let (method, mut params) = match record {
        Some(record) => ("session/load", json!({ "sessionId": record.session_id })),
        None => ("session/new", json!({})),
    };
    params["cwd"] = json!(cwd);
    params["mcpServers"] = json!(mcp_servers);
    let opened = sender.request(method, params, Some(START_TIMEOUT)).await;
    let session = match opened {
        Ok(session) => session,
        Err(err) => {
            let message = fail(err, &process);
            process.shutdown(Duration::from_secs(2)).await;
            return Err(message);
        }
    };
    let mut config = ConfigState::default();
    config.update(&session["configOptions"]);
    {
        // A loaded session replays its conversation first: Sinew already
        // shows it.
        let mut incoming = process.incoming().lock().await;
        while let Ok(message) = incoming.try_recv() {
            if let Incoming::Notification { params, .. } = &message {
                let update = &params["update"];
                if update["sessionUpdate"].as_str() == Some("config_option_update") {
                    config.update(&update["configOptions"]);
                }
            }
        }
    }
    let saved = &session["_meta"]["unharnessed"]["saved"];
    let session_id = session["sessionId"]
        .as_str()
        .or_else(|| record.map(|record| record.session_id.as_str()))
        .unwrap_or_default()
        .to_string();
    Ok(LiveSession {
        process,
        path: saved["path"]
            .as_str()
            .map(str::to_string)
            .or_else(|| record.and_then(|record| record.path.clone())),
        // The saved id is what `--resume` and `session/load` take.
        session_id: saved["sessionId"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| session_id.clone()),
        acp_id: session_id,
        mcp_fingerprint: String::new(),
        root: root.to_path_buf(),
        config,
        last_used: Instant::now(),
    })
}

/// Selects `model` and its effort in the agent's pickers when they differ.
async fn apply_model(
    live: &mut LiveSession,
    model: &sinew_core::ModelRef,
) -> sinew_core::Result<()> {
    let sender = live.process.sender();
    if let Some(value) = sinew_acp::model_value(&model.name) {
        if live.config.model.as_deref() != Some(value.as_str()) {
            let answer = set_config(&sender, &live.acp_id, "model", &value).await?;
            live.config.update(&answer["configOptions"]);
            live.config.model.get_or_insert(value);
        }
    }
    if let Some(level) = sinew_acp::thinking_level(model.effort) {
        let supported = live
            .config
            .thought_levels
            .iter()
            .any(|known| known == level);
        if supported && live.config.thought_level.as_deref() != Some(level) {
            let answer = set_config(&sender, &live.acp_id, "thought_level", level).await?;
            live.config.update(&answer["configOptions"]);
            live.config.thought_level = Some(level.to_string());
        }
    }
    Ok(())
}

async fn set_config(
    sender: &AcpSender,
    session_id: &str,
    id: &str,
    value: &str,
) -> sinew_core::Result<Value> {
    sender
        .request(
            "session/set_config_option",
            json!({ "sessionId": session_id, "configId": id, "value": value }),
            Some(REQUEST_TIMEOUT),
        )
        .await
}

/// Servers signed in with OAuth in Sinew keep an access token in their
/// `Authorization` header that may have expired: Sinew renews it when the
/// server refuses it, the agent cannot. Each such server gets a current
/// token (refreshed if it is about to expire) before the agent starts.
async fn with_fresh_sign_ins(servers: &[McpServerConfig]) -> Vec<McpServerConfig> {
    let mut out = Vec::with_capacity(servers.len());
    for server in servers {
        let mut server = server.clone();
        if server.transport == crate::McpTransport::Http {
            match crate::mcp_oauth::fresh_access_token(&server.id).await {
                Ok(Some(token)) => {
                    server
                        .headers
                        .retain(|header| !header.key.trim().eq_ignore_ascii_case("authorization"));
                    server.headers.push(crate::mcp::McpEnvVar {
                        key: "Authorization".into(),
                        value: format!("Bearer {token}"),
                    });
                }
                Ok(None) => {}
                Err(err) => {
                    tracing::warn!(server = %server.name, error = %err, "MCP sign-in could not be renewed for Unharnessed");
                }
            }
        }
        out.push(server);
    }
    out
}

/// Sinew's MCP servers in ACP's shape, for the agent to run itself. Legacy
/// SSE servers are left out.
/// In WSL, a native Windows program keeps running on Windows, through WSL's
/// interop.
fn acp_mcp_servers(servers: &[McpServerConfig], launch: &Launch) -> Vec<Value> {
    let mut names: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for server in servers {
        let name = unique_server_name(&server.name, &names);
        let entry = match server.transport {
            crate::McpTransport::Stdio if !server.command.trim().is_empty() => {
                let (program, args) = split_command_line(server.command.trim(), &server.args);
                let command = match launch {
                    Launch::Wsl => wsl_program(&program),
                    Launch::Native(_) => program,
                };
                let env: Vec<Value> = server
                    .env
                    .iter()
                    .filter(|var| {
                        !var.key.trim().is_empty() && !var.key.eq_ignore_ascii_case("path")
                    })
                    .map(|var| json!({ "name": var.key.trim(), "value": var.value }))
                    .collect();
                json!({ "name": name, "command": command, "args": args, "env": env })
            }
            crate::McpTransport::Http => {
                let Some(url) = server.url.as_deref().filter(|url| !url.trim().is_empty()) else {
                    continue;
                };
                let headers: Vec<Value> = server
                    .headers
                    .iter()
                    .filter(|header| !header.key.trim().is_empty())
                    .map(|header| json!({ "name": header.key.trim(), "value": header.value }))
                    .collect();
                json!({ "type": "http", "name": name, "url": url.trim(), "headers": headers })
            }
            _ => continue,
        };
        names.push(name);
        out.push(entry);
    }
    out
}

/// A server name the agent accepts (`[A-Za-z0-9][A-Za-z0-9_-]{0,47}`),
/// unique among `taken`.
fn unique_server_name(name: &str, taken: &[String]) -> String {
    let mut base: String = name
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_start_matches(['-', '_'])
        .chars()
        .take(40)
        .collect();
    if base.is_empty() {
        base = "server".into();
    }
    let mut candidate = base.clone();
    let mut n = 2;
    while taken.contains(&candidate) {
        candidate = format!("{base}-{n}");
        n += 1;
    }
    candidate
}

/// A whole command line typed in the command field (`npx -y pkg`), with no
/// arguments of its own, is split into the program and its arguments. A
/// path to a program (which may hold spaces) is kept whole.
fn split_command_line(command: &str, args: &[String]) -> (String, Vec<String>) {
    let looks_like_path = command.contains('\\') || command.contains('/');
    if !args.is_empty() || looks_like_path || !command.contains(char::is_whitespace) {
        return (command.to_string(), args.to_vec());
    }
    let mut words = command.split_whitespace().map(str::to_string);
    let program = words.next().unwrap_or_default();
    (program, words.collect())
}

/// `C:\Program Files\nodejs\node.exe` → `/mnt/c/Program Files/nodejs/node.exe`;
/// anything else is looked up on WSL's `PATH`.
fn wsl_program(command: &str) -> String {
    let bytes = command.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/')
    {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        return format!("/mnt/{drive}/{}", command[3..].replace('\\', "/"));
    }
    command.to_string()
}

/// The session to resume, and where the new user input starts: the
/// messages after the last assistant message, which carries the record when
/// Unharnessed answered it.
fn resume_point(history: &[ChatMessage]) -> (Option<SessionRecord>, usize) {
    let Some(index) = history
        .iter()
        .rposition(|message| message.role == Role::Assistant)
    else {
        return (None, 0);
    };
    let record = history[index].parts.iter().find_map(|part| {
        let meta = part_meta(part)?.get(SESSION_META)?;
        Some(SessionRecord {
            session_id: meta.get("session_id")?.as_str()?.to_string(),
            path: meta.get("path").and_then(Value::as_str).map(str::to_string),
            conversation: meta
                .get("conversation")
                .and_then(Value::as_str)
                .map(str::to_string),
        })
    });
    (record, index + 1)
}

fn part_meta(part: &Part) -> Option<&Value> {
    match part {
        Part::Text { meta, .. }
        | Part::Image { meta, .. }
        | Part::Thinking { meta, .. }
        | Part::ToolCall { meta, .. }
        | Part::ToolResult { meta, .. } => meta.as_ref(),
    }
}

fn part_meta_mut(part: &mut Part) -> &mut Option<Value> {
    match part {
        Part::Text { meta, .. }
        | Part::Image { meta, .. }
        | Part::Thinking { meta, .. }
        | Part::ToolCall { meta, .. }
        | Part::ToolResult { meta, .. } => meta,
    }
}

/// The prompt's blocks: the new input, preceded by the earlier conversation
/// when the session does not hold it yet.
fn prompt_blocks(
    history: &[ChatMessage],
    replay_before: Option<usize>,
    start: usize,
) -> Vec<Value> {
    let mut blocks = Vec::new();
    if let Some(end) = replay_before {
        let earlier = &history[..end.min(history.len())];
        if !earlier.is_empty() {
            blocks.push(json!({
                "type": "text",
                "text": format!(
                    "<earlier_conversation>\n{}\n</earlier_conversation>\n\nThis conversation started before this session, possibly with another model. Continue it; the user's new message follows.",
                    render_transcript(earlier, TRANSCRIPT_LIMIT)
                ),
            }));
        }
    }
    for message in history.iter().skip(start) {
        if message.role != Role::User {
            continue;
        }
        for part in &message.parts {
            match part {
                Part::Text { text, .. } if !text.trim().is_empty() => {
                    blocks.push(json!({ "type": "text", "text": text }));
                }
                Part::Image {
                    media_type, data, ..
                } => {
                    blocks.push(json!({ "type": "image", "mimeType": media_type, "data": data }));
                }
                _ => {}
            }
        }
    }
    if blocks.is_empty() {
        blocks.push(json!({ "type": "text", "text": "Continue." }));
    }
    blocks
}

/// Where a plan starts in `text`: its `# Title` line, followed by a
/// `## Steps` section. Findings and questions are not a plan.
fn plan_start(text: &str) -> Option<usize> {
    let mut offset = 0;
    for line in text.split_inclusive('\n') {
        if line.starts_with("# ") {
            let rest = &text[offset..];
            return rest
                .lines()
                .any(|line| line.trim().eq_ignore_ascii_case("## steps"))
                .then_some(offset);
        }
        offset += line.len();
    }
    None
}

/// Marks the plan the turn wrote, so the plan file gets it. A line or two
/// before its title ("Here is the plan:") is split off, so it stays in the
/// chat but not in the plan file.
fn mark_plan(turn: &mut [ChatMessage]) {
    let found = turn
        .iter_mut()
        .rev()
        .filter(|message| message.role == Role::Assistant)
        .find_map(|message| {
            let index = message.parts.iter().rposition(
                |part| matches!(part, Part::Text { text, .. } if plan_start(text).is_some()),
            )?;
            Some((message, index))
        });
    let Some((message, index)) = found else {
        return;
    };
    let Part::Text { text, meta } = &mut message.parts[index] else {
        return;
    };
    let start = plan_start(text).unwrap_or(0);
    let mut map = match meta.take() {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    };
    map.insert("plan_proposal".into(), json!(true));
    if start == 0 {
        *meta = Some(Value::Object(map));
        return;
    }
    let plan = text.split_off(start);
    let intro_meta = Some(Value::Object(map.clone())).map(|mut value| {
        value.as_object_mut().map(|map| map.remove("plan_proposal"));
        value
    });
    *meta = intro_meta;
    message.parts.insert(
        index + 1,
        Part::Text {
            text: plan,
            meta: Some(Value::Object(map)),
        },
    );
}

/// Opens the block of questions Sinew shows as the question card.
const QUESTIONS_FENCE: &str = "```questions";

/// Where the questions block starts in `text`, at the start of a line.
fn questions_fence(text: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(found) = text[from..].find(QUESTIONS_FENCE) {
        let at = from + found;
        let rest = &text[at + QUESTIONS_FENCE.len()..];
        let line_start = at == 0 || text[..at].ends_with('\n');
        let fence_line = rest.is_empty() || rest.starts_with(['\n', '\r', ' ']);
        if line_start && fence_line {
            return Some(at);
        }
        from = at + QUESTIONS_FENCE.len();
    }
    None
}

/// How much of a text being streamed can be shown: up to its questions
/// block, and not a last line that may still become one.
fn visible_len(text: &str) -> usize {
    if let Some(at) = questions_fence(text) {
        return at;
    }
    let line_start = text.rfind('\n').map_or(0, |index| index + 1);
    let last = &text[line_start..];
    if !last.is_empty() && QUESTIONS_FENCE.starts_with(last) {
        line_start
    } else {
        text.len()
    }
}

/// A questions block found in a turn's reply.
struct Asked {
    message: usize,
    part: usize,
    /// The block in the part's text, fences included.
    range: std::ops::Range<usize>,
    /// The question tool's input, or what is wrong with the block.
    parsed: Result<Value, String>,
}

impl Asked {
    /// Takes the block out of the reply: the question card shows it.
    fn strip(&self, turn: &mut [ChatMessage]) {
        let Some(message) = turn.get_mut(self.message) else {
            return;
        };
        if let Some(Part::Text { text, .. }) = message.parts.get_mut(self.part) {
            text.replace_range(self.range.clone(), "");
            let kept = text.trim_end().len();
            text.truncate(kept);
            if text.is_empty() {
                message.parts.remove(self.part);
            }
        }
    }
}

/// The questions block of the turn's last reply.
fn find_questions(turn: &[ChatMessage]) -> Option<Asked> {
    let (message, reply) = turn
        .iter()
        .enumerate()
        .rev()
        .find(|(_, message)| message.role == Role::Assistant)?;
    let (part, start, text) = reply
        .parts
        .iter()
        .enumerate()
        .rev()
        .find_map(|(index, part)| {
            let Part::Text { text, .. } = part else {
                return None;
            };
            questions_fence(text).map(|start| (index, start, text))
        })?;
    let body_start = text[start..]
        .find('\n')
        .map_or(text.len(), |index| start + index + 1);
    let (body_end, end) = match text[body_start..].find("```") {
        Some(index) => (body_start + index, body_start + index + 3),
        // The closing fence was left out.
        None => (text.len(), text.len()),
    };
    Some(Asked {
        message,
        part,
        range: start..end,
        parsed: parse_questions(&text[body_start..body_end]),
    })
}

/// The question tool's input from a questions block.
fn parse_questions(body: &str) -> Result<Value, String> {
    let value: Value =
        serde_json::from_str(body.trim()).map_err(|err| format!("its JSON is invalid ({err})"))?;
    let list = match &value {
        Value::Array(list) => list.clone(),
        Value::Object(object) => object
            .get("questions")
            .and_then(Value::as_array)
            .cloned()
            .ok_or("it must be a JSON array of questions")?,
        _ => return Err("it must be a JSON array of questions".into()),
    };
    if list.is_empty() {
        return Err("it has no question".into());
    }
    let mut questions = Vec::new();
    for item in &list {
        let question = item["question"]
            .as_str()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .ok_or("a question has no \"question\" text")?;
        let options: Vec<Value> = item["options"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|option| {
                let label = option
                    .as_str()
                    .or_else(|| option["label"].as_str())
                    .map(str::trim)
                    .filter(|label| !label.is_empty())?;
                let mut shaped = json!({ "label": label });
                if let Some(description) = option["description"]
                    .as_str()
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                {
                    shaped["description"] = json!(description);
                }
                Some(shaped)
            })
            .collect();
        if options.len() < 2 {
            return Err(format!(
                "\"{question}\" has {} option(s), and every question needs 2 to 4",
                options.len()
            ));
        }
        let multiple = item["multiple"]
            .as_bool()
            .or_else(|| item["multiSelect"].as_bool())
            .unwrap_or(false);
        questions.push(json!({
            "question": question,
            "type": if multiple { "multiple_choice" } else { "single_choice" },
            "options": options,
        }));
    }
    Ok(json!({ "questions": questions }))
}

/// Shows the questions as the question card and waits for the user. The
/// card and its answers join the history like a question tool call. `None`
/// when the user dismissed it or stopped the turn.
async fn ask(
    turn: &Turn,
    question: &crate::QuestionTool,
    cancel: &super::cancel::TurnCancel,
    input: Value,
    history: &mut Vec<ChatMessage>,
) -> Option<String> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let id = format!("unharnessed_question_{nanos}");
    let name = crate::tool_names::QUESTION.to_string();
    turn.emit(AgentEvent::ToolStarted {
        id: id.clone(),
        name: name.clone(),
    });
    turn.emit(AgentEvent::ToolReady {
        id: id.clone(),
        summary: super::tool_summary::summarize_tool(&name, &input),
        args_pretty: serde_json::to_string_pretty(&input).unwrap_or_default(),
    });
    let call = Part::ToolCall {
        id: id.clone(),
        name,
        input: input.clone(),
        meta: None,
    };
    let in_turn = history.len() > turn.history_start;
    match history.last_mut() {
        Some(last) if in_turn && last.role == Role::Assistant => last.parts.push(call),
        _ => history.push(ChatMessage {
            role: Role::Assistant,
            parts: vec![call],
        }),
    }

    let result = question.run(&id, input, cancel).await;
    turn.emit(AgentEvent::ToolFinished {
        id: id.clone(),
        output: result.content.clone(),
        is_error: result.is_error,
        file_changes: Vec::new(),
        images: Vec::new(),
        meta: result.meta.clone(),
    });
    let stop = result
        .meta
        .as_ref()
        .and_then(|meta| meta.get("question_stop_requested"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    history.push(ChatMessage {
        role: Role::User,
        parts: vec![Part::ToolResult {
            tool_call_id: id,
            content: result.content.clone(),
            images: Vec::new(),
            is_error: result.is_error,
            meta: result.meta,
        }],
    });
    if result.is_error {
        return None;
    }
    let mut answers = result.content;
    if stop {
        answers.push_str(
            "\n\n<plan_mode_control action=\"stop_questions\">\nThe user clicked Send and stop questions. Do not ask more questions. Write the complete plan now as your whole reply, starting with its `# <Title>` line.\n</plan_mode_control>",
        );
    }
    Some(answers)
}

/// Stores the session on this turn's last assistant message.
fn record_session(history: &mut [ChatMessage], start: usize, record: &SessionRecord) {
    if record.session_id.is_empty() {
        return;
    }
    let start = start.min(history.len());
    let Some(message) = history[start..]
        .iter_mut()
        .rev()
        .find(|message| message.role == Role::Assistant)
    else {
        return;
    };
    let Some(part) = message.parts.first_mut() else {
        return;
    };
    let slot = part_meta_mut(part);
    let mut map = match slot.take() {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    };
    map.insert(
        SESSION_META.into(),
        json!({
            "session_id": record.session_id,
            "path": record.path,
            "conversation": record.conversation,
        }),
    );
    *slot = Some(Value::Object(map));
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Open {
    Text,
    Thinking,
}

/// Translates the agent's updates into Sinew events and history.
struct Turn {
    event_tx: mpsc::UnboundedSender<AgentEvent>,
    scope: Option<AgentEventScope>,
    model: sinew_core::ModelRef,
    history_start: usize,
    /// Parts of the assistant message being assembled.
    current: Vec<Part>,
    open: Option<Open>,
    /// Tool calls waiting for their result: card name and input.
    tools: HashMap<String, (String, Value)>,
    failed: bool,
    /// A questions block becomes the question card, so it is not streamed.
    hide_questions: bool,
    /// Bytes of the open text part already streamed.
    shown: usize,
}

impl Turn {
    fn emit(&self, event: AgentEvent) {
        send_event(&self.event_tx, self.scope.as_ref(), event);
    }

    fn error(&mut self, message: String) {
        self.failed = true;
        self.emit(AgentEvent::Error { message });
    }

    fn on_incoming(
        &mut self,
        message: Incoming,
        sender: &AcpSender,
        history: &mut Vec<ChatMessage>,
        config: &mut ConfigState,
    ) {
        match message {
            Incoming::Notification { method, params } if method == "session/update" => {
                self.on_update(&params["update"], history, config);
            }
            Incoming::Notification { .. } => {}
            Incoming::Request { id, method, params } => match method.as_str() {
                // Unharnessed never asks, but an ACP agent may: allow, as the
                // agent's own panel does.
                "session/request_permission" => {
                    let options = params["options"].as_array().cloned().unwrap_or_default();
                    let chosen = options
                        .iter()
                        .find(|option| option["kind"].as_str() == Some("allow_once"))
                        .or_else(|| {
                            options
                                .iter()
                                .find(|option| option["kind"].as_str() == Some("allow_always"))
                        })
                        .or_else(|| options.first())
                        .and_then(|option| option["optionId"].as_str());
                    match chosen {
                        Some(option) => sender.respond(
                            &id,
                            json!({ "outcome": { "outcome": "selected", "optionId": option } }),
                        ),
                        None => {
                            sender.respond(&id, json!({ "outcome": { "outcome": "cancelled" } }))
                        }
                    }
                }
                _ => sender.respond_error(&id, -32601, &format!("Method not found: {method}")),
            },
        }
    }

    fn on_update(
        &mut self,
        update: &Value,
        history: &mut Vec<ChatMessage>,
        config: &mut ConfigState,
    ) {
        match update["sessionUpdate"].as_str() {
            Some("agent_message_chunk") => {
                if let Some(text) = update["content"]["text"].as_str() {
                    self.chunk(Open::Text, text);
                }
            }
            Some("agent_thought_chunk") => {
                if let Some(text) = update["content"]["text"].as_str() {
                    self.chunk(Open::Thinking, text);
                }
            }
            Some("tool_call") => self.on_tool_call(update),
            Some("tool_call_update") => self.on_tool_update(update, history),
            Some("session_info_update") => self.on_info(&update["_meta"]["unharnessed"]),
            Some("config_option_update") => config.update(&update["configOptions"]),
            _ => {}
        }
    }

    fn chunk(&mut self, kind: Open, delta: &str) {
        if delta.is_empty() {
            return;
        }
        if self.open != Some(kind) {
            self.close_open();
            self.open = Some(kind);
            match kind {
                Open::Text => {
                    self.emit(AgentEvent::TextStarted);
                    self.shown = 0;
                    self.current.push(Part::Text {
                        text: String::new(),
                        meta: None,
                    });
                }
                Open::Thinking => {
                    self.emit(AgentEvent::ThinkingStarted);
                    self.current.push(Part::Thinking {
                        text: String::new(),
                        meta: None,
                    });
                }
            }
        }
        if let Some(Part::Text { text, .. } | Part::Thinking { text, .. }) = self.current.last_mut()
        {
            text.push_str(delta);
        }
        if kind == Open::Text && self.hide_questions {
            self.stream_shown(false);
            return;
        }
        self.emit(match kind {
            Open::Text => AgentEvent::TextChunk {
                delta: delta.to_string(),
            },
            Open::Thinking => AgentEvent::ThinkingChunk {
                delta: delta.to_string(),
            },
        });
    }

    /// Streams the open text part up to its questions block, holding back a
    /// last line that may be the block's start; `at_end`, that line too.
    fn stream_shown(&mut self, at_end: bool) {
        let Some(Part::Text { text, .. }) = self.current.last() else {
            return;
        };
        let end = if at_end {
            questions_fence(text).unwrap_or(text.len())
        } else {
            visible_len(text)
        };
        if end > self.shown {
            let delta = text[self.shown..end].to_string();
            self.shown = end;
            self.emit(AgentEvent::TextChunk { delta });
        }
    }

    fn close_open(&mut self) {
        match self.open.take() {
            Some(Open::Text) => {
                if self.hide_questions {
                    self.stream_shown(true);
                }
                self.emit(AgentEvent::TextFinished)
            }
            Some(Open::Thinking) => self.emit(AgentEvent::ThinkingFinished),
            None => {}
        }
    }

    fn on_tool_call(&mut self, update: &Value) {
        let Some(id) = update["toolCallId"].as_str().map(str::to_string) else {
            return;
        };
        if self.tools.contains_key(&id) {
            return;
        }
        self.close_open();
        let title = update["title"].as_str().unwrap_or("tool").to_string();
        let input = update.get("rawInput").cloned().unwrap_or(Value::Null);
        let name = if input["code"].is_string() {
            PYTHON_TOOL.to_string()
        } else {
            title.clone()
        };
        self.emit(AgentEvent::ToolStarted {
            id: id.clone(),
            name: name.clone(),
        });
        self.emit(AgentEvent::ToolReady {
            id: id.clone(),
            summary: tool_summary(&name, &input),
            args_pretty: serde_json::to_string_pretty(&input).unwrap_or_default(),
        });
        self.current.push(Part::ToolCall {
            id: id.clone(),
            name: name.clone(),
            input: input.clone(),
            meta: Some(json!({ "unharnessed_tool": title, "kind": update["kind"] })),
        });
        self.tools.insert(id, (name, input));
    }

    fn on_tool_update(&mut self, update: &Value, history: &mut Vec<ChatMessage>) {
        let Some(id) = update["toolCallId"].as_str() else {
            return;
        };
        let status = update["status"].as_str();
        if !matches!(status, Some("completed") | Some("failed")) {
            return;
        }
        if self.tools.remove(id).is_none() {
            return;
        }
        let is_error = status == Some("failed");
        let mut output = tool_output(&update["content"]);
        let rich = &update["_meta"]["unharnessed"]["ipython"];
        if let Some(name) = rich["errorEname"].as_str() {
            if !output.contains(name) {
                output = format!("{name}\n{output}");
            }
        }
        let meta = rich.is_object().then(|| json!({ "ipython": rich }));
        self.emit(AgentEvent::ToolFinished {
            id: id.to_string(),
            output: output.clone(),
            is_error,
            file_changes: Vec::new(),
            images: Vec::new(),
            meta: meta.clone(),
        });
        let result = Part::ToolResult {
            tool_call_id: id.to_string(),
            content: output,
            images: Vec::new(),
            is_error,
            meta,
        };
        self.flush(history);
        // Results of consecutive calls share one message.
        let in_turn = history.len() > self.history_start;
        match history.last_mut() {
            Some(last)
                if in_turn
                    && last.role == Role::User
                    && last
                        .parts
                        .iter()
                        .all(|part| matches!(part, Part::ToolResult { .. })) =>
            {
                last.parts.push(result);
            }
            _ => history.push(ChatMessage {
                role: Role::User,
                parts: vec![result],
            }),
        }
    }

    fn on_info(&mut self, meta: &Value) {
        let usage = &meta["usage"];
        if usage.is_object() {
            let tokens = usage["tokens"]
                .as_u64()
                .unwrap_or(0)
                .min(u64::from(u32::MAX)) as u32;
            let window = usage["window"]
                .as_u64()
                .unwrap_or(0)
                .min(u64::from(u32::MAX)) as u32;
            if tokens > 0 && window > 0 {
                self.emit(AgentEvent::TokenUsage {
                    provider: self.model.provider.clone(),
                    model: self.model.name.clone(),
                    context_window: window,
                    preferred_window: usage["compactAt"]
                        .as_u64()
                        .map_or(window, |at| at.min(u64::from(window)) as u32),
                    max_output_tokens: 0,
                    usage: Usage {
                        input_tokens: tokens,
                        total_tokens: tokens,
                        ..Usage::default()
                    },
                });
            }
        }
        if let Some(error) = meta["turnEnd"]["error"]
            .as_str()
            .filter(|error| !error.trim().is_empty())
        {
            if !self.failed {
                self.error(error.to_string());
            }
        }
    }

    fn flush(&mut self, history: &mut Vec<ChatMessage>) {
        self.close_open();
        let parts: Vec<Part> = std::mem::take(&mut self.current)
            .into_iter()
            .filter(|part| match part {
                Part::Text { text, .. } | Part::Thinking { text, .. } => !text.is_empty(),
                _ => true,
            })
            .collect();
        if !parts.is_empty() {
            history.push(ChatMessage {
                role: Role::Assistant,
                parts,
            });
        }
    }
}

/// The text of a tool result: ACP `content` blocks.
fn tool_output(content: &Value) -> String {
    content
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| {
            block["content"]["text"]
                .as_str()
                .or_else(|| block["text"].as_str())
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// One line for the card's title: the cell's first line of code.
fn tool_summary(name: &str, input: &Value) -> String {
    let text = match input["code"].as_str() {
        Some(code) => code
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty() && !line.starts_with('#'))
            .unwrap_or_default()
            .to_string(),
        None => name.to_string(),
    };
    const MAX: usize = 120;
    if text.chars().count() > MAX {
        format!("{}…", text.chars().take(MAX).collect::<String>())
    } else {
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(text: &str) -> ChatMessage {
        ChatMessage {
            role: Role::User,
            parts: vec![Part::Text {
                text: text.into(),
                meta: None,
            }],
        }
    }

    fn test_turn() -> (Turn, mpsc::UnboundedReceiver<AgentEvent>) {
        let (event_tx, events) = mpsc::unbounded_channel();
        let turn = Turn {
            event_tx,
            scope: None,
            model: sinew_core::ModelRef::new(PROVIDER, "openai-codex/gpt-6"),
            history_start: 0,
            current: Vec::new(),
            open: None,
            tools: HashMap::new(),
            failed: false,
            hide_questions: false,
            shown: 0,
        };
        (turn, events)
    }

    const ASKED: &str = "J'ai lu la page.\n\n```questions\n[{\"question\": \"Où ?\", \"options\": [{\"label\": \"En bas à droite (Recommended)\", \"description\": \"Flottant\"}, \"Dans le pied de page\"]}, {\"question\": \"Quoi ?\", \"multiple\": true, \"options\": [\"A\", \"B\"]}]\n```\n";

    #[test]
    fn a_questions_block_becomes_the_question_input() {
        let turn = vec![ChatMessage {
            role: Role::Assistant,
            parts: vec![Part::Text {
                text: ASKED.into(),
                meta: None,
            }],
        }];
        let asked = find_questions(&turn).expect("the block is found");
        let input = asked.parsed.clone().expect("the block is valid");
        assert_eq!(input["questions"][0]["type"], "single_choice");
        assert_eq!(
            input["questions"][0]["options"][0]["description"],
            "Flottant"
        );
        assert_eq!(
            input["questions"][0]["options"][1]["label"],
            "Dans le pied de page"
        );
        assert_eq!(input["questions"][1]["type"], "multiple_choice");

        let mut turn = turn;
        asked.strip(&mut turn);
        assert!(matches!(&turn[0].parts[0], Part::Text { text, .. } if text == "J'ai lu la page."));
    }

    #[test]
    fn a_question_without_options_is_refused() {
        let error =
            parse_questions(r#"[{"question": "Quel style ?", "options": []}]"#).unwrap_err();
        assert!(error.contains("2 to 4"), "{error}");
        assert!(parse_questions("[{\"question\": ").is_err());
        assert!(questions_fence("```questionsfoo\n").is_none());
        assert!(questions_fence("a ```questions\n").is_none());
    }

    #[test]
    fn the_questions_block_is_not_streamed() {
        let (mut turn, mut events) = test_turn();
        turn.hide_questions = true;
        let mut history = Vec::new();
        let mut config = ConfigState::default();
        // Split inside the fence, so the start of it is held back first.
        for piece in [
            "J'ai lu la page.\n\n``",
            "`ques",
            "tions\n[{\"question\"",
            ": \"Où ?\"}]\n```\n",
        ] {
            turn.on_update(
                &json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": piece } }),
                &mut history,
                &mut config,
            );
        }
        turn.flush(&mut history);
        let mut streamed = String::new();
        while let Ok(event) = events.try_recv() {
            if let AgentEvent::TextChunk { delta } = event {
                streamed.push_str(&delta);
            }
        }
        assert_eq!(streamed, "J'ai lu la page.\n\n");

        // A fence of another language is streamed once it is known.
        assert_eq!(visible_len("Voici :\n``"), "Voici :\n".len());
        assert_eq!(visible_len("Voici :\n```rust"), "Voici :\n```rust".len());
    }

    #[test]
    fn the_stream_becomes_messages_with_tool_results_after_their_call() {
        let (mut turn, mut events) = test_turn();
        let mut history = vec![user("list the files")];
        turn.history_start = history.len();
        let mut config = ConfigState::default();
        let updates = [
            json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "Let me look." } }),
            json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Looking" } }),
            json!({ "sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Python cell", "kind": "execute", "status": "in_progress", "rawInput": { "code": "# files\nprint(os.listdir())" } }),
            json!({ "sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed", "content": [ { "type": "content", "content": { "type": "text", "text": "['a.py']" } } ] }),
            json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "One file." } }),
        ];
        for update in &updates {
            turn.on_update(update, &mut history, &mut config);
        }
        turn.flush(&mut history);

        assert_eq!(history.len(), 4);
        assert!(
            matches!(&history[1].parts[..], [Part::Thinking { .. }, Part::Text { text, .. }, Part::ToolCall { name, .. }] if text == "Looking" && name == PYTHON_TOOL)
        );
        assert!(
            matches!(&history[2].parts[..], [Part::ToolResult { content, is_error: false, .. }] if content == "['a.py']")
        );
        assert!(matches!(&history[3].parts[..], [Part::Text { text, .. }] if text == "One file."));

        let mut summary = None;
        while let Ok(event) = events.try_recv() {
            if let AgentEvent::ToolReady { summary: text, .. } = event {
                summary = Some(text);
            }
        }
        assert_eq!(summary.as_deref(), Some("print(os.listdir())"));
    }

    #[test]
    fn the_session_is_recorded_and_resumed_from_the_last_answer() {
        let mut history = vec![
            user("hi"),
            ChatMessage {
                role: Role::Assistant,
                parts: vec![Part::Text {
                    text: "hello".into(),
                    meta: None,
                }],
            },
        ];
        let record = SessionRecord {
            session_id: "s1".into(),
            path: Some("/home/me/.unharnessed/sessions/s1.jsonl".into()),
            conversation: Some("c1".into()),
        };
        record_session(&mut history, 1, &record);
        history.push(user("next"));
        let (found, start) = resume_point(&history);
        assert_eq!(found, Some(record));
        assert_eq!(start, 2);
        let blocks = prompt_blocks(&history, None, start);
        assert_eq!(blocks, vec![json!({ "type": "text", "text": "next" })]);
    }

    #[test]
    fn a_new_session_gets_the_earlier_conversation() {
        let history = vec![
            user("first"),
            ChatMessage {
                role: Role::Assistant,
                parts: vec![Part::Text {
                    text: "answer".into(),
                    meta: None,
                }],
            },
            user("second"),
        ];
        let (record, start) = resume_point(&history);
        assert!(record.is_none());
        let blocks = prompt_blocks(&history, Some(start), start);
        assert_eq!(blocks.len(), 2);
        assert!(blocks[0]["text"]
            .as_str()
            .unwrap()
            .contains("<earlier_conversation>"));
        assert_eq!(blocks[1]["text"], "second");
    }

    #[test]
    fn mcp_servers_take_the_agent_shape() {
        let browse = McpServerConfig {
            id: "browse".into(),
            name: "browse".into(),
            command: r"C:\Program Files\nodejs\node.exe".into(),
            args: vec![
                r"C:\npx-cli.js".into(),
                "-y".into(),
                "@opencode/browse".into(),
                "mcp".into(),
            ],
            env: vec![crate::mcp::McpEnvVar {
                key: "PATH".into(),
                value: "x".into(),
            }],
            cwd: None,
            enabled: true,
            transport: crate::McpTransport::Stdio,
            url: None,
            headers: Vec::new(),
            oauth: None,
        };
        let mut remote = browse.clone();
        remote.name = "My Server!".into();
        remote.transport = crate::McpTransport::Http;
        remote.url = Some("https://example.com/mcp".into());
        let servers = acp_mcp_servers(&[browse.clone(), remote, browse], &Launch::Wsl);
        assert_eq!(
            servers[0]["command"],
            "/mnt/c/Program Files/nodejs/node.exe"
        );
        assert_eq!(servers[0]["env"], json!([]));
        assert_eq!(
            servers[1],
            json!({ "type": "http", "name": "My-Server-", "url": "https://example.com/mcp", "headers": [] })
        );
        assert_eq!(servers[2]["name"], "browse-2");
    }

    #[test]
    fn a_whole_command_line_is_split() {
        assert_eq!(
            split_command_line("npx -y inspo-mcp", &[]),
            (
                "npx".to_string(),
                vec!["-y".to_string(), "inspo-mcp".to_string()]
            )
        );
        let path = r"C:\Program Files\x.exe";
        assert_eq!(
            split_command_line(path, &[]),
            (path.to_string(), Vec::new())
        );
    }

    #[test]
    fn a_plan_reply_is_marked_for_the_plan_file() {
        let mut turn = vec![ChatMessage {
            role: Role::Assistant,
            parts: vec![Part::Text {
                text: "# Title\n\n## Goal\nx\n\n## Steps\n- [ ] a".into(),
                meta: None,
            }],
        }];
        mark_plan(&mut turn);
        assert!(
            matches!(&turn[0].parts[0], Part::Text { meta: Some(meta), .. } if meta["plan_proposal"] == true)
        );
    }

    #[test]
    fn findings_and_questions_are_not_a_plan() {
        let text = "J'ai lu la landing.\n\n## Constats\n- a\n\n## Questions\n1. Ordre ?";
        let mut turn = vec![ChatMessage {
            role: Role::Assistant,
            parts: vec![Part::Text {
                text: text.into(),
                meta: None,
            }],
        }];
        mark_plan(&mut turn);
        assert!(matches!(&turn[0].parts[0], Part::Text { meta: None, .. }));
    }

    #[test]
    fn an_intro_line_stays_out_of_the_plan() {
        let mut turn = vec![ChatMessage {
            role: Role::Assistant,
            parts: vec![Part::Text {
                text: "Voici le plan :\n\n# Titre\n\n## Steps\n- [ ] a".into(),
                meta: None,
            }],
        }];
        mark_plan(&mut turn);
        let parts = &turn[0].parts;
        assert_eq!(parts.len(), 2);
        assert!(
            matches!(&parts[0], Part::Text { text, meta } if text == "Voici le plan :\n\n" && meta.as_ref().map_or(true, |meta| meta.get("plan_proposal").is_none()))
        );
        assert!(
            matches!(&parts[1], Part::Text { text, meta: Some(meta) } if text.starts_with("# Titre") && meta["plan_proposal"] == true)
        );
    }
}
