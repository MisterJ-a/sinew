import { invoke } from "@tauri-apps/api/core";
import { localLinksInHelium } from "./localLinks";
import type {
  AttachmentInput,
  ActiveTurnReplay,
  ActiveTurnSummary,
  AgentMode,
  AnthropicProviderStatus,
  UnharnessedStatus,
  BrowserPick,
  BrowserViewTab,
  GithubRemoteChange,
  GithubRenameOutcome,
  ChatMessage,
  ClipboardImageAttachment,
  ContextEstimate,
  ConversationSummary,
  RemoteStatus,
  RewriteWorkspaceRestoreCheck,
  FileDocument,
  GitCreateWorktreeOutput,
  GitOperationResult,
  GitPullRequestOutput,
  GitRepositorySnapshot,
  GoogleProviderStatus,
  ImportSkillsResult,
  ImportSubAgentsOutput,
  InstalledSkill,
  KimiProviderStatus,
  MessageVisibility,
  McpLoginStatus,
  McpServerProbe,
  McpSettings,
  StartMcpLoginOutput,
  ModeModelSettings,
  DeepSeekProviderStatus,
  OpenCodeGoProviderStatus,
  ModelRef,
  OpenAiProviderStatus,
  ApprovalDecision,
  DiscoveredModels,
  McpMention,
  SlashCommand,
  LspServerStatus,
  QuotaSnapshot,
  UsageOverview,
  UsageSettings,
  UsageTotals,
  MemoryAction,
  MemoryChange,
  MemoryListing,
  MemoryScope,
  OpenRouterModel,
  OpenRouterModelSearchResult,
  OpenRouterProviderStatus,
  PlanControl,
  QuestionAnswer,
  SavedConversation,
  ServiceTier,
  ShellPreference,
  SkillSettings,
  StartAnthropicLoginOutput,
  StartGoogleLoginOutput,
  StartKimiLoginOutput,
  StartOpenAiLoginOutput,
  SubAgentSettings,
  TerminalCommandResult,
  TerminalPathResolution,
  TerminalSpawnResult,
  ThinkingLevel,
  ToolSettings,
  UpdateInfo,
  WorkspaceBootstrap,
  WorkspaceDeletedEntry,
  WorkspaceEntry,
  WorkspaceSearchResult,
} from "../types";

export const api = {
  openWorkspace(workspacePath: string) {
    return invoke<WorkspaceBootstrap>("open_workspace", {
      input: { workspacePath },
    });
  },
  seedRecentWorkspaces(
    entries: Array<{ path: string; name: string; lastOpenedMs: number }>,
  ) {
    return invoke<Array<{ path: string; name: string; lastOpenedMs: number }>>(
      "seed_recent_workspaces",
      { entries },
    );
  },
  defaultWslProjectsParent() {
    return invoke<string | null>("default_wsl_projects_parent");
  },
  gitSnapshot(workspacePath: string) {
    return invoke<GitRepositorySnapshot>("git_repository_snapshot_command", {
      input: { workspacePath },
    });
  },
  gitInit(workspacePath: string) {
    return invoke<GitRepositorySnapshot>("git_init_command", {
      input: { workspacePath },
    });
  },
  gitCreateWorktree(
    workspacePath: string,
    branchName: string,
    baseBranch: string | null,
    pushImmediately: boolean,
  ) {
    return invoke<GitCreateWorktreeOutput>("git_create_worktree_command", {
      input: { workspacePath, branchName, baseBranch, pushImmediately },
    });
  },
  gitRemoveWorktree(workspacePath: string, targetPath: string, force: boolean) {
    return invoke<GitOperationResult>("git_remove_worktree_command", {
      input: { workspacePath, targetPath, force },
    });
  },
  gitCreateBranch(
    workspacePath: string,
    branchName: string,
    baseBranch: string | null,
  ) {
    return invoke<GitOperationResult>("git_create_branch_command", {
      input: { workspacePath, branchName, baseBranch },
    });
  },
  gitDeleteBranch(
    workspacePath: string,
    branchName: string,
    force: boolean,
    deleteRemote: boolean,
  ) {
    return invoke<GitOperationResult>("git_delete_branch_command", {
      input: { workspacePath, branchName, force, deleteRemote },
    });
  },
  gitRenameBranch(
    workspacePath: string,
    oldName: string,
    newName: string,
    syncRemote: boolean,
  ) {
    return invoke<GitOperationResult>("git_rename_branch_command", {
      input: { workspacePath, oldName, newName, syncRemote },
    });
  },
  gitCommit(workspacePath: string, message: string, paths: string[]) {
    return invoke<GitOperationResult>("git_commit_command", {
      input: { workspacePath, message, paths },
    });
  },
  gitFindGithubRemotes(input: {
    oldOwner: string;
    newOwner: string;
    paths: string[];
    scanFolders: string[];
  }) {
    return invoke<GithubRemoteChange[]>("git_find_github_remotes_command", { input });
  },
  gitApplyGithubRename(input: {
    oldOwner: string;
    newOwner: string;
    targets: { repoPath: string; remote: string }[];
  }) {
    return invoke<GithubRenameOutcome[]>("git_apply_github_rename_command", { input });
  },
  gitPush(workspacePath: string) {
    return invoke<GitOperationResult>("git_push_command", {
      input: { workspacePath },
    });
  },
  gitPull(workspacePath: string) {
    return invoke<GitOperationResult>("git_pull_command", {
      input: { workspacePath },
    });
  },
  gitCreatePullRequest(
    workspacePath: string,
    title: string,
    body: string,
    targetBranch: string,
  ) {
    return invoke<GitPullRequestOutput>("git_create_pull_request_command", {
      input: { workspacePath, title, body, targetBranch },
    });
  },
  openNewWindow() {
    return invoke<void>("open_new_window");
  },
  /** Validate the source folder, create the target folder if missing,
   *  and return the Linux-side paths + the ready-to-send agent prompt
   *  for the "Migrate a Windows project to WSL" flow. */
  prepareMigrationTarget(input: { sourcePath: string; targetPath: string }) {
    return invoke<{
      sourceWindows: string;
      targetWindows: string;
      sourceLinux: string;
      targetLinux: string;
      targetExisted: boolean;
      targetWasNonEmpty: boolean;
      prompt: string;
    }>("prepare_migration_target", { input });
  },
  /** Open Settings / Remote in a dedicated secondary window. If a
   * window for that view is already open it is focused instead. */
  openSecondaryWindow(input: {
    view: "settings" | "remote";
    workspacePath?: string;
    section?: string;
  }) {
    return invoke<void>("open_secondary_window", { input });
  },
  resetWindowTitle() {
    return invoke<void>("reset_window_title");
  },
  watchWorkspace(workspacePath: string) {
    return invoke<void>("watch_workspace_command", {
      input: { workspacePath },
    });
  },
  unwatchWorkspace(workspacePath: string) {
    return invoke<boolean>("unwatch_workspace_command", {
      input: { workspacePath },
    });
  },
  listEntries(workspacePath: string, relativePath?: string) {
    return invoke<WorkspaceEntry[]>("list_workspace_entries_command", {
      input: { workspacePath, relativePath },
    });
  },
  listAllFiles(workspacePath: string) {
    return invoke<WorkspaceEntry[]>("list_workspace_files_command", {
      input: { workspacePath },
    });
  },
  searchWorkspace(workspacePath: string, query: string) {
    return invoke<WorkspaceSearchResult>("search_workspace_files_command", {
      input: { workspacePath, query },
    });
  },
  readFile(workspacePath: string, relativePath: string) {
    return invoke<FileDocument>("read_workspace_file_command", {
      input: { workspacePath, relativePath },
    });
  },
  writeFile(workspacePath: string, relativePath: string, content: string) {
    return invoke<FileDocument>("write_workspace_file_command", {
      input: { workspacePath, relativePath, content },
    });
  },
  // Save a pasted image into the workspace (same dir as the edited file) and
  // return the written file name, for inserting a `![](name)` markdown link.
  saveWorkspaceImage(
    workspacePath: string,
    dirRelativePath: string | null,
    mediaType: string,
    data: string,
    name?: string,
  ) {
    return invoke<string>("save_workspace_image_command", {
      input: { workspacePath, dirRelativePath, mediaType, data, name: name ?? null },
    });
  },
  createFile(workspacePath: string, targetRelativePath: string | null, name: string) {
    return invoke<WorkspaceEntry>("create_workspace_file_command", {
      input: { workspacePath, targetRelativePath, name },
    });
  },
  createDirectory(
    workspacePath: string,
    targetRelativePath: string | null,
    name: string,
  ) {
    return invoke<WorkspaceEntry>("create_workspace_directory_command", {
      input: { workspacePath, targetRelativePath, name },
    });
  },
  renameEntry(workspacePath: string, relativePath: string, newName: string) {
    return invoke<WorkspaceEntry>("rename_workspace_entry_command", {
      input: { workspacePath, relativePath, newName },
    });
  },
  deleteEntry(workspacePath: string, relativePath: string) {
    return invoke<void>("delete_workspace_entry_command", {
      input: { workspacePath, relativePath },
    });
  },
  trashEntry(workspacePath: string, relativePath: string) {
    return invoke<WorkspaceDeletedEntry>("trash_workspace_entry_command", {
      input: { workspacePath, relativePath },
    });
  },
  restoreDeletedEntries(
    workspacePath: string,
    entries: WorkspaceDeletedEntry[],
  ) {
    return invoke<WorkspaceEntry[]>("restore_workspace_deleted_entries_command", {
      input: { workspacePath, entries },
    });
  },
  revealEntry(workspacePath: string, relativePath: string) {
    return invoke<void>("reveal_workspace_entry_command", {
      input: { workspacePath, relativePath },
    });
  },
  revealAbsolutePath(path: string) {
    return invoke<void>("reveal_absolute_path_command", {
      input: { path },
    });
  },
  resolveTerminalPath(workspacePath: string, rawPath: string) {
    return invoke<TerminalPathResolution>("resolve_terminal_path_command", {
      input: { workspacePath, rawPath },
    });
  },
  readExternalFile(path: string) {
    return invoke<FileDocument>("read_external_file_command", {
      input: { path },
    });
  },
  deleteSkill(workspacePath: string, path: string) {
    return invoke<void>("delete_skill_command", {
      input: { workspacePath, path },
    });
  },
  createSkill(workspacePath: string) {
    return invoke<{ name: string; skills: InstalledSkill[] }>(
      "create_skill_command",
      { input: { workspacePath } },
    );
  },
  importSkills(workspacePath: string, provider: "claude" | "codex") {
    return invoke<ImportSkillsResult>("import_skills_command", {
      input: { workspacePath, provider },
    });
  },
  updateSkillContent(workspacePath: string, path: string, content: string) {
    return invoke<{ name: string; skills: InstalledSkill[] }>(
      "update_skill_content_command",
      { input: { workspacePath, path, content } },
    );
  },
  browseSetupStatus() {
    return invoke<{ configured: boolean; enabled: boolean }>("browse_setup_status");
  },
  enableBrowseMcp() {
    return invoke<McpSettings>("enable_browse_mcp");
  },
  browserViewStart(workspacePath: string) {
    return invoke<number>("browser_view_start", { input: { workspacePath } });
  },
  browserViewStop(workspacePath: string, viewId: number) {
    return invoke<void>("browser_view_stop", { input: { workspacePath, viewId } });
  },
  browserViewInput(workspacePath: string, event: Record<string, unknown>) {
    return invoke<void>("browser_view_input", { input: { workspacePath, event } });
  },
  browserViewNavigate(workspacePath: string, target: string) {
    return invoke<void>("browser_view_navigate", { input: { workspacePath, target } });
  },
  browserViewTabs(workspacePath: string) {
    return invoke<BrowserViewTab[]>("browser_view_tabs", { input: { workspacePath } });
  },
  browserViewSwitchTab(workspacePath: string, tab: string) {
    return invoke<void>("browser_view_switch_tab", { input: { workspacePath, tab } });
  },
  tunnelStatus() {
    return invoke<{ installed: boolean; tunnels: { port: number; url: string }[] }>("tunnel_status");
  },
  tunnelInstall() {
    return invoke<void>("tunnel_install");
  },
  tunnelStart(port: number) {
    return invoke<{ port: number; url: string }>("tunnel_start", { input: { port } });
  },
  tunnelStop(port: number) {
    return invoke<void>("tunnel_stop", { input: { port } });
  },
  browserViewPick(workspacePath: string, x: number, y: number, capture: boolean) {
    return invoke<BrowserPick | null>("browser_view_pick", {
      input: { workspacePath, x, y, capture },
    });
  },
  openExternalUrl(url: string) {
    return invoke<void>("open_external_url_command", {
      input: { url, localInHelium: localLinksInHelium() },
    });
  },
  openPathWithDefaultApp(path: string) {
    return invoke<void>("open_path_with_default_app_command", {
      input: { path },
    });
  },
  copyFileToPath(sourcePath: string, destinationPath: string) {
    return invoke<void>("copy_file_to_path_command", {
      input: { sourcePath, destinationPath },
    });
  },
  copyEntries(
    workspacePath: string,
    sources: string[],
    targetRelativePath: string | null,
    cut: boolean,
  ) {
    return invoke<WorkspaceEntry[]>("copy_workspace_entries_command", {
      input: { workspacePath, sources, targetRelativePath, cut },
    });
  },
  importPaths(
    workspacePath: string,
    sources: string[],
    targetRelativePath?: string,
  ) {
    return invoke<{ sourcePath: string; relativePath: string }[]>(
      "import_workspace_paths_command",
      { input: { workspacePath, sources, targetRelativePath } },
    );
  },
  readClipboardFilePaths() {
    return invoke<string[]>("read_clipboard_file_paths_command");
  },
  saveClipboardImage(
    workspacePath: string,
    name: string | null,
    mediaType: string,
    data: string,
  ) {
    return invoke<ClipboardImageAttachment>(
      "save_clipboard_image_attachment_command",
      {
        input: { workspacePath, name, mediaType, data },
      },
    );
  },
  listConversations(workspacePath: string) {
    return invoke<ConversationSummary[]>("list_conversations", {
      input: { workspacePath },
    });
  },
  createConversation(workspacePath: string) {
    return invoke<WorkspaceBootstrap>("create_conversation", {
      input: { workspacePath },
    });
  },
  loadConversation(workspacePath: string, conversationId: string) {
    return invoke<SavedConversation>("load_conversation", {
      input: { workspacePath, conversationId },
    });
  },
  forkConversation(
    workspacePath: string,
    conversationId: string,
    beforeHistoryIndex?: number,
  ) {
    return invoke<SavedConversation>("fork_conversation", {
      input: { workspacePath, conversationId, beforeHistoryIndex },
    });
  },
  renameConversation(
    workspacePath: string,
    conversationId: string,
    title: string,
  ) {
    return invoke<ConversationSummary[]>("rename_conversation", {
      input: { workspacePath, conversationId, title },
    });
  },
  deleteConversation(workspacePath: string, conversationId: string) {
    return invoke<WorkspaceBootstrap>("delete_conversation", {
      input: { workspacePath, conversationId },
    });
  },
  setConversationMode(
    workspacePath: string,
    conversationId: string,
    mode: AgentMode,
  ) {
    return invoke<SavedConversation>("set_conversation_mode", {
      input: { workspacePath, conversationId, mode },
    });
  },
  setConversationModelPreference(
    workspacePath: string,
    conversationId: string,
    mode: AgentMode,
    model: ModelRef,
    thinking: ThinkingLevel,
  ) {
    return invoke<ModeModelSettings>("set_conversation_model_preference", {
      input: { workspacePath, conversationId, mode, model, thinking },
    });
  },
  listMcpSettings() {
    return invoke<McpSettings>("list_mcp_settings");
  },
  listDefaultModeModelSettings() {
    return invoke<ModeModelSettings>("list_default_mode_model_settings");
  },
  getShellPreference() {
    return invoke<ShellPreference>("get_shell_preference");
  },
  setShellPreference(shellPreference: ShellPreference) {
    return invoke<ShellPreference>("set_shell_preference", {
      input: { shellPreference },
    });
  },
  saveMcpSettings(settings: McpSettings) {
    return invoke<McpSettings>("save_mcp_settings", {
      input: { settings },
    });
  },
  importMcpServers(filePath: string, format: "claude" | "codex") {
    return invoke<{
      settings: McpSettings;
      result: {
        imported: { name: string }[];
        skipped: { name: string; reason: string }[];
        sourcePath: string;
      };
    }>("import_mcp_servers_command", {
      input: { filePath, format },
    });
  },
  listToolSettings(workspacePath: string) {
    return invoke<ToolSettings>("list_tool_settings", {
      input: { workspacePath },
    });
  },
  saveToolSettings(workspacePath: string, settings: ToolSettings) {
    return invoke<ToolSettings>("save_tool_settings", {
      input: { workspacePath, settings },
    });
  },
  listSubAgentSettings() {
    return invoke<SubAgentSettings>("list_sub_agent_settings");
  },
  saveSubAgentSettings(settings: SubAgentSettings) {
    return invoke<SubAgentSettings>("save_sub_agent_settings", {
      input: { settings },
    });
  },
  importSubAgents(workspacePath: string, provider: "claude") {
    return invoke<ImportSubAgentsOutput>("import_sub_agents_command", {
      input: { workspacePath, provider },
    });
  },
  listConfiguredModelProviders() {
    return invoke<string[]>("list_configured_model_providers");
  },
  getOpenAiProviderStatus() {
    return invoke<OpenAiProviderStatus>("get_openai_provider_status");
  },
  startOpenAiOAuthLogin() {
    return invoke<StartOpenAiLoginOutput>("start_openai_oauth_login");
  },
  cancelOpenAiOAuthLogin() {
    return invoke<OpenAiProviderStatus>("cancel_openai_oauth_login");
  },
  disconnectOpenAiProvider() {
    return invoke<OpenAiProviderStatus>("disconnect_openai_provider");
  },
  getUnharnessedStatus() {
    return invoke<UnharnessedStatus>("get_unharnessed_status");
  },
  getAnthropicProviderStatus() {
    return invoke<AnthropicProviderStatus>("get_anthropic_provider_status");
  },
  startAnthropicOAuthLogin() {
    return invoke<StartAnthropicLoginOutput>("start_anthropic_oauth_login");
  },
  cancelAnthropicOAuthLogin() {
    return invoke<AnthropicProviderStatus>("cancel_anthropic_oauth_login");
  },
  disconnectAnthropicProvider() {
    return invoke<AnthropicProviderStatus>("disconnect_anthropic_provider");
  },
  getGoogleProviderStatus() {
    return invoke<GoogleProviderStatus>("get_google_provider_status");
  },
  startGoogleOAuthLogin() {
    return invoke<StartGoogleLoginOutput>("start_google_oauth_login");
  },
  cancelGoogleOAuthLogin() {
    return invoke<GoogleProviderStatus>("cancel_google_oauth_login");
  },
  disconnectGoogleProvider() {
    return invoke<GoogleProviderStatus>("disconnect_google_provider");
  },
  getKimiProviderStatus() {
    return invoke<KimiProviderStatus>("get_kimi_provider_status");
  },
  startKimiOAuthLogin() {
    return invoke<StartKimiLoginOutput>("start_kimi_oauth_login");
  },
  cancelKimiOAuthLogin() {
    return invoke<KimiProviderStatus>("cancel_kimi_oauth_login");
  },
  disconnectKimiProvider() {
    return invoke<KimiProviderStatus>("disconnect_kimi_provider");
  },
  getOpenRouterProviderStatus() {
    return invoke<OpenRouterProviderStatus>("get_openrouter_provider_status");
  },
  validateOpenRouterApiKey(apiKey: string) {
    return invoke<OpenRouterProviderStatus>("validate_openrouter_api_key", {
      input: { apiKey },
    });
  },
  disconnectOpenRouterProvider() {
    return invoke<OpenRouterProviderStatus>("disconnect_openrouter_provider");
  },
  getDeepSeekProviderStatus() {
    return invoke<DeepSeekProviderStatus>("get_deepseek_provider_status");
  },
  validateDeepSeekApiKey(apiKey: string) {
    return invoke<DeepSeekProviderStatus>("validate_deepseek_api_key", {
      input: { apiKey },
    });
  },
  disconnectDeepSeekProvider() {
    return invoke<DeepSeekProviderStatus>("disconnect_deepseek_provider");
  },
  getOpenCodeGoProviderStatus() {
    return invoke<OpenCodeGoProviderStatus>("get_opencode_go_provider_status");
  },
  validateOpenCodeGoApiKey(apiKey: string) {
    return invoke<OpenCodeGoProviderStatus>("validate_opencode_go_api_key", {
      input: { apiKey },
    });
  },
  disconnectOpenCodeGoProvider() {
    return invoke<OpenCodeGoProviderStatus>("disconnect_opencode_go_provider");
  },
  /// Live OpenCode Go model ids from the subscription's `/models` endpoint
  /// (falls back to the curated static list on the backend when offline).
  listOpencodeGoModels() {
    return invoke<string[]>("list_opencode_go_models");
  },
  /// Models each connected provider reports for the signed-in account
  /// (cached 6 h on the backend; `force` asks the providers again).
  listDiscoveredModels(force = false) {
    return invoke<DiscoveredModels>("list_discovered_models", { force });
  },
  listOpenRouterModels() {
    return invoke<OpenRouterModel[]>("list_openrouter_models");
  },
  searchOpenRouterModels(query: string) {
    return invoke<OpenRouterModelSearchResult[]>("search_openrouter_models", {
      input: { query },
    });
  },
  addOpenRouterModel(model: OpenRouterModelSearchResult) {
    return invoke<OpenRouterModel[]>("add_openrouter_model", {
      input: { model },
    });
  },
  removeOpenRouterModel(id: string) {
    return invoke<OpenRouterModel[]>("remove_openrouter_model", {
      input: { id },
    });
  },
  probeMcpTools() {
    return invoke<McpServerProbe[]>("probe_mcp_tools");
  },
  startMcpOAuthLogin(serverId: string) {
    return invoke<StartMcpLoginOutput>("start_mcp_oauth_login", { serverId });
  },
  pollMcpOAuthLogin() {
    return invoke<McpLoginStatus>("poll_mcp_oauth_login");
  },
  cancelMcpOAuthLogin() {
    return invoke<void>("cancel_mcp_oauth_login");
  },
  disconnectMcpOAuth(serverId: string) {
    return invoke<void>("disconnect_mcp_oauth", { serverId });
  },
  deleteMcpServer(serverId: string) {
    return invoke<McpSettings>("delete_mcp_server", { serverId });
  },
  listInstalledSkills(workspacePath: string) {
    return invoke<InstalledSkill[]>("list_installed_skills_command", {
      input: { workspacePath },
    });
  },
  saveSkillSettings(workspacePath: string, settings: SkillSettings) {
    return invoke<InstalledSkill[]>("save_skill_settings", {
      input: { workspacePath, settings },
    });
  },
  checkRewriteWorkspaceRestore(
    workspacePath: string,
    conversationId: string,
    historyIndex: number,
  ) {
    return invoke<RewriteWorkspaceRestoreCheck>("check_rewrite_workspace_restore", {
      input: { workspacePath, conversationId, historyIndex },
    });
  },
  sendMessage(
    workspacePath: string,
    conversationId: string,
    text: string,
    attachments: AttachmentInput[],
    model: ModelRef,
    thinking: ThinkingLevel,
    mode: AgentMode,
    serviceTier?: ServiceTier | null,
    rewriteFromHistoryIndex?: number,
    planControl?: PlanControl,
    messageVisibility?: MessageVisibility,
    revertWorkspaceChanges?: boolean,
    implementSkills?: string[],
  ) {
    return invoke<void>("send_message", {
      input: {
        workspacePath,
        conversationId,
        text,
        attachments,
        model,
        thinking,
        mode,
        serviceTier,
        rewriteFromHistoryIndex,
        planControl,
        messageVisibility,
        revertWorkspaceChanges,
        implementSkills,
      },
    });
  },
  compactConversation(
    workspacePath: string,
    conversationId: string,
    model: ModelRef,
    thinking: ThinkingLevel,
    serviceTier?: ServiceTier | null,
    instruction?: string,
  ) {
    return invoke<void>("compact_conversation", {
      input: { workspacePath, conversationId, model, thinking, serviceTier, instruction },
    });
  },
  listActiveTurns() {
    return invoke<ActiveTurnSummary[]>("list_active_turns");
  },
  replayActiveTurnEvents(
    workspacePath: string,
    conversationId: string,
    afterSequence?: number,
  ) {
    return invoke<ActiveTurnReplay>("replay_active_turn_events", {
      input: { workspacePath, conversationId, afterSequence },
    });
  },
  estimateContext(
    workspacePath: string,
    conversationId: string,
    text: string,
    attachments: AttachmentInput[],
    model: ModelRef,
    thinking: ThinkingLevel,
    mode: AgentMode,
    rewriteFromHistoryIndex?: number,
  ) {
    return invoke<ContextEstimate>("estimate_context", {
      input: {
        workspacePath,
        conversationId,
        text,
        attachments,
        model,
        thinking,
        mode,
        rewriteFromHistoryIndex,
      },
    });
  },
  estimateSubAgentContext(
    workspacePath: string,
    agentId: string,
    agentName: string | undefined,
    history: ChatMessage[],
    model: ModelRef,
    mode: AgentMode,
  ) {
    return invoke<ContextEstimate>("estimate_sub_agent_context", {
      input: {
        workspacePath,
        agentId,
        agentName,
        history,
        model,
        mode,
      },
    });
  },
  cancelTurn(workspacePath: string, conversationId: string) {
    return invoke<boolean>("cancel_turn", {
      input: { workspacePath, conversationId },
    });
  },
  answerQuestion(
    workspacePath: string,
    conversationId: string,
    toolCallId: string,
    answers: QuestionAnswer[],
    stopQuestions = false,
  ) {
    return invoke<boolean>("answer_question", {
      input: {
        workspacePath,
        conversationId,
        toolCallId,
        answers,
        stopQuestions,
      },
    });
  },
  listSlashCommands(workspacePath: string) {
    return invoke<SlashCommand[]>("list_slash_commands", { input: { workspacePath } });
  },
  /// Creates `.sinew/commands/<name>.md` from a template; returns its path.
  createSlashCommand(workspacePath: string, name: string) {
    return invoke<string>("create_slash_command", { input: { workspacePath, name } });
  },
  /// ~/.sinew/AGENTS.md: the user's instructions for every project.
  readGlobalInstructions() {
    return invoke<{ path: string; content: string }>("read_global_instructions");
  },
  saveGlobalInstructions(content: string) {
    return invoke<{ path: string; content: string }>("save_global_instructions", {
      input: { content },
    });
  },
  memoryList(workspacePath: string) {
    return invoke<MemoryListing>("memory_list", { input: { workspacePath } });
  },
  memoryApply(
    workspacePath: string,
    scope: MemoryScope,
    action: MemoryAction,
    id?: string,
    text?: string,
  ) {
    return invoke<MemoryChange>("memory_apply", {
      input: { workspacePath, scope, action, id, text },
    });
  },
  /// `file`: "user", "project" or "instructions" (~/.sinew/AGENTS.md).
  memoryFilePath(workspacePath: string, file: "user" | "project" | "instructions") {
    return invoke<string>("memory_file_path", { input: { workspacePath, file } });
  },
  usageOverview(days: number, utcOffsetMinutes: number) {
    return invoke<UsageOverview>("usage_overview", { input: { days, utcOffsetMinutes } });
  },
  /// Ask Claude / ChatGPT for their plan windows (throttled to once a minute).
  refreshPlanLimits() {
    return invoke<QuotaSnapshot[]>("refresh_plan_limits");
  },
  conversationUsage(conversationId: string) {
    return invoke<UsageTotals>("conversation_usage", { input: { conversationId } });
  },
  saveUsageSettings(settings: UsageSettings) {
    return invoke<UsageSettings>("save_usage_settings", { input: { settings } });
  },
  /// Re-fetch model prices from OpenRouter; returns their age in ms.
  refreshModelPrices() {
    return invoke<number | null>("refresh_model_prices");
  },
  exportUsageCsv(path: string, days: number) {
    return invoke<void>("export_usage_csv", { input: { path, days } });
  },
  lspStatus(workspacePath: string) {
    return invoke<LspServerStatus[]>("lsp_status", { input: { workspacePath } });
  },
  lspRestart(workspacePath: string) {
    return invoke<void>("lsp_restart", { input: { workspacePath } });
  },
  listMcpMentions() {
    return invoke<McpMention[]>("list_mcp_mentions");
  },
  /// Answer a permission prompt. `message` (deny only) is relayed to the agent.
  answerApproval(
    conversationId: string,
    toolCallId: string,
    decision: ApprovalDecision,
    message?: string,
  ) {
    return invoke<boolean>("answer_approval", {
      input: { conversationId, toolCallId, decision, message: message ?? null },
    });
  },
  rejectQuestion(
    workspacePath: string,
    conversationId: string,
    toolCallId: string,
  ) {
    return invoke<boolean>("reject_question", {
      input: { workspacePath, conversationId, toolCallId },
    });
  },
  stopAgentSwarm(
    workspacePath: string,
    conversationId: string,
    teamName?: string,
  ) {
    return invoke<string>("stop_agent_swarm_command", {
      input: { workspacePath, conversationId, teamName },
    });
  },
  runTerminalCommand(workspacePath: string, command: string) {
    return invoke<TerminalCommandResult>("run_terminal_command", {
      input: { workspacePath, command },
    });
  },
  spawnTerminal(
    workspacePath: string,
    sessionId: string,
    token: string,
    cols: number,
    rows: number,
    pixelWidth?: number,
    pixelHeight?: number,
  ) {
    return invoke<TerminalSpawnResult>("spawn_terminal", {
      input: {
        workspacePath,
        sessionId,
        token,
        cols,
        rows,
        pixelWidth,
        pixelHeight,
      },
    });
  },
  writeTerminal(sessionId: string, token: string, data: string) {
    return invoke<void>("write_terminal", {
      input: { sessionId, token, data },
    });
  },
  resizeTerminal(
    sessionId: string,
    token: string,
    cols: number,
    rows: number,
    pixelWidth?: number,
    pixelHeight?: number,
  ) {
    return invoke<void>("resize_terminal", {
      input: { sessionId, token, cols, rows, pixelWidth, pixelHeight },
    });
  },
  killTerminal(sessionId: string, token: string) {
    return invoke<boolean>("kill_terminal", {
      input: { sessionId, token },
    });
  },
  // ── Auto-updater ──────────────────────────────────────────────────────
  // Round-trips to the `tauri-plugin-updater` integration. Progress events
  // (`updater://progress`, `updater://finished`) are consumed by the
  // <UpdateBadge /> component via `@tauri-apps/api/event::listen`.
  checkForUpdate() {
    return invoke<UpdateInfo>("updater_check");
  },
  installUpdate() {
    return invoke<void>("updater_download_and_install");
  },
  restartForUpdate() {
    return invoke<void>("updater_restart");
  },
  currentAppVersion() {
    return invoke<string>("updater_current_version");
  },
  remoteGetStatus() {
    return invoke<RemoteStatus>("remote_get_status");
  },
  remoteSetEnabled(enabled: boolean, relayUrl?: string | null) {
    return invoke<RemoteStatus>("remote_set_enabled", {
      input: { enabled, relayUrl },
    });
  },
  remoteStartPairing() {
    return invoke<RemoteStatus>("remote_start_pairing");
  },
  remoteStopPairing() {
    return invoke<RemoteStatus>("remote_stop_pairing");
  },
  remoteRevokeDevice(deviceId: string) {
    return invoke<RemoteStatus>("remote_revoke_device", {
      input: { deviceId },
    });
  },
};
