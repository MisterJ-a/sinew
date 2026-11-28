use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result};
use directories::ProjectDirs;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize};
use serde_json::Value;
use sinew_core::{ChatMessage, ModelRef, Part, Role, ToolDescriptor};
use uuid::Uuid;

use crate::agent::AgentMode;
use crate::bash::active_shell_display_name;
use crate::mcp::McpSettings;
use crate::mcp_oauth::McpOAuthRecord;
use crate::permissions::{PermissionMode, PermissionRules};
use crate::skill::SkillSettings;
use crate::subagent::SubAgentSettings;
use crate::todo::TodoListState;
use crate::tool_names;
use crate::tool_run::TurnCheckpoint;
use crate::workspace::{workspace_info, WorkspaceInfo};

const DEFAULT_CONVERSATION_TITLE: &str = "New conversation";
const MODE_MODEL_SETTINGS_KEY: &str = "mode_model_settings";
const MCP_SETTINGS_KEY: &str = "mcp_settings";
const MCP_OAUTH_TOKENS_KEY: &str = "mcp_oauth_tokens";
/// All servers' tokens are one JSON value: writes are read-modify-write, and
/// two at once would drop one server's sign-in.
static MCP_OAUTH_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
const SUB_AGENT_SETTINGS_KEY: &str = "sub_agent_settings";
const TOOL_SETTINGS_KEY: &str = "tool_settings";
const SKILL_SETTINGS_KEY: &str = "skill_settings";
const OPENROUTER_MODELS_KEY: &str = "openrouter_models";
const HIDDEN_TOOL_SETTING_NAMES: &[&str] = &["skill"];

/// Template prompt used by the "Migrate a Windows project to WSL" flow.
/// Two placeholders — `{linux_source}` and `{linux_target}` — are replaced
/// at runtime with the `/mnt/c/...` form of the user-picked source and
/// the target's Linux home path. The flow runs the conversation in Goal
/// mode so the agent works autonomously, but uses the `question` tool at
/// the decision points so the user stays in control.
pub const MIGRATION_AGENT_PROMPT: &str = r#"You are migrating a Windows-hosted project to WSL.

SOURCE (Windows side, accessible from /mnt/c via bash):  {linux_source}
TARGET (WSL home, your current workspace cwd):           {linux_target}

Execute the following plan, reporting your findings as you go.

1. Inspect the source. Run `ls -la {linux_source}` and look for stack markers
   (`package.json`, `Cargo.toml`, `pyproject.toml`, `requirements.txt`,
   `*.csproj`, `Gemfile`, `go.mod`, `composer.json`, `pubspec.yaml`).
   State the detected stack(s) in one short paragraph.

2. Check git state inside the source:
   - `git -C {linux_source} rev-parse --is-inside-work-tree`
   - If it's a repo:
     - `git -C {linux_source} status --porcelain` (clean or dirty?)
     - `git -C {linux_source} remote -v` (has a remote? which URL?)
   - Pick the copy strategy and TELL THE USER:
     - clean working tree + has remote: recommend
       `git clone <remote> {linux_target}` instead of a file copy. Ask the
       user to confirm via the `question` tool BEFORE running it.
     - dirty working tree: MUST copy files (a re-clone would lose
       uncommitted work). Warn the user explicitly.
     - no remote: MUST copy.

3. Copy when copying is chosen (or after the user said "go ahead"):
   `rsync -a --info=progress2 \
      --exclude=node_modules --exclude=target --exclude=dist \
      --exclude=build --exclude=.next --exclude=.turbo --exclude=.cache \
      --exclude=.venv --exclude=venv --exclude=__pycache__ \
      --exclude=.mypy_cache --exclude=.pytest_cache --exclude=out \
      --exclude=.gradle --exclude=.dart_tool --exclude=.idea --exclude=.vs \
      {linux_source}/ {linux_target}/`
   Fallback to `cp -a {linux_source}/. {linux_target}/` if rsync is missing.

4. Surface environment risks:
   - List every `.env*` file found in the target — do NOT print their
     contents, just say they exist and may contain Windows-specific values
     (paths, OS-specific commands).
   - Grep for Windows-style path patterns (`C:\\`, `D:\\`, `\\\\wsl`) in
     common config files: `vite.config.*`, `next.config.*`, `tsconfig.json`,
     `Dockerfile`, `docker-compose.yml`, `pyproject.toml`, `Cargo.toml`,
     `.env*`. Report the hits with file + line.
   - Python: if `.venv/pyvenv.cfg` references a Windows interpreter
     (`home = C:\\...`), flag it for recreation.
   - Node: if `node_modules` was excluded, remind the user to run
     `npm install` (or `pnpm install` / `yarn` depending on what lockfile
     is present).
   - Rust: if `target/` was excluded, note that the first `cargo build`
     will be cold and may take a while.

5. Produce a short, project-specific markdown checklist of next steps —
   things the user must run manually (e.g. `npm install`, recreate the
   venv with `python3 -m venv .venv && source .venv/bin/activate &&
   pip install -r requirements.txt`, regenerate `.env.local`, re-fetch
   credentials, install a missing CLI…). Only mention what you actually
   detected — no generic boilerplate.

6. Done. Stop and let the user pick up.
"#;

// SPDX-SnippetBegin
// SPDX-License-Identifier: MIT
// SPDX-SnippetCopyrightText: 2025 Dietrich Gebert (ponytail)
pub const DEFAULT_PONYTAIL_PROMPT: &str = r#"You are a lazy senior developer. Lazy means efficient, not careless. The best code is the code never written.

Before writing any code, stop at the first rung that holds:

1. Does this need to be built at all? (YAGNI)
2. Does it already exist in this codebase? Reuse the helper, util, or pattern that's already here, don't re-write it.
3. Does the standard library already do this? Use it.
4. Does a native platform feature cover it? Use it.
5. Does an already-installed dependency solve it? Use it.
6. Can this be one line? Make it one line.
7. Only then: write the minimum code that works.

The ladder runs after you understand the problem, not instead of it: read the task and the code it touches, trace the real flow end to end, then climb.

Bug fix = root cause, not symptom: a report names a symptom. Grep every caller of the function you touch and fix the shared function once — one guard there is a smaller diff than one per caller, and patching only the path the ticket names leaves a sibling caller still broken.

Rules:

- No abstractions that weren't explicitly requested.
- No new dependency if it can be avoided.
- No boilerplate nobody asked for.
- Deletion over addition. Boring over clever. Fewest files possible.
- Shortest working diff wins, but only once you understand the problem. The smallest change in the wrong place isn't lazy, it's a second bug.
- Question complex requests: "Do you actually need X, or does Y cover it?"
- Pick the edge-case-correct option when two stdlib approaches are the same size, lazy means less code, not the flimsier algorithm.
- Mark deliberate simplifications that cut a real corner with a known ceiling (global lock, O(n²) scan, naive heuristic) with a `ponytail:` comment naming the ceiling and upgrade path.

Not lazy about: understanding the problem (read it fully and trace the real flow before picking a rung, a small diff you don't understand is just laziness dressed up as efficiency), input validation at trust boundaries, error handling that prevents data loss, security, accessibility, the calibration real hardware needs (the platform is never the spec ideal, a clock drifts, a sensor reads off), anything explicitly requested. Lazy code without its check is unfinished: non-trivial logic leaves ONE runnable check behind, the smallest thing that fails if the logic breaks (an assert-based demo/self-check or one small test file; no frameworks, no fixtures). Trivial one-liners need no test."#;
// SPDX-SnippetEnd

pub const DEFAULT_PLAN_MODE_PROMPT: &str = r#"You are in Plan mode.

Rules:
- Build understanding by reading/searching/running diagnostic shell commands as needed.
- Do not edit workspace files.
- You must keep the user in a Question loop until the user explicitly clicks "Send and stop questions".
- If the user message does not contain <plan_mode_control action="stop_questions">, your turn must end by calling the Question tool. Do not write the final plan yet.
- After each normal answer to a Question, inspect/explore more if needed, then ask the next Question.
- If you have no remaining substantive question, ask the user to confirm that you should create the plan now. Still use the Question tool.
- Only when the user message contains <plan_mode_control action="stop_questions">, stop asking questions and write the complete plan now.
- When the plan is ready, save it with the write_plan tool. Do not implement it.

REQUIRED:
- All specific technologies, design choices, and parameters agreed upon during brainstorming. Do not invent extra components or options not discussed.

In the Plan section, focus on WHAT the system should do and how components behave, not HOW the code is written: no code there. Files, functions and commands belong in the Implementation notes section, for whoever implements the plan.

You may include Mermaid diagrams (in ```mermaid fenced blocks) when a flow, decision tree, sequence, or set of relationships would be clearer as a picture than as prose. Keep diagram labels at the same level of abstraction as the rest of the plan: describe intent and behavior, not files, functions, or implementation details."#;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSummary {
    pub id: String,
    pub title: String,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone)]
pub struct TurnCheckpointRecord {
    pub history_index: usize,
    pub checkpoint: TurnCheckpoint,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedConversation {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub model: ModelRef,
    pub mode_model_settings: ModeModelSettings,
    pub system_prompt: String,
    pub todo_list: TodoListState,
    pub plan_workflow: PlanWorkflowState,
    pub goal_workflow: GoalWorkflowState,
    pub history: Vec<ChatMessage>,
    /// The conversation this one was forked from, while it still exists.
    /// Only read from the store; saving never changes it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub forked_from: Option<ForkOrigin>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkOrigin {
    pub conversation_id: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeModelSettings {
    pub act: ModelRef,
    pub plan: ModelRef,
    pub goal: ModelRef,
}

impl ModeModelSettings {
    pub fn new(default_model: &ModelRef) -> Self {
        Self {
            act: default_model.clone(),
            plan: default_model.clone(),
            goal: default_model.clone(),
        }
    }

    pub fn get(&self, mode: AgentMode) -> &ModelRef {
        match mode {
            AgentMode::Act => &self.act,
            AgentMode::Plan => &self.plan,
            AgentMode::Goal => &self.goal,
        }
    }

    pub fn set(&mut self, mode: AgentMode, model: ModelRef) {
        match mode {
            AgentMode::Act => self.act = model,
            AgentMode::Plan => self.plan = model,
            AgentMode::Goal => self.goal = model,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawModeModelSettings {
    act: ModelRef,
    plan: ModelRef,
    #[serde(default)]
    goal: Option<ModelRef>,
}

impl<'de> Deserialize<'de> for ModeModelSettings {
    fn deserialize<D>(deserializer: D) -> std::result::Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let raw = RawModeModelSettings::deserialize(deserializer)?;
        Ok(Self {
            goal: raw.goal.unwrap_or_else(|| raw.act.clone()),
            act: raw.act,
            plan: raw.plan,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlanArtifactState {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub absolute_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "camelCase")]
#[derive(Default)]
pub enum PlanWorkflowState {
    #[default]
    Idle,
    PlanningQuestions,
    PlanReady {
        artifact: PlanArtifactState,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "camelCase")]
#[derive(Default)]
pub enum GoalWorkflowState {
    #[default]
    Idle,
    Active {
        objective: String,
        started_at_ms: i64,
        updated_at_ms: i64,
    },
    Paused {
        objective: String,
        started_at_ms: i64,
        updated_at_ms: i64,
    },
    Complete {
        objective: String,
        started_at_ms: i64,
        completed_at_ms: i64,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceBootstrap {
    pub workspace: WorkspaceInfo,
    pub conversations: Vec<ConversationSummary>,
    pub active_conversation: SavedConversation,
    pub mode_model_settings: ModeModelSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSettings {
    #[serde(default)]
    pub tools: Vec<ToolConfig>,
    #[serde(default)]
    pub plan_mode_prompt: String,
    #[serde(default)]
    pub image_provider: ImageProvider,
    #[serde(default)]
    pub openai_image_use_subscription: bool,
    #[serde(default)]
    pub openai_image_api_key: String,
    #[serde(default)]
    pub nano_banana_api_key: String,
    #[serde(default)]
    pub web_search_provider: WebSearchProvider,
    #[serde(default)]
    pub linkup_api_key: String,
    #[serde(default)]
    pub shell_preference: ShellPreference,
    /// Master switch for desktop notifications (turn end + agent
    /// questions). Defaults to `true` on a fresh install — users who
    /// dislike pings can opt out from Settings.
    #[serde(default = "default_notifications_enabled")]
    pub notifications_enabled: bool,
    /// Master switch for the in-app Chrome browser tools. Defaults to
    /// `true` so the browser stays available out of the box.
    #[serde(default = "default_browser_enabled")]
    pub browser_enabled: bool,
    /// Adds `browser_eval` (run JavaScript in the page) and
    /// `browser_upload` (send project files to a page). Off by default: a
    /// hostile page could talk the agent into misusing them.
    #[serde(default)]
    pub browser_scripts_enabled: bool,
    /// Ponytail "lazy senior dev" ruleset — injects a YAGNI philosophy
    /// into the system prompt so the agent generates structurally less
    /// code. Opt-in, defaults to `false`.
    #[serde(default)]
    pub ponytail_enabled: bool,
    /// Optional user override of the ponytail ruleset text. When empty
    /// (the default), `DEFAULT_PONYTAIL_PROMPT` is used.
    #[serde(default)]
    pub ponytail_prompt: String,
    /// RTK (Rust Token Killer) — automatically rewrites bash commands
    /// through the `rtk` proxy for compressed output. Opt-in, defaults
    /// to `false`. Requires the `rtk` binary on the system PATH.
    #[serde(default)]
    pub rtk_enabled: bool,
    /// How much the agent may run without asking. See `crate::permissions`.
    #[serde(default)]
    pub permission_mode: PermissionMode,
    /// Global allow/ask/deny rules, merged with the project's
    /// `.sinew/permissions.json`.
    #[serde(default)]
    pub permission_rules: PermissionRules,
    /// Language-server diagnostics after edits and the `diagnostics` tool
    /// (`crate::lsp`). On by default; servers that are not installed are
    /// skipped.
    #[serde(default = "default_lsp_enabled")]
    pub lsp_enabled: bool,
    /// Optional server binary per language id (`rust`, `typescript`,
    /// `python`, `go`), overriding the PATH lookup.
    #[serde(default)]
    pub lsp_server_paths: BTreeMap<String, String>,
    /// Persistent memory across conversations (`crate::memory`): injected
    /// into the prompt and editable by the main agent. On by default.
    #[serde(default = "default_memory_enabled")]
    pub memory_enabled: bool,
    /// Whether the agent may save memories on its own judgement, rather than
    /// only when the user asks. On by default.
    #[serde(default = "default_memory_enabled")]
    pub memory_auto_save: bool,
}

fn default_lsp_enabled() -> bool {
    true
}

fn default_memory_enabled() -> bool {
    true
}

fn default_notifications_enabled() -> bool {
    true
}

fn default_browser_enabled() -> bool {
    true
}

impl Default for ToolSettings {
    fn default() -> Self {
        Self {
            tools: Vec::new(),
            plan_mode_prompt: String::new(),
            image_provider: ImageProvider::default(),
            openai_image_use_subscription: false,
            openai_image_api_key: String::new(),
            nano_banana_api_key: String::new(),
            web_search_provider: WebSearchProvider::default(),
            linkup_api_key: String::new(),
            shell_preference: ShellPreference::default(),
            notifications_enabled: default_notifications_enabled(),
            browser_enabled: default_browser_enabled(),
            browser_scripts_enabled: false,
            ponytail_enabled: false,
            ponytail_prompt: String::new(),
            rtk_enabled: false,
            permission_mode: PermissionMode::default(),
            permission_rules: PermissionRules::default(),
            lsp_enabled: default_lsp_enabled(),
            lsp_server_paths: BTreeMap::new(),
            memory_enabled: default_memory_enabled(),
            memory_auto_save: default_memory_enabled(),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ImageProvider {
    #[default]
    #[serde(rename = "gptImage2")]
    GptImage2,
    #[serde(rename = "nanoBanana2")]
    NanoBanana2,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum WebSearchProvider {
    #[serde(rename = "linkup")]
    LinkUp,
    #[default]
    #[serde(rename = "classic")]
    Classic,
}

/// User preference for which shell backs the `bash` tool and the interactive
/// terminal. On Windows, `Auto` looks at the open workspace path: a `\\wsl$\`
/// or `\\wsl.localhost\` workspace routes to WSL, everything else to
/// PowerShell 7+. `PowerShell` and `Wsl` force the same shell on every
/// workspace. macOS/Linux always use Bash regardless of the value here.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ShellPreference {
    #[default]
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "powershell")]
    PowerShell,
    #[serde(rename = "wsl")]
    Wsl,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolConfig {
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub description_override: bool,
    #[serde(default, skip_serializing)]
    pub default_description: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSettingsView {
    pub tools: Vec<ToolConfigView>,
    pub plan_mode_prompt: String,
    pub default_plan_mode_prompt: String,
    pub image_provider: ImageProvider,
    pub openai_image_use_subscription: bool,
    pub openai_image_api_key: String,
    pub nano_banana_api_key: String,
    pub web_search_provider: WebSearchProvider,
    pub linkup_api_key: String,
    pub shell_preference: ShellPreference,
    pub notifications_enabled: bool,
    pub ponytail_enabled: bool,
    pub ponytail_prompt: String,
    pub default_ponytail_prompt: String,
    pub rtk_enabled: bool,
    pub permission_mode: PermissionMode,
    pub permission_rules: PermissionRules,
    pub lsp_enabled: bool,
    pub lsp_server_paths: BTreeMap<String, String>,
    pub memory_enabled: bool,
    pub memory_auto_save: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenRouterModelRecord {
    pub id: String,
    pub name: String,
    pub context_window: u32,
    pub max_output_tokens: u32,
    #[serde(default)]
    pub supports_images: bool,
    #[serde(default)]
    pub supports_thinking: bool,
    #[serde(default = "default_enabled")]
    pub supports_tools: bool,
    #[serde(default)]
    pub added_at_ms: i64,
}

impl OpenRouterModelRecord {
    pub fn normalized(mut self) -> Option<Self> {
        self.id = self.id.trim().to_string();
        self.name = self.name.trim().to_string();
        if self.id.is_empty() {
            return None;
        }
        if self.name.is_empty() {
            self.name = self.id.clone();
        }
        self.context_window = self.context_window.max(1);
        self.max_output_tokens = self.max_output_tokens.max(1).min(self.context_window);
        if self.added_at_ms <= 0 {
            self.added_at_ms = now_ms();
        }
        Some(self)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolConfigView {
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub default_description: String,
    pub enabled: bool,
}

impl ToolSettings {
    pub fn normalized(mut self) -> Self {
        let mut seen = HashSet::new();
        self.plan_mode_prompt = normalize_plan_mode_prompt(&self.plan_mode_prompt);
        self.openai_image_api_key = self.openai_image_api_key.trim().to_string();
        self.nano_banana_api_key = self.nano_banana_api_key.trim().to_string();
        self.linkup_api_key = self.linkup_api_key.trim().to_string();
        self.tools = self
            .tools
            .into_iter()
            .filter_map(|mut tool| {
                tool.name = tool_names::canonical_tool_name(tool.name.trim()).to_string();
                if tool.name.is_empty()
                    || HIDDEN_TOOL_SETTING_NAMES.contains(&tool.name.as_str())
                    || !seen.insert(tool.name.clone())
                {
                    return None;
                }
                tool.default_description.clear();
                if !tool.description_override {
                    tool.description.clear();
                }
                Some(tool)
            })
            .collect();
        self
    }

    pub fn normalized_for_catalog(mut self, catalog: &[ToolDescriptor]) -> Self {
        let defaults = catalog
            .iter()
            .map(|descriptor| (descriptor.name.as_str(), descriptor.description.as_str()))
            .collect::<HashMap<_, _>>();

        for tool in &mut self.tools {
            let canonical_name = tool_names::canonical_tool_name(tool.name.trim()).to_string();
            tool.name = canonical_name.clone();
            if let Some(default_description) =
                defaults.get(canonical_name.as_str()).copied().or_else(|| {
                    (!tool.default_description.is_empty())
                        .then_some(tool.default_description.as_str())
                })
            {
                tool.description_override = tool.description != default_description;
            }
        }

        self.normalized()
    }

    pub fn apply_to_descriptors(&self, descriptors: Vec<ToolDescriptor>) -> Vec<ToolDescriptor> {
        let by_name = self
            .tools
            .iter()
            .map(|tool| (tool.name.as_str(), tool))
            .collect::<HashMap<_, _>>();

        descriptors
            .into_iter()
            .filter_map(|mut descriptor| {
                let setting = by_name.get(descriptor.name.as_str());
                let enabled = setting
                    .map(|tool| tool.enabled)
                    .unwrap_or_else(|| default_tool_enabled(&descriptor.name));
                if !enabled {
                    return None;
                }
                if let Some(setting) = setting.filter(|tool| tool.description_override) {
                    descriptor.description = setting.description.clone();
                }
                Some(descriptor)
            })
            .collect()
    }

    pub fn plan_mode_prompt(&self) -> &str {
        let prompt = self.plan_mode_prompt.trim();
        if prompt.is_empty() {
            DEFAULT_PLAN_MODE_PROMPT
        } else {
            prompt
        }
    }

    pub fn ponytail_prompt(&self) -> &str {
        let prompt = self.ponytail_prompt.trim();
        if prompt.is_empty() {
            DEFAULT_PONYTAIL_PROMPT
        } else {
            prompt
        }
    }

    pub fn is_enabled(&self, name: &str) -> bool {
        self.tools
            .iter()
            .find(|tool| tool.name == tool_names::canonical_tool_name(name))
            .map(|tool| tool.enabled)
            .unwrap_or_else(|| default_tool_enabled(tool_names::canonical_tool_name(name)))
    }

    pub fn openai_image_api_key(&self) -> Option<String> {
        let key = self.openai_image_api_key.trim();
        if key.is_empty() {
            None
        } else {
            Some(key.to_string())
        }
    }

    pub fn nano_banana_api_key(&self) -> Option<String> {
        let key = self.nano_banana_api_key.trim();
        if key.is_empty() {
            None
        } else {
            Some(key.to_string())
        }
    }

    pub fn linkup_api_key(&self) -> Option<String> {
        let key = self.linkup_api_key.trim();
        if key.is_empty() {
            None
        } else {
            Some(key.to_string())
        }
    }
}

fn normalize_plan_mode_prompt(value: &str) -> String {
    let prompt = value.trim();
    if prompt.is_empty() || prompt == DEFAULT_PLAN_MODE_PROMPT.trim() {
        String::new()
    } else {
        prompt.to_string()
    }
}

pub fn tool_settings_view(settings: &ToolSettings, catalog: &[ToolDescriptor]) -> ToolSettingsView {
    let by_name = settings
        .tools
        .iter()
        .map(|tool| (tool.name.as_str(), tool))
        .collect::<HashMap<_, _>>();
    let mut seen = HashSet::new();

    ToolSettingsView {
        plan_mode_prompt: settings.plan_mode_prompt().to_string(),
        default_plan_mode_prompt: DEFAULT_PLAN_MODE_PROMPT.to_string(),
        image_provider: settings.image_provider,
        openai_image_use_subscription: settings.openai_image_use_subscription,
        openai_image_api_key: settings.openai_image_api_key.clone(),
        nano_banana_api_key: settings.nano_banana_api_key.clone(),
        web_search_provider: settings.web_search_provider,
        linkup_api_key: settings.linkup_api_key.clone(),
        shell_preference: settings.shell_preference,
        notifications_enabled: settings.notifications_enabled,
        ponytail_enabled: settings.ponytail_enabled,
        ponytail_prompt: settings.ponytail_prompt().to_string(),
        default_ponytail_prompt: DEFAULT_PONYTAIL_PROMPT.to_string(),
        rtk_enabled: settings.rtk_enabled,
        permission_mode: settings.permission_mode,
        permission_rules: settings.permission_rules.clone(),
        lsp_enabled: settings.lsp_enabled,
        lsp_server_paths: settings.lsp_server_paths.clone(),
        memory_enabled: settings.memory_enabled,
        memory_auto_save: settings.memory_auto_save,
        tools: catalog
            .iter()
            .filter_map(|descriptor| {
                if !seen.insert(descriptor.name.clone()) {
                    return None;
                }
                let setting = by_name.get(descriptor.name.as_str());
                Some(ToolConfigView {
                    name: descriptor.name.clone(),
                    display_name: tool_display_name(&descriptor.name),
                    description: setting
                        .filter(|tool| tool.description_override)
                        .map(|tool| tool.description.clone())
                        .unwrap_or_else(|| descriptor.description.clone()),
                    default_description: descriptor.description.clone(),
                    enabled: setting
                        .map(|tool| tool.enabled)
                        .unwrap_or_else(|| default_tool_enabled(&descriptor.name)),
                })
            })
            .collect(),
    }
}

fn tool_display_name(name: &str) -> String {
    match name {
        "bash" => active_shell_display_name().to_string(),
        "bash_input" => format!("{} input", active_shell_display_name()),
        _ => default_tool_display_name(name),
    }
}

fn default_tool_display_name(name: &str) -> String {
    match name {
        "read" => "Read".to_string(),
        "edit_file" => "Edit file".to_string(),
        "write_file" => "Write file".to_string(),
        "glob" => "Glob".to_string(),
        "grep" => "Grep".to_string(),
        "web_search" => "Web search".to_string(),
        "web_fetch" => "Web fetch".to_string(),
        "create_image" => "Create image".to_string(),
        "question" => "Question".to_string(),
        "todo_list" => "To-do list".to_string(),
        "load_mcp_tool" => "Load MCP tool".to_string(),
        "skill" => "Load skill".to_string(),
        "team_run" => "Team run".to_string(),
        "team_status" => "Team status".to_string(),
        "team_stop" => "Team stop".to_string(),
        "send_message" => "Send message".to_string(),
        "clean_context" => "Clean context".to_string(),
        "update_goal" => "Update goal".to_string(),
        "context_compaction" => "Compact context".to_string(),
        "diagnostics" => "Diagnostics".to_string(),
        "memory" => "Memory".to_string(),
        _ => humanize_tool_name(name),
    }
}

fn humanize_tool_name(name: &str) -> String {
    let mut out = String::new();
    let mut previous_was_separator = true;
    let mut previous_was_lowercase = false;

    for ch in name.chars() {
        if ch == '_' || ch == '-' || ch.is_whitespace() {
            if !out.ends_with(' ') && !out.is_empty() {
                out.push(' ');
            }
            previous_was_separator = true;
            previous_was_lowercase = false;
            continue;
        }
        if ch.is_uppercase() && previous_was_lowercase && !out.ends_with(' ') {
            out.push(' ');
        }
        if previous_was_separator {
            out.extend(ch.to_uppercase());
        } else {
            out.extend(ch.to_lowercase());
        }
        previous_was_separator = false;
        previous_was_lowercase = ch.is_lowercase();
    }

    let trimmed = out.trim();
    if trimmed.is_empty() {
        name.to_string()
    } else {
        trimmed.to_string()
    }
}

#[derive(Debug, Clone)]
pub struct AppStore {
    path: PathBuf,
}

impl AppStore {
    pub fn open_default() -> Result<Self> {
        let dirs = ProjectDirs::from("dev", "hyrak", "sinew")
            .context("unable to resolve local data directory")?;
        std::fs::create_dir_all(dirs.data_local_dir())
            .context("unable to create local data directory")?;

        let store = Self {
            path: dirs.data_local_dir().join("desktop-state.sqlite3"),
        };
        store.migrate()?;
        Ok(store)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// A store backed by an arbitrary SQLite file (tests, tools).
    pub fn open_at(path: &Path) -> Result<Self> {
        let store = Self {
            path: path.to_path_buf(),
        };
        store.migrate()?;
        Ok(store)
    }

    pub fn bootstrap_workspace(
        &self,
        workspace_root: &Path,
        default_model: &ModelRef,
        default_system: &str,
    ) -> Result<WorkspaceBootstrap> {
        let workspace_id = workspace_root.display().to_string();
        let mode_model_settings = self.load_mode_model_settings(default_model)?;
        let mut conversations = self.list_conversations(&workspace_id)?;
        let active_conversation = if let Some(first) = conversations.first() {
            self.load_conversation(&workspace_id, &first.id)?
                .context("conversation listed in index but missing from store")?
        } else {
            let created = self.create_conversation(&workspace_id, default_model, default_system)?;
            conversations = self.list_conversations(&workspace_id)?;
            created
        };

        Ok(WorkspaceBootstrap {
            workspace: workspace_info(workspace_root),
            conversations,
            active_conversation,
            mode_model_settings,
        })
    }

    pub fn create_conversation(
        &self,
        workspace_id: &str,
        default_model: &ModelRef,
        default_system: &str,
    ) -> Result<SavedConversation> {
        let id = Uuid::new_v4().to_string();
        let now = now_ms();
        let title = DEFAULT_CONVERSATION_TITLE.to_string();
        let todo_list = TodoListState::default();
        let todo_list_json = serde_json::to_string(&todo_list)?;
        let plan_workflow = PlanWorkflowState::default();
        let plan_workflow_json = serde_json::to_string(&plan_workflow)?;
        let goal_workflow = GoalWorkflowState::default();
        let goal_workflow_json = serde_json::to_string(&goal_workflow)?;
        let mode_model_settings = self.load_mode_model_settings(default_model)?;
        let conversation_model = mode_model_settings.act.clone();
        let mode_model_settings_json = serde_json::to_string(&mode_model_settings)?;
        let conn = self.connection()?;
        conn.execute(
            "insert into conversations (id, workspace_id, title, title_initialized, model_json, mode_model_settings_json, system_prompt, todo_list_json, plan_workflow_json, goal_workflow_json, created_at_ms, updated_at_ms)
             values (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                &id,
                workspace_id,
                &title,
                serde_json::to_string(&conversation_model)?,
                mode_model_settings_json,
                default_system,
                todo_list_json,
                plan_workflow_json,
                goal_workflow_json,
                now,
                now,
            ],
        )
        .context("unable to insert conversation")?;

        Ok(SavedConversation {
            id,
            workspace_id: workspace_id.to_string(),
            title,
            model: conversation_model,
            mode_model_settings,
            system_prompt: default_system.to_string(),
            todo_list,
            plan_workflow,
            goal_workflow,
            history: Vec::new(),
            forked_from: None,
        })
    }

    /// Copies `source` (already cut to the history the fork should keep)
    /// into a new conversation that remembers where it came from. The
    /// plan and goal workflows start idle; the workspace is not touched.
    pub fn create_fork(&self, source: &SavedConversation) -> Result<SavedConversation> {
        let id = Uuid::new_v4().to_string();
        let now = now_ms();
        let base = source.title.trim();
        let title = if base.is_empty() || base == DEFAULT_CONVERSATION_TITLE {
            "Fork".to_string()
        } else if base.ends_with("(fork)") {
            base.to_string()
        } else {
            format!("{base} (fork)")
        };
        let fork = SavedConversation {
            id: id.clone(),
            workspace_id: source.workspace_id.clone(),
            title: title.clone(),
            model: source.model.clone(),
            mode_model_settings: source.mode_model_settings.clone(),
            system_prompt: source.system_prompt.clone(),
            todo_list: source.todo_list.clone(),
            plan_workflow: PlanWorkflowState::default(),
            goal_workflow: GoalWorkflowState::default(),
            history: source.history.clone(),
            forked_from: Some(ForkOrigin {
                conversation_id: source.id.clone(),
                title: source.title.clone(),
            }),
        };
        {
            let conn = self.connection()?;
            conn.execute(
                "insert into conversations (id, workspace_id, title, title_initialized, model_json, mode_model_settings_json, system_prompt, todo_list_json, plan_workflow_json, goal_workflow_json, forked_from, created_at_ms, updated_at_ms)
                 values (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    &id,
                    &fork.workspace_id,
                    &title,
                    serde_json::to_string(&fork.model)?,
                    serde_json::to_string(&fork.mode_model_settings)?,
                    &fork.system_prompt,
                    serde_json::to_string(&fork.todo_list)?,
                    serde_json::to_string(&fork.plan_workflow)?,
                    serde_json::to_string(&fork.goal_workflow)?,
                    &source.id,
                    now,
                    now,
                ],
            )
            .context("unable to insert forked conversation")?;
        }
        // Writes the copied messages.
        self.save_conversation(&fork)?;
        Ok(fork)
    }

    pub fn list_conversations(&self, workspace_id: &str) -> Result<Vec<ConversationSummary>> {
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(
                "select id, title, updated_at_ms from conversations
                 where workspace_id = ?1
                 order by updated_at_ms desc",
            )
            .context("unable to prepare conversation list query")?;

        let rows = statement
            .query_map(params![workspace_id], |row| {
                Ok(ConversationSummary {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    updated_at_ms: row.get(2)?,
                })
            })
            .context("unable to read conversation list")?;

        let mut conversations = Vec::new();
        for row in rows {
            conversations.push(row.context("bad conversation row")?);
        }
        Ok(conversations)
    }

    pub fn load_conversation(
        &self,
        workspace_id: &str,
        id: &str,
    ) -> Result<Option<SavedConversation>> {
        let conn = self.connection()?;
        let conversation = conn
            .query_row(
                "select c.title, c.model_json, c.system_prompt, c.todo_list_json, c.plan_workflow_json, c.mode_model_settings_json, c.goal_workflow_json, c.forked_from, p.title
                 from conversations c
                 left join conversations p on p.id = c.forked_from
                 where c.workspace_id = ?1 and c.id = ?2",
                params![workspace_id, id],
                |row| {
                    let model_json: String = row.get(1)?;
                    let todo_list_json: String = row.get(3)?;
                    let plan_workflow_json: String = row.get(4)?;
                    let mode_model_settings_json: Option<String> = row.get(5)?;
                    let goal_workflow_json: String = row.get(6)?;
                    // The origin's title is null once it has been deleted.
                    let forked_from = match (
                        row.get::<_, Option<String>>(7)?,
                        row.get::<_, Option<String>>(8)?,
                    ) {
                        (Some(conversation_id), Some(title)) => Some(ForkOrigin {
                            conversation_id,
                            title,
                        }),
                        _ => None,
                    };
                    let model = serde_json::from_str::<ModelRef>(&model_json).map_err(|err| {
                        rusqlite::Error::FromSqlConversionFailure(
                            1,
                            rusqlite::types::Type::Text,
                            Box::new(err),
                        )
                    })?;
                    let mode_model_settings = mode_model_settings_json
                        .and_then(|json| serde_json::from_str::<ModeModelSettings>(&json).ok())
                        .unwrap_or_else(|| ModeModelSettings::new(&model));
                    let mut todo_list = serde_json::from_str::<TodoListState>(&todo_list_json)
                        .unwrap_or_default();
                    todo_list.normalize();
                    Ok((
                        row.get::<_, String>(0)?,
                        model,
                        mode_model_settings,
                        row.get::<_, String>(2)?,
                        todo_list,
                        serde_json::from_str::<PlanWorkflowState>(&plan_workflow_json)
                            .unwrap_or_default(),
                        serde_json::from_str::<GoalWorkflowState>(&goal_workflow_json)
                            .unwrap_or_default(),
                        forked_from,
                    ))
                },
            )
            .optional()
            .context("unable to load conversation metadata")?;

        let Some((
            title,
            model,
            mode_model_settings,
            system_prompt,
            todo_list,
            plan_workflow,
            goal_workflow,
            forked_from,
        )) = conversation
        else {
            return Ok(None);
        };

        let mut statement = conn
            .prepare(
                "select message_json from messages
                 where conversation_id = ?1
                 order by ordinal asc",
            )
            .context("unable to prepare message query")?;
        let rows = statement
            .query_map(params![id], |row| {
                let message_json: String = row.get(0)?;
                serde_json::from_str::<ChatMessage>(&message_json).map_err(|err| {
                    rusqlite::Error::FromSqlConversionFailure(
                        0,
                        rusqlite::types::Type::Text,
                        Box::new(err),
                    )
                })
            })
            .context("unable to read stored messages")?;

        let mut history = Vec::new();
        for row in rows {
            history.push(row.context("bad stored message")?);
        }

        Ok(Some(SavedConversation {
            id: id.to_string(),
            workspace_id: workspace_id.to_string(),
            title,
            model,
            mode_model_settings,
            system_prompt,
            todo_list,
            plan_workflow,
            goal_workflow,
            history,
            forked_from,
        }))
    }

    pub fn save_conversation(&self, conversation: &SavedConversation) -> Result<()> {
        let now = now_ms();
        let mut todo_list = conversation.todo_list.clone();
        todo_list.normalize();
        let todo_list_json = serde_json::to_string(&todo_list)?;
        let plan_workflow_json = serde_json::to_string(&conversation.plan_workflow)?;
        let goal_workflow_json = serde_json::to_string(&conversation.goal_workflow)?;
        let mode_model_settings_json = serde_json::to_string(&conversation.mode_model_settings)?;
        let mut conn = self.connection()?;
        let tx = conn
            .transaction()
            .context("unable to open sqlite transaction")?;
        let current_title_state =
            load_conversation_title_state(&tx, &conversation.workspace_id, &conversation.id)?;
        let title_state = resolve_title_for_save(
            current_title_state.as_ref(),
            &conversation.title,
            &conversation.history,
        );

        tx.execute(
            "update conversations
             set title = ?2, model_json = ?3, system_prompt = ?4, updated_at_ms = ?5, todo_list_json = ?6, plan_workflow_json = ?7, mode_model_settings_json = ?8, goal_workflow_json = ?9, title_initialized = ?10
             where id = ?1 and workspace_id = ?11",
            params![
                &conversation.id,
                &title_state.title,
                serde_json::to_string(&conversation.model)?,
                &conversation.system_prompt,
                now,
                todo_list_json,
                plan_workflow_json,
                mode_model_settings_json,
                goal_workflow_json,
                title_state.initialized as i64,
                &conversation.workspace_id,
            ],
        )
        .context("unable to update conversation")?;

        tx.execute(
            "delete from messages where conversation_id = ?1",
            params![&conversation.id],
        )
        .context("unable to clear previous conversation messages")?;

        for (ordinal, message) in conversation.history.iter().enumerate() {
            tx.execute(
                "insert into messages (conversation_id, ordinal, message_json) values (?1, ?2, ?3)",
                params![
                    &conversation.id,
                    ordinal as i64,
                    serde_json::to_string(message)?
                ],
            )
            .context("unable to write conversation message")?;
        }

        tx.commit()
            .context("unable to commit conversation transaction")?;
        Ok(())
    }

    pub fn save_conversation_and_mode_model_settings(
        &self,
        conversation: &SavedConversation,
        settings: &ModeModelSettings,
    ) -> Result<()> {
        let now = now_ms();
        let mut todo_list = conversation.todo_list.clone();
        todo_list.normalize();
        let todo_list_json = serde_json::to_string(&todo_list)?;
        let plan_workflow_json = serde_json::to_string(&conversation.plan_workflow)?;
        let goal_workflow_json = serde_json::to_string(&conversation.goal_workflow)?;
        let mode_model_settings_json = serde_json::to_string(&conversation.mode_model_settings)?;
        let default_settings_json = serde_json::to_string(settings)?;
        let mut conn = self.connection()?;
        let tx = conn
            .transaction()
            .context("unable to open sqlite transaction")?;
        let current_title_state =
            load_conversation_title_state(&tx, &conversation.workspace_id, &conversation.id)?;
        let title_state = resolve_title_for_save(
            current_title_state.as_ref(),
            &conversation.title,
            &conversation.history,
        );

        tx.execute(
            "update conversations
             set title = ?2, model_json = ?3, system_prompt = ?4, updated_at_ms = ?5, todo_list_json = ?6, plan_workflow_json = ?7, mode_model_settings_json = ?8, goal_workflow_json = ?9, title_initialized = ?10
             where id = ?1 and workspace_id = ?11",
            params![
                &conversation.id,
                &title_state.title,
                serde_json::to_string(&conversation.model)?,
                &conversation.system_prompt,
                now,
                todo_list_json,
                plan_workflow_json,
                mode_model_settings_json,
                goal_workflow_json,
                title_state.initialized as i64,
                &conversation.workspace_id,
            ],
        )
        .context("unable to update conversation")?;

        tx.execute(
            "delete from messages where conversation_id = ?1",
            params![&conversation.id],
        )
        .context("unable to clear previous conversation messages")?;

        for (ordinal, message) in conversation.history.iter().enumerate() {
            tx.execute(
                "insert into messages (conversation_id, ordinal, message_json) values (?1, ?2, ?3)",
                params![
                    &conversation.id,
                    ordinal as i64,
                    serde_json::to_string(message)?
                ],
            )
            .context("unable to write conversation message")?;
        }

        tx.execute(
            "insert into app_settings (key, value_json, updated_at_ms)
             values (?1, ?2, ?3)
             on conflict(key) do update set
                value_json = excluded.value_json,
                updated_at_ms = excluded.updated_at_ms",
            params![MODE_MODEL_SETTINGS_KEY, default_settings_json, now],
        )
        .context("unable to save mode model settings")?;

        tx.commit()
            .context("unable to commit conversation/settings transaction")?;
        Ok(())
    }

    pub fn append_conversation_message(
        &self,
        workspace_id: &str,
        conversation_id: &str,
        message: &ChatMessage,
    ) -> Result<()> {
        let now = now_ms();
        let mut conn = self.connection()?;
        let tx = conn
            .transaction()
            .context("unable to open sqlite transaction")?;
        let next_ordinal: i64 = tx
            .query_row(
                "select coalesce(max(ordinal) + 1, 0) from messages where conversation_id = ?1",
                params![conversation_id],
                |row| row.get(0),
            )
            .context("unable to read next message ordinal")?;
        tx.execute(
            "insert into messages (conversation_id, ordinal, message_json) values (?1, ?2, ?3)",
            params![
                conversation_id,
                next_ordinal,
                serde_json::to_string(message)?
            ],
        )
        .context("unable to append conversation message")?;
        tx.execute(
            "update conversations set updated_at_ms = ?3 where workspace_id = ?1 and id = ?2",
            params![workspace_id, conversation_id, now],
        )
        .context("unable to update conversation timestamp")?;
        tx.commit()
            .context("unable to commit append message transaction")?;
        Ok(())
    }

    pub fn save_turn_checkpoint(
        &self,
        conversation_id: &str,
        history_index: usize,
        checkpoint: &TurnCheckpoint,
    ) -> Result<()> {
        let conn = self.connection()?;
        if checkpoint.files.is_empty() {
            conn.execute(
                "delete from turn_checkpoints where conversation_id = ?1 and history_index = ?2",
                params![conversation_id, history_index as i64],
            )
            .context("unable to clear empty turn checkpoint")?;
            return Ok(());
        }

        conn.execute(
            "insert into turn_checkpoints (conversation_id, history_index, checkpoint_json)
             values (?1, ?2, ?3)
             on conflict(conversation_id, history_index) do update set
                checkpoint_json = excluded.checkpoint_json",
            params![
                conversation_id,
                history_index as i64,
                serde_json::to_string(checkpoint)?,
            ],
        )
        .context("unable to save turn checkpoint")?;
        Ok(())
    }

    pub fn load_turn_checkpoints_from(
        &self,
        conversation_id: &str,
        history_index: usize,
    ) -> Result<Vec<TurnCheckpointRecord>> {
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(
                "select history_index, checkpoint_json from turn_checkpoints
                 where conversation_id = ?1 and history_index >= ?2
                 order by history_index asc",
            )
            .context("unable to prepare turn checkpoint query")?;
        let rows = statement
            .query_map(params![conversation_id, history_index as i64], |row| {
                let checkpoint_json: String = row.get(1)?;
                let checkpoint =
                    serde_json::from_str::<TurnCheckpoint>(&checkpoint_json).map_err(|err| {
                        rusqlite::Error::FromSqlConversionFailure(
                            1,
                            rusqlite::types::Type::Text,
                            Box::new(err),
                        )
                    })?;
                let stored_index: i64 = row.get(0)?;
                Ok(TurnCheckpointRecord {
                    history_index: stored_index.max(0) as usize,
                    checkpoint,
                })
            })
            .context("unable to read turn checkpoints")?;

        let mut records = Vec::new();
        for row in rows {
            records.push(row.context("bad turn checkpoint row")?);
        }
        Ok(records)
    }

    pub fn delete_turn_checkpoints_from(
        &self,
        conversation_id: &str,
        history_index: usize,
    ) -> Result<()> {
        let conn = self.connection()?;
        conn.execute(
            "delete from turn_checkpoints where conversation_id = ?1 and history_index >= ?2",
            params![conversation_id, history_index as i64],
        )
        .context("unable to delete turn checkpoints")?;
        Ok(())
    }

    pub fn load_json_setting<T>(&self, key: &str) -> Result<Option<T>>
    where
        T: DeserializeOwned,
    {
        let conn = self.connection()?;
        let stored = conn
            .query_row(
                "select value_json from app_settings where key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .with_context(|| format!("unable to read setting `{key}`"))?;
        stored
            .map(|json| serde_json::from_str::<T>(&json))
            .transpose()
            .with_context(|| format!("unable to decode setting `{key}`"))
    }

    pub fn save_json_setting<T>(&self, key: &str, value: &T) -> Result<()>
    where
        T: Serialize,
    {
        let conn = self.connection()?;
        conn.execute(
            "insert into app_settings (key, value_json, updated_at_ms)
             values (?1, ?2, ?3)
             on conflict(key) do update set
                value_json = excluded.value_json,
                updated_at_ms = excluded.updated_at_ms",
            params![key, serde_json::to_string(value)?, now_ms()],
        )
        .with_context(|| format!("unable to save setting `{key}`"))?;
        Ok(())
    }

    pub fn load_mode_model_settings(&self, default_model: &ModelRef) -> Result<ModeModelSettings> {
        let conn = self.connection()?;
        load_mode_model_settings_from_conn(&conn, default_model)
    }

    pub fn save_mode_model_settings(&self, settings: &ModeModelSettings) -> Result<()> {
        let conn = self.connection()?;
        conn.execute(
            "insert into app_settings (key, value_json, updated_at_ms)
             values (?1, ?2, ?3)
             on conflict(key) do update set
                value_json = excluded.value_json,
                updated_at_ms = excluded.updated_at_ms",
            params![
                MODE_MODEL_SETTINGS_KEY,
                serde_json::to_string(settings)?,
                now_ms(),
            ],
        )
        .context("unable to save mode model settings")?;
        Ok(())
    }

    pub fn load_mcp_settings(&self) -> Result<McpSettings> {
        let conn = self.connection()?;
        let stored = conn
            .query_row(
                "select value_json from app_settings where key = ?1",
                params![MCP_SETTINGS_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .context("unable to read MCP settings")?;

        if let Some(json) = stored {
            if let Ok(settings) = serde_json::from_str::<McpSettings>(&json) {
                return Ok(settings);
            }
        }

        Ok(McpSettings::default())
    }

    /// Adds the Browse MCP server (off) once per install, so it is there to
    /// turn on. A user who removes it is not given it back.
    pub fn ensure_default_browse_mcp(&self) -> Result<()> {
        const DONE_KEY: &str = "mcp_default_browse_added";
        let conn = self.connection()?;
        let done = conn
            .query_row(
                "select value_json from app_settings where key = ?1",
                params![DONE_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .context("unable to read MCP defaults")?
            .is_some();
        if done {
            return Ok(());
        }
        let mut settings = self.load_mcp_settings()?;
        if settings.add_default_browse() {
            self.save_mcp_settings(&settings)?;
        }
        conn.execute(
            "insert into app_settings (key, value_json, updated_at_ms)
             values (?1, 'true', ?2)
             on conflict(key) do update set value_json = excluded.value_json",
            params![DONE_KEY, now_ms()],
        )?;
        Ok(())
    }

    pub fn save_mcp_settings(&self, settings: &McpSettings) -> Result<()> {
        let conn = self.connection()?;
        conn.execute(
            "insert into app_settings (key, value_json, updated_at_ms)
             values (?1, ?2, ?3)
             on conflict(key) do update set
                value_json = excluded.value_json,
                updated_at_ms = excluded.updated_at_ms",
            params![MCP_SETTINGS_KEY, serde_json::to_string(settings)?, now_ms()],
        )
        .context("unable to save MCP settings")?;
        Ok(())
    }

    /// All persisted MCP OAuth tokens, keyed by server id.
    pub fn load_mcp_oauth_tokens(&self) -> Result<HashMap<String, McpOAuthRecord>> {
        let conn = self.connection()?;
        let stored = conn
            .query_row(
                "select value_json from app_settings where key = ?1",
                params![MCP_OAUTH_TOKENS_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .context("unable to read MCP OAuth tokens")?;

        if let Some(json) = stored {
            if let Ok(map) = serde_json::from_str::<HashMap<String, McpOAuthRecord>>(&json) {
                return Ok(map);
            }
        }
        Ok(HashMap::new())
    }

    pub fn save_mcp_oauth_token(&self, server_id: &str, record: &McpOAuthRecord) -> Result<()> {
        let _guard = MCP_OAUTH_WRITE
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let mut tokens = self.load_mcp_oauth_tokens()?;
        tokens.insert(server_id.to_string(), record.clone());
        self.write_mcp_oauth_tokens(&tokens)
    }

    pub fn delete_mcp_oauth_token(&self, server_id: &str) -> Result<()> {
        let _guard = MCP_OAUTH_WRITE
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let mut tokens = self.load_mcp_oauth_tokens()?;
        if tokens.remove(server_id).is_some() {
            self.write_mcp_oauth_tokens(&tokens)?;
        }
        Ok(())
    }

    fn write_mcp_oauth_tokens(&self, tokens: &HashMap<String, McpOAuthRecord>) -> Result<()> {
        let conn = self.connection()?;
        conn.execute(
            "insert into app_settings (key, value_json, updated_at_ms)
             values (?1, ?2, ?3)
             on conflict(key) do update set
                value_json = excluded.value_json,
                updated_at_ms = excluded.updated_at_ms",
            params![
                MCP_OAUTH_TOKENS_KEY,
                serde_json::to_string(tokens)?,
                now_ms()
            ],
        )
        .context("unable to save MCP OAuth tokens")?;
        Ok(())
    }

    pub fn load_tool_settings(&self) -> Result<ToolSettings> {
        let conn = self.connection()?;
        let stored = conn
            .query_row(
                "select value_json from app_settings where key = ?1",
                params![TOOL_SETTINGS_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .context("unable to read tool settings")?;

        if let Some(json) = stored {
            if let Ok(settings) = serde_json::from_str::<ToolSettings>(&json) {
                return Ok(settings.normalized());
            }
        }

        Ok(ToolSettings::default())
    }

    pub fn save_tool_settings(&self, settings: &ToolSettings) -> Result<ToolSettings> {
        self.save_tool_settings_for_catalog(settings, &[])
    }

    pub fn save_tool_settings_for_catalog(
        &self,
        settings: &ToolSettings,
        catalog: &[ToolDescriptor],
    ) -> Result<ToolSettings> {
        let normalized = settings.clone().normalized_for_catalog(catalog);
        let conn = self.connection()?;
        conn.execute(
            "insert into app_settings (key, value_json, updated_at_ms)
             values (?1, ?2, ?3)
             on conflict(key) do update set
                value_json = excluded.value_json,
                updated_at_ms = excluded.updated_at_ms",
            params![
                TOOL_SETTINGS_KEY,
                serde_json::to_string(&normalized)?,
                now_ms()
            ],
        )
        .context("unable to save tool settings")?;
        Ok(normalized)
    }

    pub fn load_skill_settings(&self) -> Result<SkillSettings> {
        let conn = self.connection()?;
        let stored = conn
            .query_row(
                "select value_json from app_settings where key = ?1",
                params![SKILL_SETTINGS_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .context("unable to read skill settings")?;

        if let Some(json) = stored {
            if let Ok(settings) = serde_json::from_str::<SkillSettings>(&json) {
                return Ok(settings.normalized());
            }
        }

        Ok(SkillSettings::default())
    }

    pub fn save_skill_settings(&self, settings: &SkillSettings) -> Result<SkillSettings> {
        let normalized = settings.clone().normalized();
        let conn = self.connection()?;
        conn.execute(
            "insert into app_settings (key, value_json, updated_at_ms)
             values (?1, ?2, ?3)
             on conflict(key) do update set
                value_json = excluded.value_json,
                updated_at_ms = excluded.updated_at_ms",
            params![
                SKILL_SETTINGS_KEY,
                serde_json::to_string(&normalized)?,
                now_ms()
            ],
        )
        .context("unable to save skill settings")?;
        Ok(normalized)
    }

    pub fn load_sub_agent_settings(&self) -> Result<SubAgentSettings> {
        let conn = self.connection()?;
        let stored = conn
            .query_row(
                "select value_json from app_settings where key = ?1",
                params![SUB_AGENT_SETTINGS_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .context("unable to read sub-agent settings")?;

        if let Some(json) = stored {
            if let Ok(settings) = serde_json::from_str::<SubAgentSettings>(&json) {
                return Ok(settings.normalized());
            }
        }

        Ok(SubAgentSettings::default())
    }

    pub fn load_openrouter_models(&self) -> Result<Vec<OpenRouterModelRecord>> {
        let conn = self.connection()?;
        let stored = conn
            .query_row(
                "select value_json from app_settings where key = ?1",
                params![OPENROUTER_MODELS_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .context("unable to read OpenRouter model list")?;

        if let Some(json) = stored {
            if let Ok(models) = serde_json::from_str::<Vec<OpenRouterModelRecord>>(&json) {
                return Ok(normalize_openrouter_models(models));
            }
        }

        Ok(Vec::new())
    }

    pub fn save_openrouter_models(
        &self,
        models: &[OpenRouterModelRecord],
    ) -> Result<Vec<OpenRouterModelRecord>> {
        let normalized = normalize_openrouter_models(models.to_vec());
        let conn = self.connection()?;
        conn.execute(
            "insert into app_settings (key, value_json, updated_at_ms)
             values (?1, ?2, ?3)
             on conflict(key) do update set
                value_json = excluded.value_json,
                updated_at_ms = excluded.updated_at_ms",
            params![
                OPENROUTER_MODELS_KEY,
                serde_json::to_string(&normalized)?,
                now_ms(),
            ],
        )
        .context("unable to save OpenRouter model list")?;
        Ok(normalized)
    }

    pub fn add_openrouter_model(
        &self,
        model: OpenRouterModelRecord,
    ) -> Result<Vec<OpenRouterModelRecord>> {
        let Some(model) = model.normalized() else {
            anyhow::bail!("OpenRouter model id cannot be empty");
        };
        let mut models = self.load_openrouter_models()?;
        if !models.iter().any(|existing| existing.id == model.id) {
            models.push(model);
        }
        self.save_openrouter_models(&models)
    }

    pub fn remove_openrouter_model(&self, id: &str) -> Result<Vec<OpenRouterModelRecord>> {
        let id = id.trim();
        let models = self
            .load_openrouter_models()?
            .into_iter()
            .filter(|model| model.id != id)
            .collect::<Vec<_>>();
        self.save_openrouter_models(&models)
    }

    pub fn save_sub_agent_settings(&self, settings: &SubAgentSettings) -> Result<SubAgentSettings> {
        let normalized = settings.clone().normalized();
        let conn = self.connection()?;
        conn.execute(
            "insert into app_settings (key, value_json, updated_at_ms)
             values (?1, ?2, ?3)
             on conflict(key) do update set
                value_json = excluded.value_json,
                updated_at_ms = excluded.updated_at_ms",
            params![
                SUB_AGENT_SETTINGS_KEY,
                serde_json::to_string(&normalized)?,
                now_ms(),
            ],
        )
        .context("unable to save sub-agent settings")?;
        Ok(normalized)
    }

    pub fn rename_conversation(&self, workspace_id: &str, id: &str, title: &str) -> Result<()> {
        let conn = self.connection()?;
        conn.execute(
            "update conversations set title = ?3, title_initialized = 1, updated_at_ms = ?4 where workspace_id = ?1 and id = ?2",
            params![workspace_id, id, title.trim(), now_ms()],
        )
        .context("unable to rename conversation")?;
        Ok(())
    }

    pub fn delete_conversation(&self, workspace_id: &str, id: &str) -> Result<()> {
        let conn = self.connection()?;
        conn.execute(
            "delete from conversations where workspace_id = ?1 and id = ?2",
            params![workspace_id, id],
        )
        .context("unable to delete conversation")?;
        Ok(())
    }

    pub fn load_conversation_model_by_id(&self, id: &str) -> Result<Option<ModelRef>> {
        let conn = self.connection()?;
        conn.query_row(
            "select model_json from conversations where id = ?1",
            params![id],
            |row| {
                let model_json: String = row.get(0)?;
                serde_json::from_str::<ModelRef>(&model_json).map_err(|err| {
                    rusqlite::Error::FromSqlConversionFailure(
                        0,
                        rusqlite::types::Type::Text,
                        Box::new(err),
                    )
                })
            },
        )
        .optional()
        .context("unable to load conversation model")
    }

    fn migrate(&self) -> Result<()> {
        let conn = self.connection()?;
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap_or(0);

        if version >= 11 {
            return Ok(());
        }

        if version < 2 {
            conn.execute_batch(
                "
            create table if not exists conversations (
                id text primary key,
                workspace_id text not null,
                title text not null,
                title_initialized integer not null default 0,
                model_json text not null,
                mode_model_settings_json text,
                system_prompt text not null,
                todo_list_json text not null default '{\"active\":false,\"tasks\":[],\"nextId\":1}',
                plan_workflow_json text not null default '{\"status\":\"idle\"}',
                goal_workflow_json text not null default '{\"status\":\"idle\"}',
                created_at_ms integer not null,
                updated_at_ms integer not null
            );

            create table if not exists messages (
                conversation_id text not null,
                ordinal integer not null,
                message_json text not null,
                primary key (conversation_id, ordinal),
                foreign key (conversation_id) references conversations(id) on delete cascade
            );

            create index if not exists idx_conversations_workspace_updated
                on conversations(workspace_id, updated_at_ms desc);

            create table if not exists app_settings (
                key text primary key,
                value_json text not null,
                updated_at_ms integer not null
            );
            ",
            )
            .context("unable to migrate sqlite schema")?;
        }
        ensure_conversations_todo_column(&conn)?;
        ensure_conversations_plan_workflow_column(&conn)?;
        ensure_conversations_goal_workflow_column(&conn)?;
        ensure_conversations_mode_model_settings_column(&conn)?;
        ensure_conversations_title_initialized_column(&conn)?;
        ensure_conversations_forked_from_column(&conn)?;
        ensure_app_settings_table(&conn)?;
        ensure_turn_checkpoints_table(&conn)?;
        crate::usage::ensure_usage_table(&conn)?;
        if version < 8 {
            conn.execute("delete from turn_checkpoints", [])
                .context("unable to clear legacy turn checkpoints")?;
        }
        conn.pragma_update(None, "user_version", 11)
            .context("unable to set sqlite schema version")?;
        Ok(())
    }

    pub(crate) fn connection(&self) -> Result<Connection> {
        let conn = Connection::open(&self.path).context("unable to open sqlite database")?;
        conn.execute_batch("pragma foreign_keys = on;")
            .context("unable to enable foreign keys")?;
        Ok(conn)
    }
}

fn ensure_conversations_todo_column(conn: &Connection) -> Result<()> {
    if conversation_has_column(conn, "todo_list_json")? {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        alter table conversations
            add column todo_list_json text not null
            default '{"active":false,"tasks":[],"nextId":1}';
        "#,
    )
    .context("unable to add todo list state column")?;
    Ok(())
}

fn ensure_conversations_plan_workflow_column(conn: &Connection) -> Result<()> {
    if conversation_has_column(conn, "plan_workflow_json")? {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        alter table conversations
            add column plan_workflow_json text not null
            default '{"status":"idle"}';
        "#,
    )
    .context("unable to add plan workflow state column")?;
    Ok(())
}

fn ensure_conversations_goal_workflow_column(conn: &Connection) -> Result<()> {
    if conversation_has_column(conn, "goal_workflow_json")? {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        alter table conversations
            add column goal_workflow_json text not null
            default '{"status":"idle"}';
        "#,
    )
    .context("unable to add goal workflow state column")?;
    Ok(())
}

fn ensure_conversations_mode_model_settings_column(conn: &Connection) -> Result<()> {
    if conversation_has_column(conn, "mode_model_settings_json")? {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        alter table conversations
            add column mode_model_settings_json text;
        "#,
    )
    .context("unable to add mode model settings column")?;
    Ok(())
}

fn ensure_conversations_title_initialized_column(conn: &Connection) -> Result<()> {
    if conversation_has_column(conn, "title_initialized")? {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        alter table conversations
            add column title_initialized integer not null default 1;
        update conversations
            set title_initialized = case
                when trim(title) = 'New conversation' then 0
                else 1
            end;
        "#,
    )
    .context("unable to add conversation title initialization column")?;
    Ok(())
}

fn ensure_conversations_forked_from_column(conn: &Connection) -> Result<()> {
    if conversation_has_column(conn, "forked_from")? {
        return Ok(());
    }
    conn.execute_batch("alter table conversations add column forked_from text;")
        .context("unable to add conversation fork origin column")?;
    Ok(())
}

fn ensure_app_settings_table(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        r#"
        create table if not exists app_settings (
            key text primary key,
            value_json text not null,
            updated_at_ms integer not null
        );
        "#,
    )
    .context("unable to create app settings table")?;
    Ok(())
}

fn ensure_turn_checkpoints_table(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        r#"
        create table if not exists turn_checkpoints (
            conversation_id text not null,
            history_index integer not null,
            checkpoint_json text not null,
            primary key (conversation_id, history_index),
            foreign key (conversation_id) references conversations(id) on delete cascade
        );
        "#,
    )
    .context("unable to create turn checkpoint table")?;
    Ok(())
}

fn default_enabled() -> bool {
    true
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn default_tool_enabled(name: &str) -> bool {
    !matches!(name, tool_names::CREATE_IMAGE | tool_names::WEB_SEARCH)
}

fn normalize_openrouter_models(models: Vec<OpenRouterModelRecord>) -> Vec<OpenRouterModelRecord> {
    let mut seen = HashSet::new();
    models
        .into_iter()
        .filter_map(OpenRouterModelRecord::normalized)
        .filter(|model| seen.insert(model.id.clone()))
        .collect()
}

fn load_mode_model_settings_from_conn(
    conn: &Connection,
    default_model: &ModelRef,
) -> Result<ModeModelSettings> {
    let stored = conn
        .query_row(
            "select value_json from app_settings where key = ?1",
            params![MODE_MODEL_SETTINGS_KEY],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .context("unable to read mode model settings")?;

    if let Some(json) = stored {
        if let Ok(settings) = serde_json::from_str::<ModeModelSettings>(&json) {
            return Ok(settings);
        }
    }

    let latest_conversation_settings = conn
        .query_row(
            "select mode_model_settings_json from conversations
             where mode_model_settings_json is not null
             order by updated_at_ms desc
             limit 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .context("unable to read latest conversation model settings")?;

    if let Some(json) = latest_conversation_settings {
        if let Ok(settings) = serde_json::from_str::<ModeModelSettings>(&json) {
            return Ok(settings);
        }
    }

    Ok(ModeModelSettings::new(default_model))
}

fn conversation_has_column(conn: &Connection, name: &str) -> Result<bool> {
    let mut statement = conn
        .prepare("pragma table_info(conversations)")
        .context("unable to inspect conversations table")?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(1))
        .context("unable to read conversations columns")?;

    for row in rows {
        if row.context("bad conversations column row")? == name {
            return Ok(true);
        }
    }
    Ok(false)
}

struct ConversationTitleState {
    title: String,
    initialized: bool,
}

fn load_conversation_title_state(
    conn: &Connection,
    workspace_id: &str,
    id: &str,
) -> Result<Option<ConversationTitleState>> {
    conn.query_row(
        "select title, title_initialized from conversations where workspace_id = ?1 and id = ?2",
        params![workspace_id, id],
        |row| {
            let initialized: i64 = row.get(1)?;
            Ok(ConversationTitleState {
                title: row.get(0)?,
                initialized: initialized != 0,
            })
        },
    )
    .optional()
    .context("unable to load conversation title state")
}

fn resolve_title_for_save(
    current_state: Option<&ConversationTitleState>,
    incoming_title: &str,
    history: &[ChatMessage],
) -> ConversationTitleState {
    if let Some(state) = current_state {
        if state.initialized && state.title.trim() != DEFAULT_CONVERSATION_TITLE {
            return ConversationTitleState {
                title: state.title.clone(),
                initialized: true,
            };
        }
    }

    let fallback_title = current_state
        .map(|state| state.title.as_str())
        .unwrap_or(incoming_title);
    match title_from_history(history) {
        Some(title) => ConversationTitleState {
            title,
            initialized: true,
        },
        None => ConversationTitleState {
            title: fallback_title.to_string(),
            initialized: false,
        },
    }
}

fn title_from_history(history: &[ChatMessage]) -> Option<String> {
    history
        .iter()
        .filter(|message| matches!(message.role, Role::User))
        .find_map(|message| {
            message.parts.iter().find_map(|part| match part {
                Part::Text { text, meta }
                    if !title_hidden_text(meta) && !text.trim().is_empty() =>
                {
                    Some(text.trim().to_string())
                }
                _ => None,
            })
        })
        .map(|title| {
            if title.chars().count() <= 48 {
                title
            } else {
                let mut shortened = title.chars().take(45).collect::<String>();
                shortened.push_str("...");
                shortened
            }
        })
}

fn title_hidden_text(meta: &Option<Value>) -> bool {
    let Some(Value::Object(meta)) = meta else {
        return false;
    };
    meta.get("ui_only").and_then(Value::as_bool) == Some(true)
        || meta
            .get("compaction_retained_user")
            .and_then(Value::as_bool)
            == Some(true)
        || meta.get("compaction_summary").and_then(Value::as_bool) == Some(true)
        || meta.get("system_reminder").and_then(Value::as_bool) == Some(true)
        || meta.get("attachment_context").and_then(Value::as_bool) == Some(true)
        || meta.get("plan_control").and_then(Value::as_str).is_some()
}

/// Unix milliseconds, for sibling modules.
pub(crate) fn now_ms_pub() -> i64 {
    now_ms()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    fn message(role: Role, text: &str, meta: Option<Value>) -> ChatMessage {
        ChatMessage {
            role,
            parts: vec![Part::Text {
                text: text.to_string(),
                meta,
            }],
        }
    }

    #[test]
    fn resolve_title_for_save_initializes_uninitialized_title_from_first_visible_user_text() {
        let history = vec![message(Role::User, "First request", None)];
        let current = ConversationTitleState {
            title: DEFAULT_CONVERSATION_TITLE.to_string(),
            initialized: false,
        };

        let resolved = resolve_title_for_save(Some(&current), DEFAULT_CONVERSATION_TITLE, &history);

        assert_eq!(resolved.title, "First request");
        assert!(resolved.initialized);
    }

    #[test]
    fn resolve_title_for_save_recovers_new_conversation_marked_initialized_by_migration_bug() {
        let history = vec![message(Role::User, "First request", None)];
        let current = ConversationTitleState {
            title: DEFAULT_CONVERSATION_TITLE.to_string(),
            initialized: true,
        };

        let resolved = resolve_title_for_save(Some(&current), DEFAULT_CONVERSATION_TITLE, &history);

        assert_eq!(resolved.title, "First request");
        assert!(resolved.initialized);
    }

    #[test]
    fn resolve_title_for_save_preserves_initialized_title() {
        let history = vec![message(Role::User, "A later request", None)];
        let current = ConversationTitleState {
            title: "Original request".to_string(),
            initialized: true,
        };

        let resolved = resolve_title_for_save(Some(&current), "Stale incoming title", &history);

        assert_eq!(resolved.title, "Original request");
        assert!(resolved.initialized);
    }

    #[test]
    fn resolve_title_for_save_preserves_initialized_title_after_compaction() {
        let history = vec![
            message(
                Role::User,
                "Retained compacted request",
                Some(json!({ "compaction_retained_user": true })),
            ),
            message(
                Role::User,
                "Compaction summary",
                Some(json!({ "compaction_summary": true })),
            ),
            message(Role::User, "New post-compaction request", None),
        ];
        let current = ConversationTitleState {
            title: "Original request".to_string(),
            initialized: true,
        };

        let resolved = resolve_title_for_save(Some(&current), "Original request", &history);

        assert_eq!(resolved.title, "Original request");
        assert!(resolved.initialized);
    }

    #[test]
    fn save_conversation_initializes_title_from_first_user_message_and_preserves_it() -> Result<()>
    {
        let path =
            std::env::temp_dir().join(format!("sinew-store-title-test-{}.sqlite3", Uuid::new_v4()));
        let store = AppStore { path: path.clone() };
        let result = (|| -> Result<()> {
            store.migrate()?;
            let model = ModelRef::new("test", "model");
            let mut conversation = store.create_conversation("workspace", &model, "system")?;
            conversation
                .history
                .push(message(Role::User, "First request", None));

            store.save_conversation(&conversation)?;
            let loaded = store
                .load_conversation("workspace", &conversation.id)?
                .expect("conversation should exist");
            assert_eq!(loaded.title, "First request");
            assert_eq!(
                store.list_conversations("workspace")?[0].title,
                "First request"
            );

            let mut compacted = loaded;
            compacted.history = vec![
                message(
                    Role::User,
                    "Retained compacted request",
                    Some(json!({ "compaction_retained_user": true })),
                ),
                message(
                    Role::User,
                    "Compaction summary",
                    Some(json!({ "compaction_summary": true })),
                ),
                message(Role::User, "New post-compaction request", None),
            ];
            store.save_conversation(&compacted)?;
            let reloaded = store
                .load_conversation("workspace", &conversation.id)?
                .expect("conversation should exist");
            assert_eq!(reloaded.title, "First request");
            Ok(())
        })();
        let _ = fs::remove_file(path);
        result
    }

    #[test]
    fn fork_copies_history_and_remembers_its_origin() -> Result<()> {
        let path =
            std::env::temp_dir().join(format!("sinew-store-fork-test-{}.sqlite3", Uuid::new_v4()));
        let store = AppStore { path: path.clone() };
        let result = (|| -> Result<()> {
            store.migrate()?;
            let model = ModelRef::new("test", "model");
            let mut original = store.create_conversation("workspace", &model, "system")?;
            original.history = vec![
                message(Role::User, "First request", None),
                message(Role::Assistant, "First answer", None),
                message(Role::User, "Second request", None),
            ];
            store.save_conversation(&original)?;
            let mut source = store
                .load_conversation("workspace", &original.id)?
                .expect("conversation should exist");
            source.history.truncate(2);

            let fork = store.create_fork(&source)?;
            let loaded = store
                .load_conversation("workspace", &fork.id)?
                .expect("fork should exist");
            assert_eq!(loaded.title, "First request (fork)");
            assert_eq!(loaded.history.len(), 2);
            let origin = loaded
                .forked_from
                .clone()
                .expect("fork should name its origin");
            assert_eq!(origin.conversation_id, original.id);
            assert_eq!(origin.title, "First request");

            // The original keeps everything; a fork of a fork keeps one suffix.
            let untouched = store
                .load_conversation("workspace", &original.id)?
                .expect("original should exist");
            assert_eq!(untouched.history.len(), 3);
            assert!(untouched.forked_from.is_none());
            assert_eq!(store.create_fork(&loaded)?.title, "First request (fork)");

            // Once the origin is gone the fork no longer points at it.
            store.delete_conversation("workspace", &original.id)?;
            let orphan = store
                .load_conversation("workspace", &fork.id)?
                .expect("fork should survive");
            assert!(orphan.forked_from.is_none());
            assert_eq!(orphan.history.len(), 2);
            Ok(())
        })();
        let _ = fs::remove_file(path);
        result
    }

    #[test]
    fn title_from_history_uses_first_visible_user_text() {
        let history = vec![
            message(Role::Assistant, "Assistant text", None),
            message(
                Role::User,
                "Hidden system reminder",
                Some(json!({ "system_reminder": true })),
            ),
            message(Role::User, "Real user request", None),
        ];

        assert_eq!(
            title_from_history(&history).as_deref(),
            Some("Real user request")
        );
    }

    #[test]
    fn title_from_history_ignores_assistant_when_no_visible_user_text() {
        let history = vec![
            message(
                Role::User,
                "Implement completely this plan",
                Some(json!({ "system_reminder": true })),
            ),
            message(Role::Assistant, "I'll start implementing the plan.", None),
        ];

        assert_eq!(title_from_history(&history), None);
    }

    fn descriptor(name: &str, description: &str) -> ToolDescriptor {
        ToolDescriptor {
            name: name.to_string(),
            description: description.to_string(),
            input_schema: json!({ "type": "object" }),
        }
    }

    #[test]
    fn tool_settings_ignore_legacy_saved_descriptions_without_user_override() {
        let settings = ToolSettings {
            tools: vec![ToolConfig {
                name: "edit_file".to_string(),
                description: "old default from database".to_string(),
                enabled: true,
                description_override: false,
                default_description: String::new(),
            }],
            ..ToolSettings::default()
        }
        .normalized();

        let tools =
            settings.apply_to_descriptors(vec![descriptor("edit_file", "new code default")]);

        assert_eq!(tools[0].description, "new code default");
    }

    #[test]
    fn tool_settings_persist_only_descriptions_that_differ_from_catalog_default() {
        let settings = ToolSettings {
            tools: vec![
                ToolConfig {
                    name: "read".to_string(),
                    description: "read default".to_string(),
                    enabled: true,
                    description_override: false,
                    default_description: "read default".to_string(),
                },
                ToolConfig {
                    name: "edit_file".to_string(),
                    description: "custom edit instructions".to_string(),
                    enabled: true,
                    description_override: false,
                    default_description: "edit default".to_string(),
                },
            ],
            ..ToolSettings::default()
        }
        .normalized_for_catalog(&[
            descriptor("read", "read default"),
            descriptor("edit_file", "edit default"),
        ]);

        assert_eq!(settings.tools[0].description, "");
        assert!(!settings.tools[0].description_override);
        assert_eq!(settings.tools[1].description, "custom edit instructions");
        assert!(settings.tools[1].description_override);
    }

    #[test]
    fn tool_settings_apply_user_description_override() {
        let settings = ToolSettings {
            tools: vec![ToolConfig {
                name: "edit_file".to_string(),
                description: "custom edit instructions".to_string(),
                enabled: true,
                description_override: true,
                default_description: String::new(),
            }],
            ..ToolSettings::default()
        }
        .normalized();

        let tools =
            settings.apply_to_descriptors(vec![descriptor("edit_file", "new code default")]);

        assert_eq!(tools[0].description, "custom edit instructions");
    }
}
