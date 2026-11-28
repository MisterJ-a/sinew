//! Unharnessed (https://unharnessed.dev), run as the user installed it: on
//! Windows natively (`%LOCALAPPDATA%\unharnessed\current`) or inside WSL
//! (`~/.local/bin`), on macOS and Linux from `~/.local/bin`. It updates
//! itself and keeps its own sign-ins (`~/.unharnessed`); Sinew only starts
//! it with `--mode acp`.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use sinew_core::{AppError, DiscoveredModel, Effort, Result};
use tokio::process::Command;
use tokio::sync::Mutex;

use crate::process::AcpProcess;

pub const PROVIDER_ID: &str = "unharnessed";
const NAME: &str = "Unharnessed";
/// Probes start the agent and its kernel, so results are reused a while.
const PROBE_TTL: Duration = Duration::from_secs(5 * 60);
const PROBE_TIMEOUT: Duration = Duration::from_secs(90);
/// How long "not installed in WSL" is believed before asking again.
const WSL_NEGATIVE_TTL: Duration = Duration::from_secs(60);

/// Where the agent runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Launch {
    Native(PathBuf),
    /// `wsl.exe`, in the default distribution.
    Wsl,
}

impl Launch {
    pub fn label(&self) -> String {
        match self {
            Launch::Native(path) => path.display().to_string(),
            Launch::Wsl => "WSL".into(),
        }
    }
}

/// The native executable: `SINEW_UNHARNESSED_PATH`, then `PATH`, then the
/// installer's folder (a GUI app may not inherit the shell's `PATH`).
pub fn native_binary() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("SINEW_UNHARNESSED_PATH").map(PathBuf::from) {
        if path.is_file() {
            return Some(path);
        }
    }
    let name = if cfg!(windows) {
        "unharnessed.exe"
    } else {
        "unharnessed"
    };
    if let Some(paths) = std::env::var_os("PATH") {
        if let Some(found) = std::env::split_paths(&paths)
            .map(|dir| dir.join(name))
            .find(|path| path.is_file())
        {
            return Some(found);
        }
    }
    let mut candidates = Vec::new();
    if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            candidates.push(
                PathBuf::from(local)
                    .join("unharnessed")
                    .join("current")
                    .join(name),
            );
        }
    } else if let Some(dirs) = directories::BaseDirs::new() {
        candidates.push(dirs.home_dir().join(".local").join("bin").join(name));
    }
    candidates.into_iter().find(|path| path.is_file())
}

fn wsl_cache() -> &'static Mutex<Option<(Instant, bool)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, bool)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// Whether `unharnessed` is installed in the default WSL distribution.
pub async fn installed_in_wsl() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let mut cache = wsl_cache().lock().await;
    if let Some((at, installed)) = *cache {
        if installed || at.elapsed() < WSL_NEGATIVE_TTL {
            return installed;
        }
    }
    let installed = wsl_output(&format!("{WSL_PATH}; command -v unharnessed"))
        .await
        .is_some_and(|out| !out.trim().is_empty());
    *cache = Some((Instant::now(), installed));
    installed
}

/// The installer links the agent into `~/.local/bin`, which a login shell
/// only has on `PATH` when the folder existed at login. Node from nvm or fnm
/// is put on `PATH` too, so MCP servers started with `npx` find it: setting
/// `PATH` forgets the `node` a profile may only have hashed.
const WSL_PATH: &str = "PATH=\"$HOME/.local/bin:$PATH\"; \
    FNM=\"$HOME/.local/share/fnm/fnm\"; \
    [ -x \"$FNM\" ] && eval \"$(\"$FNM\" env --shell bash)\" >/dev/null 2>&1; \
    if [ -s \"$HOME/.nvm/nvm.sh\" ]; then . \"$HOME/.nvm/nvm.sh\" >/dev/null 2>&1; \
    nvm use --silent default >/dev/null 2>&1; fi; true";

async fn wsl_output(line: &str) -> Option<String> {
    let mut command = Command::new("wsl.exe");
    command.args(["--", "bash", "-lc", line]).kill_on_drop(true);
    hide_window(&mut command);
    // A cold WSL (just after Windows starts) can take most of a minute.
    let output = tokio::time::timeout(Duration::from_secs(60), command.output())
        .await
        .ok()?
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// `\\wsl.localhost\<distro>\…` and `\\wsl$\<distro>\…`, extended or not.
fn wsl_unc_rest(path: &Path) -> Option<String> {
    let text = path.to_string_lossy().replace('/', "\\");
    let lower = text.to_ascii_lowercase();
    let prefixes = [
        r"\\?\unc\wsl.localhost\",
        r"\\?\unc\wsl$\",
        r"\\wsl.localhost\",
        r"\\wsl$\",
    ];
    let prefix = prefixes.iter().find(|prefix| lower.starts_with(*prefix))?;
    let rest = &text[prefix.len()..];
    // Drop the distribution name.
    let rest = rest.split_once('\\').map_or("", |(_, rest)| rest);
    Some(rest.to_string())
}

/// Where to run the agent for a workspace: in WSL for a WSL folder, else
/// the native install, else WSL (Windows folders are reachable from WSL).
pub async fn launch_for(root: Option<&Path>) -> Option<Launch> {
    let in_wsl = root.is_some_and(|root| wsl_unc_rest(root).is_some());
    if in_wsl && installed_in_wsl().await {
        return Some(Launch::Wsl);
    }
    if let Some(path) = native_binary() {
        return Some(Launch::Native(path));
    }
    installed_in_wsl().await.then_some(Launch::Wsl)
}

/// The workspace path as the agent sees it.
pub fn agent_cwd(launch: &Launch, root: &Path) -> String {
    match launch {
        Launch::Wsl => {
            if let Some(rest) = wsl_unc_rest(root) {
                return format!("/{}", rest.replace('\\', "/").trim_end_matches('/'));
            }
            let text = plain_dir(root);
            let bytes = text.as_bytes();
            if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
                let drive = (bytes[0] as char).to_ascii_lowercase();
                let rest = text[2..].replace('\\', "/");
                return format!("/mnt/{drive}/{}", rest.trim_start_matches('/'));
            }
            text
        }
        Launch::Native(_) => plain_dir(root),
    }
}

/// `wsl.exe` and some programs refuse `\\?\` extended-length paths.
fn plain_dir(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| text.strip_prefix(r"\\?\").map(str::to_string))
        .unwrap_or_else(|| text.into_owned())
}

fn posix_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// `unharnessed <args>` started in `cwd`, or in a folder of no project
/// (`None`): started in a big folder such as the Windows home, the agent
/// takes minutes to look through it before it answers.
pub fn command(launch: &Launch, cwd: Option<&Path>, args: &[String]) -> Command {
    let mut command = match launch {
        Launch::Native(path) => {
            let mut command = Command::new(path);
            command.args(args);
            command
        }
        Launch::Wsl => {
            let mut line = format!("{WSL_PATH}; exec unharnessed");
            for arg in args {
                line.push(' ');
                line.push_str(&posix_quote(arg));
            }
            let mut command = Command::new("wsl.exe");
            if cwd.is_none() {
                command.args(["--cd", "~"]);
            }
            command.args(["--", "bash", "-lc", &line]);
            command
        }
    };
    match (cwd, launch) {
        (Some(cwd), _) => {
            command.current_dir(plain_dir(cwd));
        }
        (None, Launch::Native(_)) => {
            let dir = std::env::temp_dir().join("sinew-unharnessed");
            let _ = std::fs::create_dir_all(&dir);
            command.current_dir(dir);
        }
        (None, Launch::Wsl) => {}
    }
    command
}

/// `openai-codex/gpt-6` → (`openai-codex`, `gpt-6`). Sinew names an
/// Unharnessed model `<its provider>/<its model id>`.
pub fn split_model(name: &str) -> Option<(&str, &str)> {
    name.split_once('/')
        .filter(|(provider, id)| !provider.is_empty() && !id.is_empty())
}

/// The value of the agent's `model` picker: the serialized pair.
pub fn model_value(name: &str) -> Option<String> {
    let (provider, id) = split_model(name)?;
    Some(json!([provider, id]).to_string())
}

/// The agent's `thought_level` value for Sinew's effort.
pub fn thinking_level(effort: Option<Effort>) -> Option<&'static str> {
    Some(match effort? {
        Effort::None => "off",
        Effort::Low => "low",
        Effort::Medium => "medium",
        Effort::High => "high",
        Effort::Xhigh => "xhigh",
        Effort::Max => "max",
    })
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnharnessedStatus {
    pub installed: bool,
    /// The native executable, when there is one.
    pub native_path: Option<String>,
    pub in_wsl: bool,
    pub version: Option<String>,
}

/// Where Unharnessed is installed, and its version.
pub async fn status() -> UnharnessedStatus {
    let native = native_binary();
    let in_wsl = installed_in_wsl().await;
    let version = match (&native, in_wsl) {
        (_, true) => wsl_output(&format!("{WSL_PATH}; unharnessed --version")).await,
        (Some(path), false) => {
            let mut command = Command::new(path);
            command.arg("--version").kill_on_drop(true);
            hide_window(&mut command);
            tokio::time::timeout(Duration::from_secs(20), command.output())
                .await
                .ok()
                .and_then(|output| output.ok())
                .filter(|output| output.status.success())
                .map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
        }
        (None, false) => None,
    }
    .map(|version| version.trim().to_string())
    .filter(|version| !version.is_empty());
    UnharnessedStatus {
        installed: native.is_some() || in_wsl,
        native_path: native.map(|path| path.display().to_string()),
        in_wsl,
        version,
    }
}

fn models_cache() -> &'static Mutex<Option<(Instant, Vec<DiscoveredModel>)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<DiscoveredModel>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// The models Unharnessed can use with its sign-ins, read from the `model`
/// picker of a session that sends no prompt. Empty when it is not
/// installed. WSL's install is preferred: that is where projects live.
pub async fn list_models() -> Result<Vec<DiscoveredModel>> {
    // Starting the agent and its kernel can outlast a caller's timeout: the
    // probe finishes on its own task and fills the cache for the next call.
    tokio::spawn(probe_models())
        .await
        .map_err(|err| AppError::Provider(format!("{NAME} model listing stopped: {err}")))?
}

async fn probe_models() -> Result<Vec<DiscoveredModel>> {
    let mut cached = models_cache().lock().await;
    if let Some((at, models)) = cached.as_ref() {
        if at.elapsed() < PROBE_TTL {
            return Ok(models.clone());
        }
    }
    let launch = if installed_in_wsl().await {
        Launch::Wsl
    } else if let Some(path) = native_binary() {
        Launch::Native(path)
    } else {
        *cached = None;
        return Ok(Vec::new());
    };
    let args = ["--mode", "acp", "--no-session"].map(String::from);
    let process = AcpProcess::spawn(command(&launch, None, &args), NAME)?;
    let sender = process.sender();
    let outcome = async {
        sender
            .request("initialize", initialize_params(), Some(PROBE_TIMEOUT))
            .await?;
        sender
            .request(
                "session/new",
                json!({ "mcpServers": [] }),
                Some(PROBE_TIMEOUT),
            )
            .await
    }
    .await;
    process.shutdown(Duration::from_secs(2)).await;
    let session = outcome.map_err(|err| {
        let detail = process.stderr_tail();
        if detail.trim().is_empty() {
            err
        } else {
            AppError::Provider(format!("{err}\n{detail}"))
        }
    })?;
    let models = discovered_models(&session["configOptions"]);
    *cached = Some((Instant::now(), models.clone()));
    Ok(models)
}

pub fn initialize_params() -> Value {
    json!({
        "protocolVersion": 1,
        "clientCapabilities": {},
        "clientInfo": { "name": "sinew", "version": env!("CARGO_PKG_VERSION") },
    })
}

fn config_option<'a>(options: &'a Value, id: &str) -> Option<&'a Value> {
    options
        .as_array()?
        .iter()
        .find(|option| option["id"].as_str() == Some(id))
}

/// The pair a `model` value serializes, as Sinew's model name.
fn model_name(value: &str) -> Option<String> {
    let pair: Vec<String> = serde_json::from_str(value).ok()?;
    match pair.as_slice() {
        [provider, id] if !provider.is_empty() && !id.is_empty() => {
            Some(format!("{provider}/{id}"))
        }
        _ => None,
    }
}

fn discovered_models(options: &Value) -> Vec<DiscoveredModel> {
    let Some(picker) = config_option(options, "model") else {
        return Vec::new();
    };
    let current = picker["currentValue"].as_str().and_then(model_name);
    // Effort levels are only known for the current model.
    let current_levels: Vec<String> = config_option(options, "thought_level")
        .and_then(|option| option["options"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|level| level["value"].as_str().map(str::to_string))
        .collect();
    let mut models: Vec<DiscoveredModel> = Vec::new();
    for option in picker["options"].as_array().into_iter().flatten() {
        let Some(id) = option["value"].as_str().and_then(model_name) else {
            continue;
        };
        if models.iter().any(|known| known.id == id) {
            continue;
        }
        let meta = {
            let unharnessed = &option["_meta"]["unharnessed"];
            if unharnessed["model"].is_object() {
                &unharnessed["model"]
            } else {
                unharnessed
            }
        };
        let provider = meta["provider"]
            .as_str()
            .or_else(|| split_model(&id).map(|(provider, _)| provider))
            .unwrap_or_default();
        let name = option["name"].as_str().unwrap_or(&id);
        let supports_images = meta["input"]
            .as_array()
            .map(|input| input.iter().any(|kind| kind.as_str() == Some("image")));
        models.push(DiscoveredModel {
            // Unharnessed already names the provider: "GPT-6.2 Sol (openai-codex)".
            label: Some(if provider.is_empty() || name.contains(provider) {
                name.to_string()
            } else {
                format!("{name} ({provider})")
            }),
            context_window: meta["contextWindow"]
                .as_u64()
                .filter(|window| *window > 0)
                .map(|window| window.min(u64::from(u32::MAX)) as u32),
            reasoning_levels: if current.as_deref() == Some(id.as_str()) {
                current_levels.clone()
            } else {
                Vec::new()
            },
            supports_images,
            id,
            ..Default::default()
        });
    }
    models
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_names_round_trip_the_picker_value() {
        assert_eq!(
            model_value("openai-codex/gpt-6").as_deref(),
            Some(r#"["openai-codex","gpt-6"]"#)
        );
        assert_eq!(
            model_name(r#"["openrouter","anthropic/claude-x"]"#).as_deref(),
            Some("openrouter/anthropic/claude-x")
        );
        assert_eq!(
            model_value("openrouter/anthropic/claude-x").as_deref(),
            Some(r#"["openrouter","anthropic/claude-x"]"#)
        );
        assert!(model_value("no-provider").is_none());
    }

    #[test]
    fn wsl_folders_become_linux_paths() {
        let root = Path::new(r"\\wsl.localhost\Ubuntu\home\me\project");
        assert_eq!(agent_cwd(&Launch::Wsl, root), "/home/me/project");
        let root = Path::new(r"\\?\UNC\wsl$\Ubuntu\home\me");
        assert_eq!(agent_cwd(&Launch::Wsl, root), "/home/me");
        assert_eq!(
            agent_cwd(&Launch::Wsl, Path::new(r"C:\code\app")),
            "/mnt/c/code/app"
        );
    }

    #[test]
    fn the_model_picker_lists_models_with_their_details() {
        let options = json!([
            {
                "id": "model",
                "currentValue": r#"["openai-codex","gpt-6"]"#,
                "options": [
                    {
                        "value": r#"["openai-codex","gpt-6"]"#,
                        "name": "GPT-6",
                        "_meta": { "unharnessed": { "model": { "provider": "openai-codex", "contextWindow": 400000, "input": ["text", "image"] } } }
                    },
                    { "value": r#"["deepseek","deepseek-v4"]"#, "name": "DeepSeek V4" }
                ]
            },
            { "id": "thought_level", "currentValue": "medium", "options": [ { "value": "low" }, { "value": "medium" }, { "value": "high" } ] }
        ]);
        let models = discovered_models(&options);
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "openai-codex/gpt-6");
        assert_eq!(models[0].label.as_deref(), Some("GPT-6 (openai-codex)"));
        assert_eq!(models[0].context_window, Some(400_000));
        assert_eq!(models[0].supports_images, Some(true));
        assert_eq!(models[0].reasoning_levels, ["low", "medium", "high"]);
        assert_eq!(models[1].label.as_deref(), Some("DeepSeek V4 (deepseek)"));
        assert!(models[1].reasoning_levels.is_empty());
    }
}

/// Against the real install: `cargo test -p sinew-acp -- --ignored --nocapture`.
/// Opens a session without prompting, so no model request is made.
#[cfg(test)]
mod live {
    #[tokio::test]
    #[ignore]
    async fn lists_the_installed_agent_models() {
        let status = super::status().await;
        println!("{status:?}");
        let models = super::list_models().await.expect("listing");
        for model in &models {
            println!(
                "{} | {:?} | {:?} | {:?}",
                model.id, model.label, model.context_window, model.reasoning_levels
            );
        }
        assert!(status.installed);
    }

    #[tokio::test]
    #[ignore]
    async fn switches_the_model_of_a_session() {
        use super::*;
        let models = list_models().await.expect("listing");
        let target = models.last().expect("a model").id.clone();
        let launch = if installed_in_wsl().await {
            Launch::Wsl
        } else {
            Launch::Native(native_binary().unwrap())
        };
        let args = ["--mode", "acp", "--no-session"].map(String::from);
        let process = AcpProcess::spawn(command(&launch, None, &args), NAME).unwrap();
        let sender = process.sender();
        sender
            .request("initialize", initialize_params(), Some(PROBE_TIMEOUT))
            .await
            .unwrap();
        let session = sender
            .request(
                "session/new",
                json!({ "mcpServers": [] }),
                Some(PROBE_TIMEOUT),
            )
            .await
            .unwrap();
        println!("saved: {}", session["_meta"]);
        let id = session["sessionId"].as_str().unwrap().to_string();
        let answer = sender
            .request(
                "session/set_config_option",
                json!({ "sessionId": id, "configId": "model", "value": model_value(&target).unwrap() }),
                Some(PROBE_TIMEOUT),
            )
            .await
            .unwrap();
        let options = answer["configOptions"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let current = options
            .iter()
            .find(|o| o["id"] == "model")
            .map(|o| o["currentValue"].clone());
        println!("switched to {target}: {current:?}");
        for option in &options {
            if option["id"] == "thought_level" {
                println!("levels: {}", option["options"]);
            }
        }
        process.shutdown(Duration::from_secs(2)).await;
        assert_eq!(current, Some(json!(model_value(&target).unwrap())));
    }
}
