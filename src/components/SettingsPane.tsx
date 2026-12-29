import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import { Icon } from "@iconify/react";
import { Wrench } from "lucide-react";
import { emit, listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { setLocalLinksInHelium, useLocalLinksInHelium } from "../lib/localLinks";
import { api } from "../lib/ipc";
import { canonicalToolName } from "../lib/tools";
import { Markdown } from "./chat/Markdown";
import { SinewMark } from "./SinewMark";
import { UsageSection } from "./UsageSection";
import { isWindowsPlatform } from "./WindowControls";
import {
  MODELS,
  PROVIDERS,
  THINKING_LEVELS,
  availableModelsForProviders,
  earlierModels,
  modelsForPicker,
  setEarlierModelEnabled,
  useEnabledEarlierModels,
  setUnharnessedOnly,
  useUnharnessedOnly,
  modelIdFromRef,
  modelRefFromId,
  modelRefWithThinking,
  sanitizeOpenRouterName,
  thinkingFromRef,
  type ModelEntry,
  type ModelId,
} from "../lib/models";
import type {
  AnthropicProviderStatus,
  UnharnessedStatus,
  DeepSeekProviderStatus,
  OpenCodeGoProviderStatus,
  GoogleProviderStatus,
  ImageProvider,
  InstalledSkill,
  KimiProviderStatus,
  McpEnvVar,
  McpServerConfig,
  McpServerProbe,
  McpSettings,
  OpenAiProviderStatus,
  DiscoveredModels,
  OpenRouterModel,
  OpenRouterModelSearchResult,
  OpenRouterProviderStatus,
  SkillSettings,
  SubAgentConfig,
  SubAgentSettings,
  PermissionMode,
  SlashCommand,
  LspServerStatus,
  MemoryEntry,
  MemoryListing,
  MemoryScope,
  PermissionRules,
  ShellPreference,
  ThinkingLevel,
  ToolConfig,
  ToolSettings,
  WebSearchProvider,
} from "../types";

function settingsStatusTone(status: string): "ok" | "error" {
  const lower = status.toLowerCase();
  if (
    status === "Saved" ||
    status === "Created" ||
    status === "Deleted" ||
    lower.startsWith("imported") ||
    lower.startsWith("nothing imported") ||
    lower.includes("already present") ||
    lower.includes("no skills found")
  ) {
    return "ok";
  }
  return "error";
}

function formatSkillDisplayPath(skill: InstalledSkill): string {
  const normalized = skill.absolutePath.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  const folder = parts.at(-2) ?? skill.name;
  return `${skill.rootLabel}/${folder}/SKILL.md`;
}

// ---- Skill thematic categorisation ----------------------------------
// Skills carry no formal category in their SKILL.md frontmatter, so we
// infer one from the skill's name + description with an ordered set of
// keyword rules. Order matters: the first rule that matches wins, so
// narrow / disambiguating topics (Security, Mobile, Testing) come before
// broad ones (AI, Frontend, Backend) that share vocabulary.
const SKILL_CATEGORIES = [
  "Frontend & Design",
  "Mobile",
  "Backend",
  "Database",
  "DevOps & Cloud",
  "Security",
  "Testing",
  "AI & Agents",
  "Data & ML",
  "Languages",
  "Docs & Writing",
  "Workflow",
  "Other",
] as const;
type SkillCategory = (typeof SKILL_CATEGORIES)[number];

// Rules are evaluated in declared order; first match wins. Frontend &
// Design comes first so a skill explicitly tied to a web interface
// ("design", "react", "tailwind", "figma"…) is classified there before
// generic words like "agent" or "ai" — which often appear inside English
// descriptions for unrelated topics — could pull it into AI & Agents.
const SKILL_CATEGORY_RULES: ReadonlyArray<[RegExp, SkillCategory]> = [
  [
    /\b(design|design-?system|design-?taste|brand|brandkit|typography|typeset|polish|colorize|animate|adapt|figma|stitch|impeccable|gpt-?taste|emil-?design|ui-?ux-?designer|ui-?ux-?pro|industrial-?brutalist|minimalist-?ui|frontend-?slides|web-?design|brand-?guidelines|mobile-?design|interactive-?portfolio|illustration|3d-?web|kpi-?dashboard|banner|canvas-?design|react|reactjs|next-?js|nextjs|nuxt|astro|svelte|vue|angular|tailwind|shadcn|radix|monaco|frontend|web-?artifacts|browser-?extension|html-?injection|form-?cro|landing|seo-?fundamentals|popup-?cro|signup-?flow|component-?library|wcag|aria|css|html)/i,
    "Frontend & Design",
  ],
  [
    /\b(pentest|exploit|vuln|cve|owasp|kerberos|xss|sql-?injection|csrf|ssrf|idor|burp|metasploit|shodan|wireshark|firewall|cybersec|security|hardening|harden|sast|dast|fuzz|reverse|malware|red-?team|active-directory|smtp-?penetration|ssh-?penetration|wordpress-?penetration|cloud-?pen|privilege-?escalation|threat-?model|attack-?tree|stride-?analysis)/i,
    "Security",
  ],
  [
    /\b(ios|android|flutter|react-?native|expo|mobile|swiftui|swift|kotlin|unity|godot|unreal)\b/i,
    "Mobile",
  ],
  [
    /\b(database|postgres|mysql|mongo|redis|prisma|sqlite|nosql|sqlmap|neon|supabase|clickhouse|cqrs|sql-?optim|sql-?pro|sql-?migrat|event-?stor|projection-?patterns|dbt|orm|graphify)/i,
    "Database",
  ],
  [
    /\b(test|tdd|jest|vitest|playwright|cypress|mock|e2e|qa|bats|evaluation|webapp-?testing|test-?automator|test-?fixing|verification-?before|sast|dast)/i,
    "Testing",
  ],
  [
    /\b(aws|gcp|azure|kubernet|k8s|docker|terraform|helm|deploy|ci-?cd|gitops|cloudflare|wrangler|workers|cloud|infra|devops|serverless|istio|linkerd|service-?mesh|mtls|prometheus|grafana|github-?actions|gitlab-?ci|circleci|nginx|loki)/i,
    "DevOps & Cloud",
  ],
  [
    /\b(data-?engineer|data-?scientist|data-?storytelling|data-?quality|spark|etl|warehouse|datalake|pandas|jupyter|ml-?engineer|machine-?learning|ml-?pipeline|mlops|rag|vector-?(database|search|index)|embedding|similarity-?search|hybrid-?search|airflow|computer-?vision)/i,
    "Data & ML",
  ],
  [
    /\b(ai-?(agent|wrapper|engineer|product)|llm|gpt-?(?!taste)|claude|anthropic|agent-?(orchestration|memory|tool|evaluation|manager|sdk)|prompt-?engineer|langchain|langgraph|mcp-?builder|context7|tool-?design|tool-?builder|voice-?agent|chatbot|copilot|model-?context|hugging-?face|crewai|llm-?app|rag-?implementation|rag-?engineer|autonomous-?agent|multi-?agent)/i,
    "AI & Agents",
  ],
  [
    /\b(api|backend|microservice|nest|fastapi|express|server-?management|grpc|graphql|rest-?api|monorepo|architect|cqrs|event-?sourc|saga-?orchestr|durable-?objects|workflow-?orchestration|distributed)/i,
    "Backend",
  ],
  [
    /\b(python-?pro|rust-?pro|golang-?pro|go-?concurrenc|typescript-?(pro|expert|advanced)|javascript-?(pro|mastery|testing)|java-?pro|c-?pro|cpp-?pro|csharp-?pro|ruby-?pro|php-?pro|scala-?pro|haskell-?pro|elixir-?pro|julia-?pro|posix-?shell|bash-?(pro|defensive|linux)|powershell-?windows|arm-?cortex|sql-?pro|dotnet)/i,
    "Languages",
  ],
  [
    /\b(docs-?architect|doc-?coauthoring|readme|copywriting|copy-?editing|tutorial|technical-?writing|beautiful-?prose|api-?documentation|reference-?builder|changelog|content-?marketer|content-?creator|social-?content|blog|markdown|writing|email-?sequence)/i,
    "Docs & Writing",
  ],
  [
    /\b(brainstorm|debug|refactor|workflow-?automation|planning|conductor|review|context-?(management|optimization|degradation)|onboard|commit|finishing-a-development|requesting-code-review|using-git|kaizen|clean-?code|systematic-?debug|track-?management|adapt|dispatching|parallel-?agents|tdd-?orchestrator|using-superpowers|writing-?plans|verification-?before-?completion)/i,
    "Workflow",
  ],
];

function categorizeSkill(skill: InstalledSkill): SkillCategory {
  const haystack = `${skill.name} ${skill.description ?? ""}`.toLowerCase();
  for (const [regex, category] of SKILL_CATEGORY_RULES) {
    if (regex.test(haystack)) return category;
  }
  return "Other";
}

type SkillGroup = {
  category: SkillCategory;
  skills: InstalledSkill[];
};

function groupSkillsByCategory(skills: InstalledSkill[]): SkillGroup[] {
  const buckets = new Map<SkillCategory, InstalledSkill[]>();
  for (const skill of skills) {
    const category = categorizeSkill(skill);
    const bucket = buckets.get(category);
    if (bucket) bucket.push(skill);
    else buckets.set(category, [skill]);
  }
  return SKILL_CATEGORIES.filter((cat) => buckets.has(cat)).map((category) => ({
    category,
    skills: buckets.get(category)!,
  }));
}

function formatSubAgentDisplayPath(agent: SubAgentConfig): string {
  if (!agent.sourcePath) return "Configured in Sinew";
  const normalized = agent.sourcePath.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  const file = parts.at(-1) ?? "agent.md";
  const agentsIdx = parts.lastIndexOf("agents");
  if (agentsIdx >= 0) {
    const prefix =
      agent.source === "workspace"
        ? ".claude/agents"
        : "~/.claude/agents";
    const rel = parts.slice(agentsIdx + 1, -1);
    return rel.length > 0 ? `${prefix}/${rel.join("/")}/${file}` : `${prefix}/${file}`;
  }
  return normalized;
}

function revealInFileManagerLabel(): string {
  const platform =
    typeof navigator !== "undefined" ? navigator.platform.toLowerCase() : "";
  if (platform.includes("mac")) return "Reveal in Finder";
  if (platform.includes("win")) return "Show in Explorer";
  return "Show in File Manager";
}

const EMPTY_SETTINGS: McpSettings = { servers: [] };
const FALLBACK_TOOL_SETTINGS: ToolSettings = {
  tools: [],
  planModePrompt: "",
  defaultPlanModePrompt: "",
  imageProvider: "gptImage2",
  openaiImageUseSubscription: false,
  openaiImageApiKey: "",
  nanoBananaApiKey: "",
  webSearchProvider: "classic",
  linkupApiKey: "",
  shellPreference: "auto",
  notificationsEnabled: true,
  ponytailEnabled: false,
  ponytailPrompt: "",
  defaultPonytailPrompt: "",
  rtkEnabled: false,
  permissionMode: "auto",
  permissionRules: { allow: [], ask: [], deny: [] },
  lspEnabled: true,
  lspServerPaths: {},
  memoryEnabled: true,
  memoryAutoSave: true,
  browserEnabled: true,
  browserScriptsEnabled: false,
};
const PROVIDERS_CHANGED_EVENT = "sinew:providers-changed";
const TOOL_SETTINGS_CHANGED_EVENT = "sinew:tool-settings-changed";
// The WSL shell option is only meaningful on Windows; elsewhere the `bash`
// tool and terminal always use the native shell.
const IS_WINDOWS = isWindowsPlatform();

type Props = {
  workspacePath: string;
  /// Section to open on; falls back to the URL's `section` parameter.
  initialSection?: string;
};

const SECTIONS = [
  "about",
  "providers",
  "tools",
  "mcp",
  "skills",
  "commands",
  "memory",
  "usage",
  "subagents",
] as const;
type Section = (typeof SECTIONS)[number];

export function SettingsPane({ workspacePath, initialSection }: Props) {
  const [section, setSection] = useState<Section>(() => {
    const requested =
      initialSection ?? new URLSearchParams(window.location.search).get("section");
    return SECTIONS.includes(requested as Section) ? (requested as Section) : "about";
  });
  const [settings, setSettings] = useState<McpSettings>(EMPTY_SETTINGS);
  const [savedJson, setSavedJson] = useState("");
  const [jsonText, setJsonText] = useState("");
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [mcpAdvancedOpen, setMcpAdvancedOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [probes, setProbes] = useState<McpServerProbe[]>([]);
  // Last known successful tool count per server id. We keep it across toggles
  // so that disabling a server doesn't make us forget how many tools it had.
  const [knownToolCounts, setKnownToolCounts] = useState<Record<string, number>>({});

  const [probing, setProbing] = useState(false);
  const [addServerOpen, setAddServerOpen] = useState(false);

  const [skills, setSkills] = useState<InstalledSkill[] | null>(null);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsSaving, setSkillsSaving] = useState(false);
  const [skillsDeleting, setSkillsDeleting] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [skillsStatus, setSkillsStatus] = useState<string | null>(null);
  const [savedSkillsJson, setSavedSkillsJson] = useState("");
  const [selectedSkillName, setSelectedSkillName] = useState<string | null>(null);
  const [skillFilter, setSkillFilter] = useState("");

  const [subAgentSettings, setSubAgentSettings] = useState<SubAgentSettings>({
    agents: [],
  });
  const [savedSubAgentJson, setSavedSubAgentJson] = useState("");
  const [subAgentsLoading, setSubAgentsLoading] = useState(false);
  const [subAgentsSaving, setSubAgentsSaving] = useState(false);
  const [subAgentsStatus, setSubAgentsStatus] = useState<string | null>(null);
  const [subAgentsError, setSubAgentsError] = useState<string | null>(null);
  const [selectedSubAgentId, setSelectedSubAgentId] = useState<string | null>(null);
  const [subAgentFilter, setSubAgentFilter] = useState("");

  const [toolSettings, setToolSettings] = useState<ToolSettings | null>(null);
  const [savedToolSettingsJson, setSavedToolSettingsJson] = useState("");
  const [toolsLoading, setToolsLoading] = useState(false);
  const [toolsSaving, setToolsSaving] = useState(false);
  const [toolsStatus, setToolsStatus] = useState<string | null>(null);

  const [openAiStatus, setOpenAiStatus] = useState<OpenAiProviderStatus | null>(null);
  const [anthropicStatus, setAnthropicStatus] = useState<AnthropicProviderStatus | null>(null);
  const [googleStatus, setGoogleStatus] = useState<GoogleProviderStatus | null>(null);
  const [kimiStatus, setKimiStatus] = useState<KimiProviderStatus | null>(null);
  const [deepSeekStatus, setDeepSeekStatus] = useState<DeepSeekProviderStatus | null>(null);
  const [openCodeGoStatus, setOpenCodeGoStatus] =
    useState<OpenCodeGoProviderStatus | null>(null);
  const [openRouterStatus, setOpenRouterStatus] = useState<OpenRouterProviderStatus | null>(null);
  const [openRouterModels, setOpenRouterModels] = useState<OpenRouterModel[]>([]);
  const [opencodeGoModels, setOpencodeGoModels] = useState<string[]>([]);
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModels>({});
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providersBusy, setProvidersBusy] = useState(false);
  const [providersMessage, setProvidersMessage] = useState<string | null>(null);
  const [configuredProviders, setConfiguredProviders] = useState<string[]>([]);

  useEffect(() => {
    setToolSettings(null);
    setSavedToolSettingsJson("");
    setToolsStatus(null);
    setSkills(null);
    setSavedSkillsJson("");
    setSkillsStatus(null);
    setSkillsError(null);
    setSelectedSkillName(null);
  }, [workspacePath]);

  // Outside callers (e.g. the composer's "Connect a provider" CTA) can jump
  // straight to a specific section by dispatching this window event. We
  // listen unconditionally so it works whether or not the pane has been
  // opened before.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ section?: Section }>).detail;
      if (detail?.section) setSection(detail.section);
    };
    window.addEventListener("sinew:open-settings-section", handler);
    // The backend re-targets an already-open Settings window this way.
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void listen<string>("settings-open-section", (event) => {
      if (SECTIONS.includes(event.payload as Section)) setSection(event.payload as Section);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("sinew:open-settings-section", handler);
    };
  }, []);

  // ---- MCP load ---------------------------------------------------------
  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setProbing(true);
    (async () => {
      try {
        const loaded = await api.listMcpSettings();
        if (disposed) return;
        const normalized = normalizeSettings(loaded);
        const nextJson = settingsToJson(normalized);
        setSettings(normalized);
        setSavedJson(nextJson);
        setJsonText(nextJson);
        setSelectedServerId(normalized.servers[0]?.id ?? null);
        setLoading(false);

        if (normalized.servers.some((server) => server.enabled)) {
          const nextProbes = await api.probeMcpTools();
          if (disposed) return;
          setProbes(nextProbes);
          const failures = nextProbes.filter(
            (probe) => probe.enabled && !probe.ok,
          ).length;
          if (failures) {
            setStatus(`${failures} server${failures === 1 ? "" : "s"} failed`);
          }
        }
      } catch (err) {
        if (!disposed) setStatus(String(err));
      } finally {
        if (!disposed) {
          setLoading(false);
          setProbing(false);
        }
      }
    })();
    return () => {
      disposed = true;
    };
  }, []);

  // Remember the latest successful tool count per server so we can keep
  // displaying a count (in a disabled tone) even after the server is toggled
  // off and the probe stops reflecting it.
  useEffect(() => {
    if (probes.length === 0) return;
    setKnownToolCounts((current) => {
      let changed = false;
      const next = { ...current };
      for (const probe of probes) {
        if (probe.enabled && probe.ok) {
          const count = probe.tools.length;
          if (next[probe.serverId] !== count) {
            next[probe.serverId] = count;
            changed = true;
          }
        }
      }
      return changed ? next : current;
    });
  }, [probes]);

  // Re-parse on every JSON edit so cards reflect the latest text.
  useEffect(() => {
    try {
      const parsed = parseMcpJson(jsonText);
      setSettings(parsed);
      setParseError(null);
      setSelectedServerId((current) => {
        if (current && parsed.servers.some((server) => server.id === current)) {
          return current;
        }
        return parsed.servers[0]?.id ?? null;
      });
    } catch (err) {
      setParseError(err instanceof Error ? err.message : String(err));
    }
  }, [jsonText]);

  const dirty = jsonText !== savedJson;
  const selectedServer =
    settings.servers.find((server) => server.id === selectedServerId) ?? null;
  const selectedProbe =
    probes.find((probe) => probe.serverId === selectedServerId) ?? null;

  // ---- Tools load ------------------------------------------------------
  const loadToolSettings = useCallback(async () => {
    setToolsLoading(true);
    setToolsStatus(null);
    try {
      const loaded = normalizeToolSettings(await api.listToolSettings(workspacePath));
      setToolSettings(loaded);
      setSavedToolSettingsJson(toolSettingsFingerprint(loaded));
    } catch (err) {
      setToolsStatus(err instanceof Error ? err.message : String(err));
      const fallback = normalizeToolSettings(FALLBACK_TOOL_SETTINGS);
      setToolSettings(fallback);
      setSavedToolSettingsJson(toolSettingsFingerprint(fallback));
    } finally {
      setToolsLoading(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    if (toolSettings !== null) return;
    void loadToolSettings();
  }, [toolSettings, loadToolSettings]);

  const toolsDirty =
    toolSettings !== null &&
    toolSettingsFingerprint(toolSettings) !== savedToolSettingsJson;

  const saveToolSettings = useCallback(async () => {
    if (!toolSettings) return;
    setToolsSaving(true);
    setToolsStatus(null);
    try {
      const saved = normalizeToolSettings(
        await api.saveToolSettings(workspacePath, toolSettings),
      );
      setToolSettings(saved);
      setSavedToolSettingsJson(toolSettingsFingerprint(saved));
      setToolsStatus("Saved");
      window.dispatchEvent(new CustomEvent(TOOL_SETTINGS_CHANGED_EVENT));
      // Cross-window: Settings now lives in its own Tauri window, so the
      // main workbench needs an explicit Tauri event to pick up changes
      // like the notifications toggle.
      void emit(TOOL_SETTINGS_CHANGED_EVENT, saved).catch(() => undefined);
    } catch (err) {
      setToolsStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setToolsSaving(false);
    }
  }, [toolSettings, workspacePath]);

  const updateTool = useCallback((name: string, patch: Partial<ToolConfig>) => {
    setToolSettings((current) => {
      if (!current) return current;
      return {
        ...current,
        tools: current.tools.map((tool) =>
          tool.name === name ? { ...tool, ...patch } : tool,
        ),
      };
    });
  }, []);

  const updatePlanModePrompt = useCallback((planModePrompt: string) => {
    setToolSettings((current) =>
      current ? { ...current, planModePrompt } : current,
    );
  }, []);

  const updateOpenAiImageApiKey = useCallback((openaiImageApiKey: string) => {
    setToolSettings((current) =>
      current ? { ...current, openaiImageApiKey } : current,
    );
  }, []);

  const updateImageProvider = useCallback((imageProvider: ImageProvider) => {
    setToolSettings((current) =>
      current ? { ...current, imageProvider } : current,
    );
  }, []);

  const updateOpenAiImageUseSubscription = useCallback((openaiImageUseSubscription: boolean) => {
    setToolSettings((current) =>
      current ? { ...current, openaiImageUseSubscription } : current,
    );
  }, []);

  const updateNanoBananaApiKey = useCallback((nanoBananaApiKey: string) => {
    setToolSettings((current) =>
      current ? { ...current, nanoBananaApiKey } : current,
    );
  }, []);

  const updateWebSearchProvider = useCallback((webSearchProvider: WebSearchProvider) => {
    setToolSettings((current) =>
      current ? { ...current, webSearchProvider } : current,
    );
  }, []);

  const updateNotificationsEnabled = useCallback(
    (notificationsEnabled: boolean) => {
      setToolSettings((current) =>
        current ? { ...current, notificationsEnabled } : current,
      );
    },
    [],
  );

  const updatePonytailEnabled = useCallback(
    (ponytailEnabled: boolean) => {
      setToolSettings((current) =>
        current ? { ...current, ponytailEnabled } : current,
      );
    },
    [],
  );

  const updateRtkEnabled = useCallback(
    (rtkEnabled: boolean) => {
      setToolSettings((current) =>
        current ? { ...current, rtkEnabled } : current,
      );
    },
    [],
  );

  const updateMemoryEnabled = useCallback((memoryEnabled: boolean) => {
    setToolSettings((current) => (current ? { ...current, memoryEnabled } : current));
  }, []);

  const updateBrowserEnabled = useCallback((browserEnabled: boolean) => {
    setToolSettings((current) => (current ? { ...current, browserEnabled } : current));
  }, []);

  const updateBrowserScriptsEnabled = useCallback((browserScriptsEnabled: boolean) => {
    setToolSettings((current) => (current ? { ...current, browserScriptsEnabled } : current));
  }, []);

  const updateMemoryAutoSave = useCallback((memoryAutoSave: boolean) => {
    setToolSettings((current) => (current ? { ...current, memoryAutoSave } : current));
  }, []);

  const updateLspEnabled = useCallback((lspEnabled: boolean) => {
    setToolSettings((current) => (current ? { ...current, lspEnabled } : current));
  }, []);

  const updateLspServerPaths = useCallback((lspServerPaths: Record<string, string>) => {
    setToolSettings((current) => (current ? { ...current, lspServerPaths } : current));
  }, []);

  const updatePermissionMode = useCallback((permissionMode: PermissionMode) => {
    setToolSettings((current) =>
      current ? { ...current, permissionMode } : current,
    );
  }, []);

  const updatePermissionRules = useCallback((permissionRules: PermissionRules) => {
    setToolSettings((current) =>
      current ? { ...current, permissionRules } : current,
    );
  }, []);

  const updateShellPreference = useCallback((shellPreference: ShellPreference) => {
    setToolSettings((current) =>
      current ? { ...current, shellPreference } : current,
    );
  }, []);

  const updateLinkupApiKey = useCallback((linkupApiKey: string) => {
    setToolSettings((current) =>
      current ? { ...current, linkupApiKey } : current,
    );
  }, []);

  const loadConfiguredProviders = useCallback(async () => {
    try {
      const [providers, models] = await Promise.all([
        api.listConfiguredModelProviders(),
        api.listOpenRouterModels().catch(() => []),
      ]);
      setConfiguredProviders(providers);
      setOpenRouterModels(models);
      // Live per-account listings; slow providers must not block the picker.
      void api.listDiscoveredModels().then(setDiscoveredModels).catch(() => {});
      if (providers.includes("opencode-go")) {
        const goModels = await api.listOpencodeGoModels().catch(() => []);
        setOpencodeGoModels(goModels);
      } else {
        setOpencodeGoModels([]);
      }
    } catch {
      setConfiguredProviders([]);
      setOpenRouterModels([]);
      setOpencodeGoModels([]);
    }
  }, []);

  useEffect(() => {
    void loadConfiguredProviders();
  }, [loadConfiguredProviders]);

  const availableModels = useMemo(
    () =>
      availableModelsForProviders(
        configuredProviders,
        openRouterModels,
        opencodeGoModels,
        discoveredModels,
      ),
    [configuredProviders, openRouterModels, opencodeGoModels, discoveredModels],
  );

  const loadOpenAiStatus = useCallback(async () => {
    setProvidersLoading(true);
    try {
      const status = await api.getOpenAiProviderStatus();
      setOpenAiStatus(status);
      setProvidersMessage(status.error ?? null);
      if (status.connectionState !== "connecting") {
        void loadConfiguredProviders();
        window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
      }
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersLoading(false);
    }
  }, [loadConfiguredProviders]);

  const loadAnthropicStatus = useCallback(async () => {
    setProvidersLoading(true);
    try {
      const status = await api.getAnthropicProviderStatus();
      setAnthropicStatus(status);
      setProvidersMessage(status.error ?? null);
      if (status.connectionState !== "connecting") {
        void loadConfiguredProviders();
        window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
      }
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersLoading(false);
    }
  }, [loadConfiguredProviders]);

  const loadGoogleStatus = useCallback(async () => {
    setProvidersLoading(true);
    try {
      const status = await api.getGoogleProviderStatus();
      setGoogleStatus(status);
      setProvidersMessage(status.error ?? null);
      if (status.connectionState !== "connecting") {
        void loadConfiguredProviders();
        window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
      }
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersLoading(false);
    }
  }, [loadConfiguredProviders]);

  const loadKimiStatus = useCallback(async () => {
    setProvidersLoading(true);
    try {
      const status = await api.getKimiProviderStatus();
      setKimiStatus(status);
      setProvidersMessage(status.error ?? null);
      if (status.connectionState !== "connecting") {
        void loadConfiguredProviders();
        window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
      }
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersLoading(false);
    }
  }, [loadConfiguredProviders]);

  const loadDeepSeekStatus = useCallback(async () => {
    setProvidersLoading(true);
    try {
      const status = await api.getDeepSeekProviderStatus();
      setDeepSeekStatus(status);
      setProvidersMessage(status.error ?? null);
      void loadConfiguredProviders();
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersLoading(false);
    }
  }, [loadConfiguredProviders]);

  const loadOpenCodeGoStatus = useCallback(async () => {
    setProvidersLoading(true);
    try {
      const status = await api.getOpenCodeGoProviderStatus();
      setOpenCodeGoStatus(status);
      setProvidersMessage(status.error ?? null);
      void loadConfiguredProviders();
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersLoading(false);
    }
  }, [loadConfiguredProviders]);

  const loadOpenRouterStatus = useCallback(async () => {
    setProvidersLoading(true);
    try {
      const [status, models] = await Promise.all([
        api.getOpenRouterProviderStatus(),
        api.listOpenRouterModels(),
      ]);
      setOpenRouterStatus(status);
      setOpenRouterModels(models);
      setProvidersMessage(status.error ?? null);
      void loadConfiguredProviders();
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersLoading(false);
    }
  }, [loadConfiguredProviders]);

  useEffect(() => {
    if (section !== "providers" && section !== "tools") return;
    if (openAiStatus === null) void loadOpenAiStatus();
    if (section !== "providers") return;
    if (anthropicStatus === null) void loadAnthropicStatus();
    if (googleStatus === null) void loadGoogleStatus();
    if (kimiStatus === null) void loadKimiStatus();
    if (deepSeekStatus === null) void loadDeepSeekStatus();
    if (openCodeGoStatus === null) void loadOpenCodeGoStatus();
    if (openRouterStatus === null) void loadOpenRouterStatus();
  }, [
    section,
    openAiStatus,
    anthropicStatus,
    googleStatus,
    kimiStatus,
    deepSeekStatus,
    openCodeGoStatus,
    openRouterStatus,
    loadOpenAiStatus,
    loadAnthropicStatus,
    loadGoogleStatus,
    loadKimiStatus,
    loadDeepSeekStatus,
    loadOpenCodeGoStatus,
    loadOpenRouterStatus,
  ]);

  useEffect(() => {
    if (openAiStatus === null || openAiStatus.connected) return;
    setToolSettings((current) => {
      if (!current?.openaiImageUseSubscription) return current;
      return { ...current, openaiImageUseSubscription: false };
    });
  }, [openAiStatus]);

  useEffect(() => {
    const openAiConnecting = openAiStatus?.connectionState === "connecting";
    const anthropicConnecting = anthropicStatus?.connectionState === "connecting";
    const googleConnecting = googleStatus?.connectionState === "connecting";
    const kimiConnecting = kimiStatus?.connectionState === "connecting";
    if (!openAiConnecting && !anthropicConnecting && !googleConnecting && !kimiConnecting) return;
    const timer = window.setInterval(() => {
      if (openAiConnecting) void loadOpenAiStatus();
      if (anthropicConnecting) void loadAnthropicStatus();
      if (googleConnecting) void loadGoogleStatus();
      if (kimiConnecting) void loadKimiStatus();
    }, 1200);
    return () => window.clearInterval(timer);
  }, [
    openAiStatus?.connectionState,
    anthropicStatus?.connectionState,
    googleStatus?.connectionState,
    kimiStatus?.connectionState,
    loadOpenAiStatus,
    loadAnthropicStatus,
    loadGoogleStatus,
    loadKimiStatus,
  ]);

  const connectOpenAi = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      const login = await api.startOpenAiOAuthLogin();
      const connecting: OpenAiProviderStatus = {
        connected: false,
        connectionState: "connecting",
        loginId: login.loginId,
      };
      setOpenAiStatus(connecting);
      await api.openExternalUrl(login.authUrl);
      setProvidersMessage("Waiting for browser confirmation…");
    } catch (err) {
      // Reload the card first: the status call resets the message, which
      // would otherwise hide why the login could not start.
      const message = err instanceof Error ? err.message : String(err);
      await loadOpenAiStatus();
      setProvidersMessage(message);
    } finally {
      setProvidersBusy(false);
    }
  }, [loadOpenAiStatus]);

  const cancelOpenAi = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setOpenAiStatus(await api.cancelOpenAiOAuthLogin());
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, []);

  const disconnectOpenAi = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setOpenAiStatus(await api.disconnectOpenAiProvider());
      setProvidersMessage("Disconnected");
      void loadConfiguredProviders();
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, [loadConfiguredProviders]);

  const connectAnthropic = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      const login = await api.startAnthropicOAuthLogin();
      const connecting: AnthropicProviderStatus = {
        connected: false,
        connectionState: "connecting",
        loginId: login.loginId,
      };
      setAnthropicStatus(connecting);
      setProvidersMessage("Finish signing in to Claude Code in the window that opened…");
    } catch (err) {
      // Reload the card first: the status call resets the message, which
      // would otherwise hide why the login could not start.
      const message = err instanceof Error ? err.message : String(err);
      await loadAnthropicStatus();
      setProvidersMessage(message);
    } finally {
      setProvidersBusy(false);
    }
  }, [loadAnthropicStatus]);

  const cancelAnthropic = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setAnthropicStatus(await api.cancelAnthropicOAuthLogin());
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, []);

  const disconnectAnthropic = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setAnthropicStatus(await api.disconnectAnthropicProvider());
      setProvidersMessage("Signed out of Claude Code");
      void loadConfiguredProviders();
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, [loadConfiguredProviders]);

  const connectGoogle = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      const login = await api.startGoogleOAuthLogin();
      const connecting: GoogleProviderStatus = {
        connected: false,
        connectionState: "connecting",
        loginId: login.loginId,
      };
      setGoogleStatus(connecting);
      await api.openExternalUrl(login.authUrl);
      setProvidersMessage("Waiting for browser confirmation...");
    } catch (err) {
      // Reload the card first: the status call resets the message, which
      // would otherwise hide why the login could not start.
      const message = err instanceof Error ? err.message : String(err);
      await loadGoogleStatus();
      setProvidersMessage(message);
    } finally {
      setProvidersBusy(false);
    }
  }, [loadGoogleStatus]);

  const cancelGoogle = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setGoogleStatus(await api.cancelGoogleOAuthLogin());
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, []);

  const disconnectGoogle = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setGoogleStatus(await api.disconnectGoogleProvider());
      setProvidersMessage("Disconnected");
      void loadConfiguredProviders();
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, [loadConfiguredProviders]);

  const connectKimi = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      const login = await api.startKimiOAuthLogin();
      const connecting: KimiProviderStatus = {
        connected: false,
        connectionState: "connecting",
        loginId: login.loginId,
      };
      setKimiStatus(connecting);
      await api.openExternalUrl(login.authUrl);
      setProvidersMessage(`Waiting for browser confirmation (${login.userCode})...`);
    } catch (err) {
      // Reload the card first: the status call resets the message, which
      // would otherwise hide why the login could not start.
      const message = err instanceof Error ? err.message : String(err);
      await loadKimiStatus();
      setProvidersMessage(message);
    } finally {
      setProvidersBusy(false);
    }
  }, [loadKimiStatus]);

  const cancelKimi = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setKimiStatus(await api.cancelKimiOAuthLogin());
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, []);

  const disconnectKimi = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setKimiStatus(await api.disconnectKimiProvider());
      setProvidersMessage("Disconnected");
      void loadConfiguredProviders();
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, [loadConfiguredProviders]);

  const disconnectDeepSeek = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setDeepSeekStatus(await api.disconnectDeepSeekProvider());
      setProvidersMessage("Disconnected");
      void loadConfiguredProviders();
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, [loadConfiguredProviders]);

  const disconnectOpenCodeGo = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setOpenCodeGoStatus(await api.disconnectOpenCodeGoProvider());
      setProvidersMessage("Disconnected");
      void loadConfiguredProviders();
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, [loadConfiguredProviders]);

  const disconnectOpenRouter = useCallback(async () => {
    setProvidersBusy(true);
    setProvidersMessage(null);
    try {
      setOpenRouterStatus(await api.disconnectOpenRouterProvider());
      setProvidersMessage("Disconnected");
      void loadConfiguredProviders();
      window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
    } catch (err) {
      setProvidersMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProvidersBusy(false);
    }
  }, [loadConfiguredProviders]);

  const handleOpenRouterChanged = useCallback(() => {
    void loadConfiguredProviders();
    window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED_EVENT));
  }, [loadConfiguredProviders]);

  const saveAndDetect = useCallback(async () => {
    setSaving(true);
    setStatus(null);
    try {
      const parsed = parseMcpJson(jsonText);
      const saved = await api.saveMcpSettings(parsed);
      const normalized = normalizeSettings(saved);
      const nextJson = settingsToJson(normalized);
      setSettings(normalized);
      setSavedJson(nextJson);
      setJsonText(nextJson);
      setParseError(null);

      const nextProbes = await api.probeMcpTools();
      setProbes(nextProbes);
      const failures = nextProbes.filter((probe) => probe.enabled && !probe.ok).length;
      if (failures) {
        setStatus(`${failures} server${failures === 1 ? "" : "s"} failed`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setParseError(message);
      setStatus(message);
    } finally {
      setSaving(false);
    }
  }, [jsonText]);

  /// Import MCP server definitions from another LLM CLI's config file.
  /// Opens a file picker (defaults filtered to .json + .toml), detects
  /// the format from the extension, merges, persists, and re-probes so
  /// the freshly-added servers light up immediately. Skips duplicates
  /// by name so re-importing the same file is harmless.
  const importMcpFromFile = useCallback(async () => {
    try {
      const selected = await openDialog({
        title: "Pick a Claude Code or Codex MCP config to import",
        multiple: false,
        directory: false,
        filters: [
          { name: "MCP config", extensions: ["json", "toml"] },
          { name: "All files", extensions: ["*"] },
        ],
      });
      if (typeof selected !== "string") return;
      const lower = selected.toLowerCase();
      const format: "claude" | "codex" = lower.endsWith(".toml")
        ? "codex"
        : "claude";
      setSaving(true);
      setStatus(null);
      const { settings: saved, result } = await api.importMcpServers(
        selected,
        format,
      );
      const normalized = normalizeSettings(saved);
      const nextJson = settingsToJson(normalized);
      setSettings(normalized);
      setSavedJson(nextJson);
      setJsonText(nextJson);
      setParseError(null);

      const nextProbes = await api.probeMcpTools();
      setProbes(nextProbes);

      const importedCount = result.imported.length;
      const skippedCount = result.skipped.length;
      const parts: string[] = [];
      if (importedCount > 0)
        parts.push(`${importedCount} imported`);
      if (skippedCount > 0)
        parts.push(`${skippedCount} skipped (already present)`);
      if (parts.length === 0) parts.push("No MCP servers found in file");
      setStatus(parts.join(" · "));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setStatus(`Import failed: ${message}`);
    } finally {
      setSaving(false);
    }
  }, []);

  const toggleEnabled = useCallback(
    async (id: string) => {
      if (parseError || saving) return;
      const next = normalizeSettings({
        servers: settings.servers.map((server) =>
          server.id === id ? { ...server, enabled: !server.enabled } : server,
        ),
      });
      const optimisticJson = settingsToJson(next);
      setSettings(next);
      setJsonText(optimisticJson);
      setSaving(true);
      setStatus(null);
      try {
        const saved = normalizeSettings(await api.saveMcpSettings(next));
        const nextJson = settingsToJson(saved);
        setSettings(saved);
        setSavedJson(nextJson);
        setJsonText(nextJson);
        setParseError(null);

        const nextProbes = await api.probeMcpTools();
        setProbes(nextProbes);
        const failures = nextProbes.filter((probe) => probe.enabled && !probe.ok).length;
        setStatus(
          failures
            ? `${failures} server${failures === 1 ? "" : "s"} failed`
            : "Saved",
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setParseError(message);
        setStatus(message);
      } finally {
        setSaving(false);
      }
    },
    [parseError, saving, settings],
  );

  const deleteServer = useCallback(
    async (id: string) => {
      if (saving) return;
      setSaving(true);
      setStatus(null);
      try {
        const position = settings.servers.findIndex((server) => server.id === id);
        const removedName = settings.servers[position]?.name ?? "Server";
        const saved = normalizeSettings(await api.deleteMcpServer(id));
        const nextJson = settingsToJson(saved);
        setSettings(saved);
        setSavedJson(nextJson);
        setJsonText(nextJson);
        setParseError(null);
        setProbes((current) => current.filter((probe) => probe.serverId !== id));
        setSelectedServerId(
          saved.servers[Math.min(position, saved.servers.length - 1)]?.id ?? null,
        );
        setStatus(`${removedName} deleted`);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    },
    [saving, settings],
  );

  // Append one or more servers coming from the "Add server" modal (guided
  // form or pasted config). Merges into the current set, skipping any whose
  // name already exists, then persists + re-probes exactly like toggle/save
  // so the freshly-added server lights up immediately. Returns a short human
  // summary the modal shows before closing.
  const addServers = useCallback(
    async (incoming: McpServerConfig[]): Promise<string> => {
      const existingNames = new Set(
        settings.servers.map((server) => server.name.trim().toLowerCase()),
      );
      const added: McpServerConfig[] = [];
      const skipped: string[] = [];
      for (const server of incoming) {
        const key = server.name.trim().toLowerCase();
        if (!key) continue;
        if (existingNames.has(key)) {
          skipped.push(server.name);
          continue;
        }
        existingNames.add(key);
        added.push(server);
      }
      if (added.length === 0) {
        throw new Error(
          skipped.length
            ? `Already present: ${skipped.join(", ")}`
            : "Nothing to add",
        );
      }

      const next = normalizeSettings({
        servers: [...settings.servers, ...added],
      });
      setSaving(true);
      setStatus(null);
      try {
        const saved = normalizeSettings(await api.saveMcpSettings(next));
        const nextJson = settingsToJson(saved);
        setSettings(saved);
        setSavedJson(nextJson);
        setJsonText(nextJson);
        setParseError(null);
        setSelectedServerId(
          saved.servers.find((s) => s.name === added[0].name)?.id ??
            saved.servers[0]?.id ??
            null,
        );

        const nextProbes = await api.probeMcpTools();
        setProbes(nextProbes);

        const parts = [`${added.length} added`];
        if (skipped.length) parts.push(`${skipped.length} skipped (already present)`);
        const summary = parts.join(" · ");
        setStatus(summary);
        return summary;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setParseError(message);
        setStatus(message);
        throw err instanceof Error ? err : new Error(message);
      } finally {
        setSaving(false);
      }
    },
    [settings],
  );

  // Re-run the MCP probe (used after an OAuth sign-in completes so the
  // freshly authenticated server lights up with its tool list).
  const reprobeMcp = useCallback(async () => {
    setProbing(true);
    try {
      const nextProbes = await api.probeMcpTools();
      setProbes(nextProbes);
      const failures = nextProbes.filter((p) => p.enabled && !p.ok).length;
      setStatus(failures ? `${failures} server${failures === 1 ? "" : "s"} failed` : null);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  }, []);

  // ---- Skills load ------------------------------------------------------
  const loadSkills = useCallback(async () => {
    setSkillsLoading(true);
    setSkillsError(null);
    setSkillsStatus(null);
    try {
      const list = await api.listInstalledSkills(workspacePath);
      setSkills(list);
      setSavedSkillsJson(skillsFingerprint(list));
      setSelectedSkillName((current) => {
        if (current && list.some((item) => item.name === current)) return current;
        return list[0]?.name ?? null;
      });
    } catch (err) {
      setSkillsError(err instanceof Error ? err.message : String(err));
      setSkills([]);
      setSavedSkillsJson(skillsFingerprint([]));
    } finally {
      setSkillsLoading(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    if (skills !== null) return;
    void loadSkills();
  }, [skills, loadSkills]);

  const loadSubAgents = useCallback(async () => {
    setSubAgentsLoading(true);
    setSubAgentsStatus(null);
    try {
      const loaded = normalizeSubAgentSettings(await api.listSubAgentSettings());
      setSubAgentSettings(loaded);
      setSavedSubAgentJson(subAgentSettingsFingerprint(loaded));
      setSelectedSubAgentId((current) => {
        if (current && loaded.agents.some((agent) => agent.id === current)) {
          return current;
        }
        return loaded.agents[0]?.id ?? null;
      });
    } catch (err) {
      setSubAgentsStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setSubAgentsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (savedSubAgentJson) return;
    void loadSubAgents();
  }, [savedSubAgentJson, loadSubAgents]);

  const filteredSkills = useMemo(() => {
    if (!skills) return [];
    const needle = skillFilter.trim().toLowerCase();
    if (!needle) return skills;
    return skills.filter((skill) => {
      if (skill.name.toLowerCase().includes(needle)) return true;
      if (skill.description?.toLowerCase().includes(needle)) return true;
      if (skill.rootLabel.toLowerCase().includes(needle)) return true;
      return false;
    });
  }, [skills, skillFilter]);

  const selectedSkill =
    skills?.find((skill) => skill.name === selectedSkillName) ?? null;
  const skillsDirty =
    skills !== null && skillsFingerprint(skills) !== savedSkillsJson;

  const toggleSkillEnabled = useCallback((name: string) => {
    setSkills((current) => {
      if (!current) return current;
      return current.map((skill) =>
        skill.name === name ? { ...skill, enabled: !skill.enabled } : skill,
      );
    });
  }, []);

  /**
   * Smart "toggle all" for the visible skill list: if any skill in the
   * given subset is currently disabled, enable every one of them; otherwise
   * disable every one. Passing `null` for `names` targets every skill.
   */
  const setSkillsEnabledBulk = useCallback(
    (names: ReadonlySet<string> | null) => {
      setSkills((current) => {
        if (!current) return current;
        const target = names
          ? current.filter((skill) => names.has(skill.name))
          : current;
        if (target.length === 0) return current;
        const anyDisabled = target.some((skill) => !skill.enabled);
        return current.map((skill) => {
          if (names && !names.has(skill.name)) return skill;
          return { ...skill, enabled: anyDisabled };
        });
      });
    },
    [],
  );

  const saveSkills = useCallback(async () => {
    if (!skills) return;
    setSkillsSaving(true);
    setSkillsError(null);
    setSkillsStatus(null);
    try {
      const saved = await api.saveSkillSettings(workspacePath, settingsFromSkills(skills));
      setSkills(saved);
      setSavedSkillsJson(skillsFingerprint(saved));
      setSelectedSkillName((current) => {
        if (current && saved.some((skill) => skill.name === current)) return current;
        return saved[0]?.name ?? null;
      });
      setSkillsStatus("Saved");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSkillsError(message);
      setSkillsStatus(message);
    } finally {
      setSkillsSaving(false);
    }
  }, [skills, workspacePath]);

  const revealSkill = useCallback(async (skill: InstalledSkill) => {
    setSkillsError(null);
    setSkillsStatus(null);
    try {
      await api.revealAbsolutePath(skill.absolutePath);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSkillsError(message);
      setSkillsStatus(message);
    }
  }, []);

  const deleteSkill = useCallback(
    async (skill: InstalledSkill) => {
      if (!skills) return;
      const nextSkills = skills.filter(
        (item) => item.absolutePath !== skill.absolutePath,
      );
      setSkillsDeleting(true);
      setSkillsError(null);
      setSkillsStatus(null);
      try {
        await api.deleteSkill(workspacePath, skill.absolutePath);
        if (skillsDirty) {
          setSkills(nextSkills);
        } else {
          const saved = await api.saveSkillSettings(
            workspacePath,
            settingsFromSkills(nextSkills),
          );
          setSkills(saved);
          setSavedSkillsJson(skillsFingerprint(saved));
        }
        setSelectedSkillName((current) => {
          if (current !== skill.name) return current;
          return nextSkills[0]?.name ?? null;
        });
        setSkillsStatus("Deleted");
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setSkillsError(message);
        setSkillsStatus(message);
      } finally {
        setSkillsDeleting(false);
      }
    },
    [skills, skillsDirty, workspacePath],
  );

  const importSkills = useCallback(
    async (provider: "claude" | "codex") => {
      setSkillsLoading(true);
      setSkillsError(null);
      setSkillsStatus(null);
      try {
        const result = await api.importSkills(workspacePath, provider);
        const list = await api.listInstalledSkills(workspacePath);
        setSkills(list);
        setSavedSkillsJson(skillsFingerprint(list));
        if (result.imported.length > 0) {
          setSelectedSkillName((current) => {
            if (current && list.some((item) => item.name === current)) {
              return current;
            }
            const folder = result.imported[0];
            const match = list.find(
              (item) =>
                item.name === folder ||
                item.absolutePath.includes(`/.agents/skills/${folder}/`),
            );
            return match?.name ?? list[0]?.name ?? null;
          });
        }
        if (result.imported.length === 0 && result.skipped.length === 0) {
          setSkillsStatus("No skills found at source paths");
        } else if (result.imported.length === 0) {
          setSkillsStatus(
            `Nothing imported (${result.skipped.length} already present)`,
          );
        } else {
          const suffix =
            result.skipped.length > 0
              ? ` · ${result.skipped.length} skipped`
              : "";
          setSkillsStatus(
            `Imported ${result.imported.length} skill${result.imported.length === 1 ? "" : "s"}${suffix}`,
          );
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setSkillsError(message);
        setSkillsStatus(message);
      } finally {
        setSkillsLoading(false);
      }
    },
    [workspacePath],
  );

  const createSkill = useCallback(async () => {
    setSkillsSaving(true);
    setSkillsError(null);
    setSkillsStatus(null);
    try {
      const { name, skills: refreshed } = await api.createSkill(workspacePath);
      setSkills(refreshed);
      setSavedSkillsJson(skillsFingerprint(refreshed));
      setSelectedSkillName(name);
      setSkillFilter("");
      setSkillsStatus("Created");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSkillsError(message);
      setSkillsStatus(message);
    } finally {
      setSkillsSaving(false);
    }
  }, [workspacePath]);

  const saveSkillContent = useCallback(
    async (skill: InstalledSkill, content: string) => {
      setSkillsSaving(true);
      setSkillsError(null);
      setSkillsStatus(null);
      try {
        const { name, skills: refreshed } = await api.updateSkillContent(
          workspacePath,
          skill.absolutePath,
          content,
        );
        const enabledByPath = new Map(
          (skills ?? []).map((item) => [item.absolutePath, item.enabled]),
        );
        const merged = refreshed.map((item) => {
          const enabled = enabledByPath.get(item.absolutePath);
          return enabled === undefined ? item : { ...item, enabled };
        });
        const saved = await api.saveSkillSettings(
          workspacePath,
          settingsFromSkills(merged),
        );
        setSkills(saved);
        setSavedSkillsJson(skillsFingerprint(saved));
        setSelectedSkillName(
          name || saved.find((item) => item.absolutePath === skill.absolutePath)?.name || skill.name,
        );
        setSkillFilter("");
        setSkillsStatus("Saved");
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setSkillsError(message);
        setSkillsStatus(message);
        return false;
      } finally {
        setSkillsSaving(false);
      }
    },
    [skills, workspacePath],
  );

  const filteredSubAgents = useMemo(() => {
    const needle = subAgentFilter.trim().toLowerCase();
    if (!needle) return subAgentSettings.agents;
    return subAgentSettings.agents.filter((agent) => {
      if (agent.name.toLowerCase().includes(needle)) return true;
      if (agent.description.toLowerCase().includes(needle)) return true;
      if (agent.id.toLowerCase().includes(needle)) return true;
      if (agent.prompt.toLowerCase().includes(needle)) return true;
      return false;
    });
  }, [subAgentFilter, subAgentSettings.agents]);

  const selectedSubAgent =
    subAgentSettings.agents.find((agent) => agent.id === selectedSubAgentId) ??
    null;
  const subAgentsDirty =
    subAgentSettingsFingerprint(subAgentSettings) !== savedSubAgentJson;

  const saveSubAgents = useCallback(async () => {
    setSubAgentsSaving(true);
    setSubAgentsStatus(null);
    try {
      const saved = normalizeSubAgentSettings(
        await api.saveSubAgentSettings(subAgentSettings),
      );
      setSubAgentSettings(saved);
      setSavedSubAgentJson(subAgentSettingsFingerprint(saved));
      setSelectedSubAgentId((current) => {
        if (current && saved.agents.some((agent) => agent.id === current)) {
          return current;
        }
        return saved.agents[0]?.id ?? null;
      });
      setSubAgentsStatus("Saved");
    } catch (err) {
      setSubAgentsStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setSubAgentsSaving(false);
    }
  }, [subAgentSettings]);

  const updateSubAgent = useCallback(
    (id: string, patch: Partial<SubAgentConfig>) => {
      setSubAgentSettings((current) => ({
        agents: current.agents.map((agent) =>
          agent.id === id ? { ...agent, ...patch } : agent,
        ),
      }));
    },
    [],
  );

  const addSubAgent = useCallback(() => {
    const next = createSubAgent(
      subAgentSettings.agents.length + 1,
      availableModels,
    );
    setSubAgentSettings((current) => ({ agents: [...current.agents, next] }));
    setSelectedSubAgentId(next.id);
  }, [availableModels, subAgentSettings.agents.length]);

  const deleteSubAgent = useCallback((id: string) => {
    setSubAgentsStatus(null);
    setSubAgentSettings((current) => {
      const agents = current.agents.filter((agent) => agent.id !== id);
      setSelectedSubAgentId((selected) => {
        if (selected !== id) return selected;
        return agents[0]?.id ?? null;
      });
      return { agents };
    });
    setSubAgentsStatus("Deleted");
  }, []);

  const importSubAgents = useCallback(async () => {
    setSubAgentsLoading(true);
    setSubAgentsError(null);
    setSubAgentsStatus(null);
    try {
      const output = await api.importSubAgents(workspacePath, "claude");
      const saved = normalizeSubAgentSettings(output.settings);
      setSubAgentSettings(saved);
      setSavedSubAgentJson(subAgentSettingsFingerprint(saved));
      if (output.result.imported.length > 0) {
        setSelectedSubAgentId((current) => {
          if (current && saved.agents.some((agent) => agent.id === current)) {
            return current;
          }
          const first = output.result.imported[0];
          const match = saved.agents.find(
            (agent) => agent.name === first || agent.id === first,
          );
          return match?.id ?? saved.agents[0]?.id ?? null;
        });
      }
      if (output.result.imported.length === 0 && output.result.skipped.length === 0) {
        setSubAgentsStatus("No sub-agents found at source paths");
      } else if (output.result.imported.length === 0) {
        setSubAgentsStatus(
          `Nothing imported (${output.result.skipped.length} already present)`,
        );
      } else {
        const suffix =
          output.result.skipped.length > 0
            ? ` · ${output.result.skipped.length} skipped`
            : "";
        setSubAgentsStatus(
          `Imported ${output.result.imported.length} agent${output.result.imported.length === 1 ? "" : "s"}${suffix}`,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSubAgentsError(message);
      setSubAgentsStatus(message);
    } finally {
      setSubAgentsLoading(false);
    }
  }, [workspacePath]);

  const revealSubAgent = useCallback(async (agent: SubAgentConfig) => {
    if (!agent.sourcePath) return;
    setSubAgentsError(null);
    try {
      await api.revealAbsolutePath(agent.sourcePath);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSubAgentsError(message);
      setSubAgentsStatus(message);
    }
  }, []);

  const handleEditorMount: OnMount = useCallback((editor, monaco) => {
    defineSinewCoolTheme(monaco);
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      void saveAndDetectRef.current();
    });
  }, []);

  // Mutable ref so the Monaco command picks up the latest closure.
  const saveAndDetectRef = useRef(saveAndDetect);
  useEffect(() => {
    saveAndDetectRef.current = saveAndDetect;
  }, [saveAndDetect]);

  return (
    <div className="settings-pane">
      <nav className="settings-pane__nav" aria-label="Settings sections">
        <button
          type="button"
          className="settings-pane__nav-item"
          data-active={section === "about" ? "true" : "false"}
          onClick={() => setSection("about")}
        >
          <Icon
            icon="solar:info-circle-linear"
            width={15}
            height={15}
            className="settings-pane__nav-icon"
          />
          <span className="settings-pane__nav-label">About</span>
          <span className="settings-pane__nav-count" />
        </button>
        <button
          type="button"
          className="settings-pane__nav-item"
          data-active={section === "providers" ? "true" : "false"}
          onClick={() => setSection("providers")}
        >
          <Icon
            icon="solar:cloud-check-linear"
            width={15}
            height={15}
            className="settings-pane__nav-icon"
          />
          <span className="settings-pane__nav-label">Providers</span>
          <span className="settings-pane__nav-count">
            {configuredProviders.length}
          </span>
        </button>
        <button
          type="button"
          className="settings-pane__nav-item"
          data-active={section === "tools" ? "true" : "false"}
          onClick={() => setSection("tools")}
        >
          <WrenchIcon size={15} className="settings-pane__nav-icon" />
          <span className="settings-pane__nav-label">Tools</span>
          <span className="settings-pane__nav-count">
            {toolSettings?.tools.length ?? "·"}
          </span>
        </button>
        <button
          type="button"
          className="settings-pane__nav-item"
          data-active={section === "mcp" ? "true" : "false"}
          onClick={() => setSection("mcp")}
        >
          <Icon
            icon="solar:server-square-cloud-linear"
            width={15}
            height={15}
            className="settings-pane__nav-icon"
          />
          <span className="settings-pane__nav-label">MCP</span>
          <span className="settings-pane__nav-count">{settings.servers.length}</span>
        </button>
        <button
          type="button"
          className="settings-pane__nav-item"
          data-active={section === "skills" ? "true" : "false"}
          onClick={() => setSection("skills")}
        >
          <Icon
            icon="solar:magic-stick-3-linear"
            width={15}
            height={15}
            className="settings-pane__nav-icon"
          />
          <span className="settings-pane__nav-label">Skills</span>
          <span className="settings-pane__nav-count">{skills?.length ?? "·"}</span>
        </button>
        <button
          type="button"
          className="settings-pane__nav-item"
          data-active={section === "commands" ? "true" : "false"}
          onClick={() => setSection("commands")}
        >
          <Icon
            icon="solar:command-linear"
            width={15}
            height={15}
            className="settings-pane__nav-icon"
          />
          <span className="settings-pane__nav-label">Commands</span>
        </button>
        <button
          type="button"
          className="settings-pane__nav-item"
          data-active={section === "memory" ? "true" : "false"}
          onClick={() => setSection("memory")}
        >
          <Icon
            icon="solar:notebook-bookmark-linear"
            width={15}
            height={15}
            className="settings-pane__nav-icon"
          />
          <span className="settings-pane__nav-label">Memory</span>
        </button>
        <button
          type="button"
          className="settings-pane__nav-item"
          data-active={section === "usage" ? "true" : "false"}
          onClick={() => setSection("usage")}
        >
          <Icon
            icon="solar:chart-2-linear"
            width={15}
            height={15}
            className="settings-pane__nav-icon"
          />
          <span className="settings-pane__nav-label">Usage</span>
        </button>
        <button
          type="button"
          className="settings-pane__nav-item"
          data-active={section === "subagents" ? "true" : "false"}
          onClick={() => setSection("subagents")}
        >
          <Icon
            icon="solar:branching-paths-down-linear"
            width={15}
            height={15}
            className="settings-pane__nav-icon"
          />
          <span className="settings-pane__nav-label">Agents</span>
          <span className="settings-pane__nav-count">
            {subAgentSettings.agents.length}
          </span>
        </button>
      </nav>

      <section className="settings-pane__main">
        {section === "about" ? (
          <AboutSection />
        ) : section === "providers" ? (
          <ProvidersSection
            openAiStatus={openAiStatus}
            anthropicStatus={anthropicStatus}
            googleStatus={googleStatus}
            kimiStatus={kimiStatus}
            deepSeekStatus={deepSeekStatus}
            openCodeGoStatus={openCodeGoStatus}
            openRouterStatus={openRouterStatus}
            openRouterModels={openRouterModels}
            availableModels={availableModels}
            loading={providersLoading}
            busy={providersBusy}
            message={providersMessage}
            onRefresh={() => {
              void loadOpenAiStatus();
              void loadAnthropicStatus();
              void loadGoogleStatus();
              void loadKimiStatus();
              void loadDeepSeekStatus();
              void loadOpenCodeGoStatus();
              void loadOpenRouterStatus();
            }}
            onConnect={() => void connectOpenAi()}
            onCancel={() => void cancelOpenAi()}
            onDisconnect={() => void disconnectOpenAi()}
            onConnectAnthropic={() => void connectAnthropic()}
            onCancelAnthropic={() => void cancelAnthropic()}
            onDisconnectAnthropic={() => void disconnectAnthropic()}
            onConnectGoogle={() => void connectGoogle()}
            onCancelGoogle={() => void cancelGoogle()}
            onDisconnectGoogle={() => void disconnectGoogle()}
            onConnectKimi={() => void connectKimi()}
            onCancelKimi={() => void cancelKimi()}
            onDisconnectKimi={() => void disconnectKimi()}
            onDisconnectDeepSeek={() => void disconnectDeepSeek()}
            onDeepSeekStatusChange={setDeepSeekStatus}
            onDisconnectOpenCodeGo={() => void disconnectOpenCodeGo()}
            onOpenCodeGoStatusChange={setOpenCodeGoStatus}
            onDisconnectOpenRouter={() => void disconnectOpenRouter()}
            onOpenRouterStatusChange={setOpenRouterStatus}
            onOpenRouterModelsChange={setOpenRouterModels}
            onOpenRouterChanged={handleOpenRouterChanged}
          />
        ) : section === "tools" ? (
          <ToolsSection
            settings={toolSettings}
            loading={toolsLoading}
            saving={toolsSaving}
            dirty={toolsDirty}
            status={toolsStatus}
            onSave={() => void saveToolSettings()}
            onUpdate={updateTool}
            onPlanModePromptChange={updatePlanModePrompt}
            onImageProviderChange={updateImageProvider}
            onOpenAiImageUseSubscriptionChange={updateOpenAiImageUseSubscription}
            onOpenAiImageApiKeyChange={updateOpenAiImageApiKey}
            onNanoBananaApiKeyChange={updateNanoBananaApiKey}
            onWebSearchProviderChange={updateWebSearchProvider}
            onShellPreferenceChange={updateShellPreference}
            onPermissionModeChange={updatePermissionMode}
            onPermissionRulesChange={updatePermissionRules}
            onNotificationsEnabledChange={updateNotificationsEnabled}
            onPonytailEnabledChange={updatePonytailEnabled}
            onRtkEnabledChange={updateRtkEnabled}
            onLspEnabledChange={updateLspEnabled}
            onMemoryEnabledChange={updateMemoryEnabled}
            onMemoryAutoSaveChange={updateMemoryAutoSave}
            onBrowserEnabledChange={updateBrowserEnabled}
            onBrowserScriptsEnabledChange={updateBrowserScriptsEnabled}
            onLspServerPathsChange={updateLspServerPaths}
            workspacePath={workspacePath}
            onLinkupApiKeyChange={updateLinkupApiKey}
            openAiStatus={openAiStatus}
          />
        ) : section === "mcp" ? (
          <McpSection
            loading={loading}
            saving={saving}
            probing={probing}
            dirty={dirty}
            status={status}
            parseError={parseError}
            jsonText={jsonText}
            onJsonChange={(value) => setJsonText(value)}
            onSave={() => void saveAndDetect()}
            servers={settings.servers}
            probes={probes}
            onSelectServer={(id) => {
              setSelectedServerId(id);
              setMcpAdvancedOpen(false);
            }}
            selectedServer={selectedServer}
            advancedOpen={mcpAdvancedOpen}
            onAdvancedOpenChange={setMcpAdvancedOpen}
            selectedProbe={selectedProbe}
            knownToolCounts={knownToolCounts}
            onToggleEnabled={toggleEnabled}
            onDeleteServer={(id) => void deleteServer(id)}
            onMount={handleEditorMount}
            onImport={() => void importMcpFromFile()}
            onAdd={() => setAddServerOpen(true)}
            onReprobe={() => void reprobeMcp()}
          />
        ) : section === "skills" ? (
          <SkillsSection
            skills={filteredSkills}
            allSkills={skills}
            loading={skillsLoading}
            saving={skillsSaving}
            dirty={skillsDirty}
            error={skillsError}
            status={skillsStatus}
            filter={skillFilter}
            onFilterChange={setSkillFilter}
            selectedSkill={selectedSkill}
            deleting={skillsDeleting}
            onSelectSkill={(name) => setSelectedSkillName(name)}
            onRefresh={() => void loadSkills()}
            onSave={() => void saveSkills()}
            onCreate={() => void createSkill()}
            onImport={(provider) => void importSkills(provider)}
            onToggleSkill={toggleSkillEnabled}
            onToggleSkillsBulk={setSkillsEnabledBulk}
            onRevealSkill={(skill) => void revealSkill(skill)}
            onDeleteSkill={(skill) => void deleteSkill(skill)}
            onSaveSkillContent={saveSkillContent}
          />
        ) : section === "commands" ? (
          <CommandsSection workspacePath={workspacePath} />
        ) : section === "memory" ? (
          <MemorySection workspacePath={workspacePath} />
        ) : section === "usage" ? (
          <UsageSection />
        ) : (
          <SubAgentsSection
            agents={filteredSubAgents}
            allAgents={subAgentSettings.agents}
            selectedAgent={selectedSubAgent}
            loading={subAgentsLoading}
            saving={subAgentsSaving}
            dirty={subAgentsDirty}
            error={subAgentsError}
            status={subAgentsStatus}
            filter={subAgentFilter}
            onFilterChange={setSubAgentFilter}
            availableModels={availableModels}
            onSelect={setSelectedSubAgentId}
            onAdd={addSubAgent}
            onDelete={deleteSubAgent}
            onSave={() => void saveSubAgents()}
            onUpdate={updateSubAgent}
            onImport={() => void importSubAgents()}
            onRescan={() => void importSubAgents()}
            onReveal={(agent) => void revealSubAgent(agent)}
          />
        )}
      </section>
      <AddServerModal
        open={addServerOpen}
        saving={saving}
        existingNames={settings.servers.map((server) => server.name)}
        onCancel={() => setAddServerOpen(false)}
        onAdd={addServers}
      />
    </div>
  );
}

// ---- About section -----------------------------------------------------

function AboutSection() {
  return (
    <div className="settings-pane__body settings-pane__body--about">
      <div className="settings-pane__about-hero">
        <span className="settings-pane__about-mark" aria-hidden>
          <SinewMark size={26} />
        </span>
        <div className="settings-pane__about-title">
          <h1>Sinew</h1>
        </div>
      </div>

      <p className="settings-pane__about-line">
        Sinew is a flexible AI coding harness. You shape it: tweak the description of
        every tool, turn the ones you don&apos;t need off, and the assistant only sees
        what you keep.
      </p>
      <p className="settings-pane__about-line">
        Run it minimal with a couple of tools, or unlock the full set : shell, search,
        MCP, web, images, sub-agents. Multi-provider by default.
      </p>

      <div className="settings-pane__about-links">
        <a
          className="settings-pane__about-link"
          href="https://discord.gg/MADQNHtZW"
          target="_blank"
          rel="noreferrer"
        >
          <Icon icon="simple-icons:discord" width={13} height={13} />
          <span>Discord</span>
        </a>
        <a
          className="settings-pane__about-link"
          href="https://github.com/Paseru/sinew"
          target="_blank"
          rel="noreferrer"
        >
          <Icon icon="simple-icons:github" width={13} height={13} />
          <span>GitHub</span>
        </a>
      </div>
    </div>
  );
}

// ---- Providers section -------------------------------------------------

type ProvidersSectionProps = {
  openAiStatus: OpenAiProviderStatus | null;
  anthropicStatus: AnthropicProviderStatus | null;
  googleStatus: GoogleProviderStatus | null;
  kimiStatus: KimiProviderStatus | null;
  deepSeekStatus: DeepSeekProviderStatus | null;
  openCodeGoStatus: OpenCodeGoProviderStatus | null;
  openRouterStatus: OpenRouterProviderStatus | null;
  openRouterModels: OpenRouterModel[];
  availableModels: readonly ModelEntry[];
  loading: boolean;
  busy: boolean;
  message: string | null;
  onRefresh: () => void;
  onConnect: () => void;
  onCancel: () => void;
  onDisconnect: () => void;
  onConnectAnthropic: () => void;
  onCancelAnthropic: () => void;
  onDisconnectAnthropic: () => void;
  onConnectGoogle: () => void;
  onCancelGoogle: () => void;
  onDisconnectGoogle: () => void;
  onConnectKimi: () => void;
  onCancelKimi: () => void;
  onDisconnectKimi: () => void;
  onDisconnectDeepSeek: () => void;
  onDeepSeekStatusChange: (status: DeepSeekProviderStatus) => void;
  onDisconnectOpenCodeGo: () => void;
  onOpenCodeGoStatusChange: (status: OpenCodeGoProviderStatus) => void;
  onDisconnectOpenRouter: () => void;
  onOpenRouterStatusChange: (status: OpenRouterProviderStatus) => void;
  onOpenRouterModelsChange: (models: OpenRouterModel[]) => void;
  onOpenRouterChanged: () => void;
};

function ProvidersSection({
  openAiStatus,
  anthropicStatus,
  googleStatus,
  kimiStatus,
  openRouterStatus,
  openRouterModels,
  availableModels,
  loading,
  busy,
  message,
  onRefresh,
  onConnect,
  onCancel,
  onDisconnect,
  onConnectAnthropic,
  onCancelAnthropic,
  onDisconnectAnthropic,
  onConnectGoogle,
  onCancelGoogle,
  onDisconnectGoogle,
  onConnectKimi,
  onCancelKimi,
  onDisconnectKimi,
  deepSeekStatus,
  onDisconnectDeepSeek,
  onDeepSeekStatusChange,
  openCodeGoStatus,
  onDisconnectOpenCodeGo,
  onOpenCodeGoStatusChange,
  onDisconnectOpenRouter,
  onOpenRouterStatusChange,
  onOpenRouterModelsChange,
  onOpenRouterChanged,
}: ProvidersSectionProps) {
  return (
    <>
      <header className="settings-pane__header">
        <div className="settings-pane__header-text">
          <h1 className="settings-pane__title">Providers</h1>
          <p className="settings-pane__subtitle">
            Connect model providers for Sinew.
          </p>
        </div>
        <div className="settings-pane__actions">
          {message && (
            <span
              className="settings-pane__status"
              data-tone={message === "Disconnected" ? "ok" : "pending"}
            >
              {message}
            </span>
          )}
          <button
            type="button"
            className="settings-pane__btn"
            onClick={onRefresh}
            disabled={loading || busy}
          >
            <Icon icon="solar:refresh-linear" width={13} height={13} />
            <span>{loading ? "Refreshing…" : "Refresh"}</span>
          </button>
        </div>
      </header>

      <div className="settings-pane__body settings-pane__body--providers">
        <ProviderCard
          name="Anthropic"
          icon="simple-icons:anthropic"
          description={
            anthropicStatus && anthropicStatus.installed === false
              ? "Claude models run through Claude Code, which is not installed. Install it from claude.com/claude-code, then sign in."
              : "Claude models run through your own Claude Code: Sinew drives the official claude command and never sees your credentials."
          }
          status={anthropicStatus}
          connectedMeta={[
            anthropicStatus?.email || "Signed in to Claude Code",
            anthropicStatus?.subscription
              ? `Claude ${anthropicStatus.subscription}`
              : anthropicStatus?.authMethod && anthropicStatus.authMethod !== "claude.ai"
                ? "API billing"
                : null,
          ]}
          loading={loading}
          busy={busy}
          onConnect={onConnectAnthropic}
          onCancel={onCancelAnthropic}
          onDisconnect={onDisconnectAnthropic}
        />
        <ProviderCard
          name="OpenAI"
          icon="simple-icons:openai"
          description="Use OAuth to connect your ChatGPT account for OpenAI models."
          status={openAiStatus}
          connectedMeta={[
            openAiStatus?.email || "Signed in",
            openAiStatus?.planType ?? null,
          ]}
          loading={loading}
          busy={busy}
          onConnect={onConnect}
          onCancel={onCancel}
          onDisconnect={onDisconnect}
        />
        <ProviderCard
          name="Google"
          icon="simple-icons:google"
          description="Use OAuth to connect your Google account for Gemini models."
          status={googleStatus}
          connectedMeta={[
            googleStatus?.email || "Signed in",
            googleStatus?.userTier ?? null,
            googleStatus?.projectId
              ? `Project ${googleStatus.projectId}`
              : null,
          ]}
          loading={loading}
          busy={busy}
          onConnect={onConnectGoogle}
          onCancel={onCancelGoogle}
          onDisconnect={onDisconnectGoogle}
        />
        <ProviderCard
          name="Kimi"
          icon="local:kimi"
          description="Use OAuth to connect your Kimi account for Kimi K2.7 Code."
          status={kimiStatus}
          connectedMeta={["Kimi OAuth"]}
          loading={loading}
          busy={busy}
          onConnect={onConnectKimi}
          onCancel={onCancelKimi}
          onDisconnect={onDisconnectKimi}
        />
        <DeepSeekProviderCard
          status={deepSeekStatus}
          busy={busy}
          onDisconnect={onDisconnectDeepSeek}
          onStatusChange={onDeepSeekStatusChange}
        />
        <OpenCodeGoProviderCard
          status={openCodeGoStatus}
          busy={busy}
          onDisconnect={onDisconnectOpenCodeGo}
          onStatusChange={onOpenCodeGoStatusChange}
        />
        <OpenRouterProviderCard
          status={openRouterStatus}
          models={openRouterModels}
          loading={loading}
          busy={busy}
          onDisconnect={onDisconnectOpenRouter}
          onStatusChange={onOpenRouterStatusChange}
          onModelsChange={onOpenRouterModelsChange}
          onChanged={onOpenRouterChanged}
        />
        <UnharnessedProviderCard models={availableModels} />
        <EarlierModelsCard models={availableModels} />
      </div>
    </>
  );
}

/// Which browser opens the links to a local dev server.
function LocalLinksSection() {
  const helium = useLocalLinksInHelium();
  return (
    <section className="settings-pane__tool-group">
      <div className="settings-pane__tool-group-head">
        <h2>Localhost links</h2>
      </div>
      <div className="settings-pane__tool-provider-switch" role="group" aria-label="Open localhost links in">
        <button type="button" data-active={helium ? "false" : "true"} onClick={() => setLocalLinksInHelium(false)}>
          Default browser
        </button>
        <button type="button" data-active={helium ? "true" : "false"} onClick={() => setLocalLinksInHelium(true)}>
          Helium
        </button>
      </div>
      <p className="settings-pane__field-hint">
        {helium
          ? "Links to localhost open in Helium, or in your default browser when Helium is not installed. Other links keep your default browser."
          : "Every link you click in Sinew opens in your default browser."}
      </p>
    </section>
  );
}

/// Switches for the older model versions the picker hides by default.
const UNHARNESSED_INSTALL = "curl -fsSL https://unharnessed.dev/install.sh | sh";

/// Unharnessed runs as its own agent: Sinew starts the user's install
/// (natively or in WSL) and never signs in for it.
function UnharnessedProviderCard({ models }: { models: readonly ModelEntry[] }) {
  const [status, setStatus] = useState<UnharnessedStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  const check = useCallback(() => {
    setChecking(true);
    api
      .getUnharnessedStatus()
      .then(setStatus)
      .catch(() => setStatus(null))
      .finally(() => setChecking(false));
  }, []);
  useEffect(() => {
    check();
  }, [check]);
  const count = models.filter((model) => model.provider === "unharnessed").length;
  const only = useUnharnessedOnly();
  const installed = Boolean(status?.installed);
  const where = status
    ? [status.inWsl ? "WSL" : null, status.nativePath ? "Windows" : null].filter(Boolean).join(" and ")
    : "";
  return (
    <section className="settings-pane__provider-card">
      <div className="settings-pane__provider-main">
        <div className="settings-pane__provider-mark" aria-hidden>
          <Icon icon="solar:infinity-bold" width={24} height={24} />
        </div>
        <div className="settings-pane__provider-copy">
          <div className="settings-pane__provider-title-row">
            <h2>Unharnessed</h2>
            <span className="settings-pane__chip" data-tone={checking ? "pending" : installed ? "ok" : "off"}>
              <span className="settings-pane__chip-dot" />
              {checking ? "Checking" : installed ? "Installed" : "Not installed"}
            </span>
          </div>
          <p>
            Unharnessed runs its own agent (its Python kernel, goals and compaction) and Sinew shows it here.
            Sign in to its providers in Unharnessed itself: run <code>unharnessed</code> in a terminal. A WSL
            project uses the WSL install.
          </p>
          {installed && (
            <div className="settings-pane__provider-meta">
              {where && <span>In {where}</span>}
              {status?.version && <span>{status.version}</span>}
              <span>{count > 0 ? `${count} models` : "No model yet: sign in to a provider, then Refresh"}</span>
            </div>
          )}
          {installed && (
            <div className="settings-pane__earlier-row">
              <span>Only Unharnessed models in the model picker</span>
              <button
                type="button"
                className="settings-pane__switch"
                role="switch"
                aria-checked={only}
                aria-label={only ? "Show every provider's models" : "Show only Unharnessed models"}
                data-on={only ? "true" : "false"}
                onClick={() => setUnharnessedOnly(!only)}
              >
                <span className="settings-pane__switch-thumb" />
              </button>
            </div>
          )}
          {status && !installed && (
            <div className="settings-pane__provider-meta">
              <span>
                Install it in your Ubuntu terminal: <code>{UNHARNESSED_INSTALL}</code>
              </span>
            </div>
          )}
        </div>
      </div>
      <div className="settings-pane__provider-actions">
        {status && !installed && (
          <button
            type="button"
            className="settings-pane__btn"
            onClick={() => {
              void navigator.clipboard.writeText(UNHARNESSED_INSTALL).then(() => setCopied(true));
            }}
          >
            <Icon icon={copied ? "solar:check-read-linear" : "solar:copy-linear"} width={13} height={13} />
            <span>{copied ? "Copied" : "Copy command"}</span>
          </button>
        )}
        <button type="button" className="settings-pane__btn" onClick={check} disabled={checking}>
          <Icon icon="solar:refresh-linear" width={13} height={13} />
          <span>Check again</span>
        </button>
      </div>
    </section>
  );
}

function EarlierModelsCard({ models }: { models: readonly ModelEntry[] }) {
  const enabled = useEnabledEarlierModels();
  const earlier = earlierModels(models);
  if (earlier.length === 0) return null;
  return (
    <section className="settings-pane__provider-card settings-pane__earlier-models">
      <div className="settings-pane__provider-copy">
        <h2>Earlier model versions</h2>
        <p>Hidden from the model picker. Turn on the ones you still want to use.</p>
      </div>
      {PROVIDERS.filter((provider) =>
        earlier.some((model) => model.provider === provider.value),
      ).map((provider) => (
        <div key={provider.value} className="settings-pane__earlier-group">
          <div className="settings-pane__earlier-provider">
            <Icon icon={provider.icon} width={13} height={13} />
            {provider.label}
          </div>
          {earlier
            .filter((model) => model.provider === provider.value)
            .map((model) => {
              const on = enabled.includes(model.value);
              return (
                <div key={model.value} className="settings-pane__earlier-row">
                  <span>{model.label}</span>
                  <button
                    type="button"
                    className="settings-pane__switch"
                    role="switch"
                    aria-checked={on}
                    aria-label={`${on ? "Hide" : "Show"} ${model.label}`}
                    data-on={on ? "true" : "false"}
                    onClick={() => setEarlierModelEnabled(model.value, !on)}
                  >
                    <span className="settings-pane__switch-thumb" />
                  </button>
                </div>
              );
            })}
        </div>
      ))}
    </section>
  );
}

type ProviderCardStatus =
  | OpenAiProviderStatus
  | AnthropicProviderStatus
  | GoogleProviderStatus
  | KimiProviderStatus
  | null;

type ProviderCardProps = {
  name: string;
  icon: string;
  description: string;
  status: ProviderCardStatus;
  connectedMeta: (string | null | undefined)[];
  loading: boolean;
  busy: boolean;
  onConnect: () => void;
  onCancel: () => void;
  onDisconnect: () => void;
};

function ProviderCard({
  name,
  icon,
  description,
  status,
  connectedMeta,
  loading,
  busy,
  onConnect,
  onCancel,
  onDisconnect,
}: ProviderCardProps) {
  const state = status?.connectionState ?? "disconnected";
  const connected = Boolean(status?.connected);
  const connecting = state === "connecting";
  const error = state === "error" ? status?.error : null;
  const statusLabel = connecting
    ? "Connecting"
    : connected
      ? "Connected"
      : state === "error"
        ? "Needs attention"
        : "Not connected";
  const statusTone = connecting
    ? "pending"
    : connected
      ? "ok"
      : state === "error"
        ? "error"
        : "off";
  const meta = connectedMeta.filter((item): item is string => Boolean(item));

  return (
    <section className="settings-pane__provider-card">
      <div className="settings-pane__provider-main">
        <div className="settings-pane__provider-mark" aria-hidden>
          <Icon icon={icon} width={24} height={24} />
        </div>
        <div className="settings-pane__provider-copy">
          <div className="settings-pane__provider-title-row">
            <h2>{name}</h2>
            <span className="settings-pane__chip" data-tone={statusTone}>
              <span className="settings-pane__chip-dot" />
              {statusLabel}
            </span>
          </div>
          <p>{description}</p>
          {connected && meta.length > 0 && (
            <div className="settings-pane__provider-meta">
              {meta.map((item) => (
                <span key={item}>{item}</span>
              ))}
            </div>
          )}
          {error && <div className="settings-pane__provider-error">{error}</div>}
        </div>
      </div>
      <div className="settings-pane__provider-actions">
        {connecting ? (
          <button
            type="button"
            className="settings-pane__btn"
            onClick={onCancel}
            disabled={busy}
          >
            <Icon icon="solar:close-circle-linear" width={13} height={13} />
            <span>Cancel</span>
          </button>
        ) : connected ? (
          <button
            type="button"
            className="settings-pane__btn"
            onClick={onDisconnect}
            disabled={busy}
          >
            <Icon icon="solar:logout-2-linear" width={13} height={13} />
            <span>{busy ? "Disconnecting..." : "Disconnect"}</span>
          </button>
        ) : (
          <button
            type="button"
            className="settings-pane__btn"
            data-primary="true"
            onClick={onConnect}
            disabled={loading || busy}
          >
            <Icon
              icon={busy ? "solar:refresh-linear" : "solar:login-2-linear"}
              width={13}
              height={13}
            />
            <span>{busy ? "Opening..." : "Connect"}</span>
          </button>
        )}
      </div>
    </section>
  );
}

type OpenRouterProviderCardProps = {
  status: OpenRouterProviderStatus | null;
  models: OpenRouterModel[];
  loading: boolean;
  busy: boolean;
  onDisconnect: () => void;
  onStatusChange: (status: OpenRouterProviderStatus) => void;
  onModelsChange: (models: OpenRouterModel[]) => void;
  onChanged: () => void;
};

type DeepSeekProviderCardProps = {
  status: DeepSeekProviderStatus | null;
  busy: boolean;
  onDisconnect: () => void;
  onStatusChange: (status: DeepSeekProviderStatus) => void;
};

function DeepSeekProviderCard({
  status,
  busy,
  onDisconnect,
  onStatusChange,
}: DeepSeekProviderCardProps) {
  const [apiKey, setApiKey] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const validationSeq = useRef(0);

  const displayStatus: DeepSeekProviderStatus = validating
    ? { connected: false, connectionState: "connecting" }
    : status ?? { connected: false, connectionState: "disconnected" };
  const state = displayStatus.connectionState;
  const connected = Boolean(displayStatus.connected);
  const connecting = state === "connecting";
  const error = validationError ?? (state === "error" ? displayStatus.error : null);
  const statusLabel = connecting
    ? "Connecting"
    : connected
      ? "Connected"
      : state === "error"
        ? "Needs attention"
        : "Not connected";
  const statusTone = connecting
    ? "pending"
    : connected
      ? "ok"
      : state === "error"
        ? "error"
        : "off";

  useEffect(() => {
    const key = apiKey.trim();
    validationSeq.current += 1;
    const seq = validationSeq.current;
    setValidationError(null);
    if (!key) {
      setValidating(false);
      return;
    }
    setValidating(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const next = await api.validateDeepSeekApiKey(key);
          if (validationSeq.current !== seq) return;
          onStatusChange(next);
          setApiKey("");
          setValidationError(null);
        } catch (err) {
          if (validationSeq.current !== seq) return;
          const message = err instanceof Error ? err.message : String(err);
          setValidationError(message);
          onStatusChange({
            connected: false,
            connectionState: "error",
            error: message,
          });
        } finally {
          if (validationSeq.current === seq) setValidating(false);
        }
      })();
    }, 650);
    return () => window.clearTimeout(timer);
  }, [apiKey, onStatusChange]);

  return (
    <section className="settings-pane__provider-card settings-pane__provider-card--deepseek">
      <div className="settings-pane__provider-main">
        <div className="settings-pane__provider-mark" aria-hidden>
          <Icon icon="simple-icons:deepseek" width={24} height={24} />
        </div>
        <div className="settings-pane__provider-copy">
          <div className="settings-pane__provider-title-row">
            <h2>DeepSeek</h2>
            <span className="settings-pane__chip" data-tone={statusTone}>
              <span className="settings-pane__chip-dot" />
              {statusLabel}
            </span>
          </div>
          <p>Use DeepSeek V4 Flash and Pro with your own DeepSeek API key.</p>
          {error && <div className="settings-pane__provider-error">{error}</div>}
        </div>
      </div>

      <div className="settings-pane__provider-detail">
        <label className="settings-pane__tool-credential">
          <span className="settings-pane__tool-credential-label">API key</span>
          <div className="settings-pane__tool-credential-field">
            <input
              type={revealed ? "text" : "password"}
              value={apiKey}
              placeholder={connected ? displayStatus.keyPreview ?? "Key saved" : "sk-..."}
              onChange={(event) => setApiKey(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <div className="settings-pane__tool-credential-actions">
              <button
                type="button"
                className="settings-pane__icon-btn"
                onClick={() => setRevealed((value) => !value)}
                title={revealed ? "Hide key" : "Show key"}
                aria-label={revealed ? "Hide key" : "Show key"}
              >
                <Icon
                  icon={revealed ? "solar:eye-closed-linear" : "solar:eye-linear"}
                  width={13}
                  height={13}
                />
              </button>
              {connected && (
                <button
                  type="button"
                  className="settings-pane__icon-btn"
                  onClick={onDisconnect}
                  disabled={busy}
                  title="Remove API key"
                  aria-label="Remove API key"
                >
                  <Icon icon="solar:trash-bin-trash-linear" width={13} height={13} />
                </button>
              )}
            </div>
          </div>
        </label>
      </div>
    </section>
  );
}

type OpenCodeGoProviderCardProps = {
  status: OpenCodeGoProviderStatus | null;
  busy: boolean;
  onDisconnect: () => void;
  onStatusChange: (status: OpenCodeGoProviderStatus) => void;
};

function OpenCodeGoProviderCard({
  status,
  busy,
  onDisconnect,
  onStatusChange,
}: OpenCodeGoProviderCardProps) {
  const [apiKey, setApiKey] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const validationSeq = useRef(0);

  const displayStatus: OpenCodeGoProviderStatus = validating
    ? { connected: false, connectionState: "connecting" }
    : status ?? { connected: false, connectionState: "disconnected" };
  const state = displayStatus.connectionState;
  const connected = Boolean(displayStatus.connected);
  const connecting = state === "connecting";
  const error = validationError ?? (state === "error" ? displayStatus.error : null);
  const statusLabel = connecting
    ? "Connecting"
    : connected
      ? "Connected"
      : state === "error"
        ? "Needs attention"
        : "Not connected";
  const statusTone = connecting
    ? "pending"
    : connected
      ? "ok"
      : state === "error"
        ? "error"
        : "off";

  useEffect(() => {
    const key = apiKey.trim();
    validationSeq.current += 1;
    const seq = validationSeq.current;
    setValidationError(null);
    if (!key) {
      setValidating(false);
      return;
    }
    setValidating(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const next = await api.validateOpenCodeGoApiKey(key);
          if (validationSeq.current !== seq) return;
          onStatusChange(next);
          setApiKey("");
          setValidationError(null);
        } catch (err) {
          if (validationSeq.current !== seq) return;
          const message = err instanceof Error ? err.message : String(err);
          setValidationError(message);
          onStatusChange({
            connected: false,
            connectionState: "error",
            error: message,
          });
        } finally {
          if (validationSeq.current === seq) setValidating(false);
        }
      })();
    }, 650);
    return () => window.clearTimeout(timer);
  }, [apiKey, onStatusChange]);

  return (
    <section className="settings-pane__provider-card settings-pane__provider-card--opencode-go">
      <div className="settings-pane__provider-main">
        <div className="settings-pane__provider-mark" aria-hidden>
          <Icon icon="solar:code-square-bold" width={24} height={24} />
        </div>
        <div className="settings-pane__provider-copy">
          <div className="settings-pane__provider-title-row">
            <h2>OpenCode Go</h2>
            <span className="settings-pane__chip" data-tone={statusTone}>
              <span className="settings-pane__chip-dot" />
              {statusLabel}
            </span>
          </div>
          <p>
            Use the OpenCode Go subscription models (Kimi, DeepSeek, GLM, Qwen,
            and more) with your OpenCode Go API key. Separate from your own
            DeepSeek / GPT provider keys.
          </p>
          {error && <div className="settings-pane__provider-error">{error}</div>}
        </div>
      </div>

      <div className="settings-pane__provider-detail">
        <label className="settings-pane__tool-credential">
          <span className="settings-pane__tool-credential-label">API key</span>
          <div className="settings-pane__tool-credential-field">
            <input
              type={revealed ? "text" : "password"}
              value={apiKey}
              placeholder={connected ? displayStatus.keyPreview ?? "Key saved" : "sk-..."}
              onChange={(event) => setApiKey(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <div className="settings-pane__tool-credential-actions">
              <button
                type="button"
                className="settings-pane__icon-btn"
                onClick={() => setRevealed((value) => !value)}
                title={revealed ? "Hide key" : "Show key"}
                aria-label={revealed ? "Hide key" : "Show key"}
              >
                <Icon
                  icon={revealed ? "solar:eye-closed-linear" : "solar:eye-linear"}
                  width={13}
                  height={13}
                />
              </button>
              {connected && (
                <button
                  type="button"
                  className="settings-pane__icon-btn"
                  onClick={onDisconnect}
                  disabled={busy}
                  title="Remove API key"
                  aria-label="Remove API key"
                >
                  <Icon icon="solar:trash-bin-trash-linear" width={13} height={13} />
                </button>
              )}
            </div>
          </div>
        </label>
      </div>
    </section>
  );
}

function OpenRouterProviderCard({
  status,
  models,
  loading,
  busy,
  onDisconnect,
  onStatusChange,
  onModelsChange,
  onChanged,
}: OpenRouterProviderCardProps) {
  const [apiKey, setApiKey] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<OpenRouterModelSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [mutatingModelId, setMutatingModelId] = useState<string | null>(null);
  const validationSeq = useRef(0);
  const searchSeq = useRef(0);

  const displayStatus: OpenRouterProviderStatus = validating
    ? {
        connected: false,
        connectionState: "connecting",
        modelCount: models.length,
      }
    : status ?? {
        connected: false,
        connectionState: "disconnected",
        modelCount: models.length,
      };
  const state = displayStatus.connectionState;
  const connected = Boolean(displayStatus.connected);
  const connecting = state === "connecting";
  const error = validationError ?? (state === "error" ? displayStatus.error : null);
  const statusLabel = connecting
    ? "Connecting"
    : connected
      ? "Connected"
      : state === "error"
        ? "Needs attention"
        : "Not connected";
  const statusTone = connecting
    ? "pending"
    : connected
      ? "ok"
      : state === "error"
        ? "error"
        : "off";
  const modelIds = useMemo(() => new Set(models.map((model) => model.id)), [models]);
  const searchEnabled = connected && !validating;

  useEffect(() => {
    const key = apiKey.trim();
    validationSeq.current += 1;
    const seq = validationSeq.current;
    setValidationError(null);
    if (!key) {
      setValidating(false);
      return;
    }
    setValidating(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const next = await api.validateOpenRouterApiKey(key);
          if (validationSeq.current !== seq) return;
          onStatusChange(next);
          setApiKey("");
          setValidationError(null);
          onChanged();
        } catch (err) {
          if (validationSeq.current !== seq) return;
          const message = err instanceof Error ? err.message : String(err);
          setValidationError(message);
          onStatusChange({
            connected: false,
            connectionState: "error",
            modelCount: models.length,
            error: message,
          });
        } finally {
          if (validationSeq.current === seq) setValidating(false);
        }
      })();
    }, 650);
    return () => window.clearTimeout(timer);
  }, [apiKey, models.length, onChanged, onStatusChange]);

  useEffect(() => {
    const trimmed = query.trim();
    searchSeq.current += 1;
    const seq = searchSeq.current;
    setSearchError(null);
    if (!trimmed || !searchEnabled) {
      setSearching(false);
      setResults([]);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const found = await api.searchOpenRouterModels(trimmed);
          if (searchSeq.current !== seq) return;
          setResults(found);
        } catch (err) {
          if (searchSeq.current !== seq) return;
          const message = err instanceof Error ? err.message : String(err);
          setSearchError(message);
          setResults([]);
          onStatusChange({
            connected: false,
            connectionState: "error",
            modelCount: models.length,
            error: message,
          });
        } finally {
          if (searchSeq.current === seq) setSearching(false);
        }
      })();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [models.length, onStatusChange, query, searchEnabled]);

  const addModel = async (model: OpenRouterModelSearchResult) => {
    setMutatingModelId(model.id);
    setSearchError(null);
    try {
      const cleanName = sanitizeOpenRouterName(model.name) || model.id;
      const next = await api.addOpenRouterModel({ ...model, name: cleanName });
      onModelsChange(next);
      onStatusChange({
        ...(status ?? displayStatus),
        connected: true,
        connectionState: "connected",
        modelCount: next.length,
        error: null,
      });
      onChanged();
      setQuery("");
      setSearchError(null);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : String(err));
    } finally {
      setMutatingModelId(null);
    }
  };

  const removeModel = async (id: string) => {
    setMutatingModelId(id);
    setSearchError(null);
    try {
      const next = await api.removeOpenRouterModel(id);
      onModelsChange(next);
      if (status) {
        onStatusChange({ ...status, modelCount: next.length });
      }
      onChanged();
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : String(err));
    } finally {
      setMutatingModelId(null);
    }
  };

  return (
    <section className="settings-pane__provider-card settings-pane__provider-card--openrouter">
      <div className="settings-pane__provider-main">
        <div className="settings-pane__provider-mark" aria-hidden>
          <Icon icon="simple-icons:openrouter" width={24} height={24} />
        </div>
        <div className="settings-pane__provider-copy">
          <div className="settings-pane__provider-title-row">
            <h2>OpenRouter</h2>
            <span className="settings-pane__chip" data-tone={statusTone}>
              <span className="settings-pane__chip-dot" />
              {statusLabel}
            </span>
          </div>
          <p>Use any OpenRouter model with your own API key.</p>
          {error && <div className="settings-pane__provider-error">{error}</div>}
        </div>
      </div>

      <div className="settings-pane__provider-detail">
        <label className="settings-pane__tool-credential">
          <span className="settings-pane__tool-credential-label">API key</span>
          <div className="settings-pane__tool-credential-field">
            <input
              type={revealed ? "text" : "password"}
              value={apiKey}
              placeholder={connected ? displayStatus.keyPreview ?? "Key saved" : "sk-or-..."}
              onChange={(event) => setApiKey(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <div className="settings-pane__tool-credential-actions">
              <button
                type="button"
                className="settings-pane__icon-btn"
                onClick={() => setRevealed((value) => !value)}
                title={revealed ? "Hide key" : "Show key"}
                aria-label={revealed ? "Hide key" : "Show key"}
              >
                <Icon
                  icon={revealed ? "solar:eye-closed-linear" : "solar:eye-linear"}
                  width={13}
                  height={13}
                />
              </button>
              {connected && (
                <button
                  type="button"
                  className="settings-pane__icon-btn"
                  onClick={onDisconnect}
                  disabled={busy}
                  title="Remove API key"
                  aria-label="Remove API key"
                >
                  <Icon icon="solar:trash-bin-trash-linear" width={13} height={13} />
                </button>
              )}
            </div>
          </div>
        </label>

        <label className="settings-pane__tool-credential">
          <span className="settings-pane__tool-credential-label">Search</span>
          <div className="settings-pane__tool-credential-field">
            <input
              type="text"
              value={query}
              disabled={!searchEnabled}
              placeholder={searchEnabled ? "Type a model name…" : "Save a valid key first"}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </label>

        {searchEnabled && query.trim() !== "" && (
          <div className="settings-pane__openrouter-results" aria-live="polite">
            {searching ? (
              <div className="settings-pane__openrouter-hint">Searching…</div>
            ) : searchError ? (
              <div className="settings-pane__provider-error">{searchError}</div>
            ) : results.length === 0 ? (
              <div className="settings-pane__openrouter-hint">No matching model.</div>
            ) : (
              results.map((model) => {
                const added = modelIds.has(model.id);
                const label = sanitizeOpenRouterName(model.name) || model.id;
                return (
                  <div key={model.id} className="settings-pane__openrouter-row">
                    <span title={model.id}>{label}</span>
                    {added ? (
                      <span className="settings-pane__openrouter-added">Added</span>
                    ) : (
                      <button
                        type="button"
                        className="settings-pane__btn"
                        onClick={() => void addModel(model)}
                        disabled={mutatingModelId === model.id}
                      >
                        <Icon icon="solar:add-circle-linear" width={13} height={13} />
                        <span>{mutatingModelId === model.id ? "Adding…" : "Add"}</span>
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {models.length > 0 && (
          <div className="settings-pane__openrouter-list">
            {models.map((model) => {
              const label = sanitizeOpenRouterName(model.name) || model.id;
              return (
                <div key={model.id} className="settings-pane__openrouter-row">
                  <span title={model.id}>{label}</span>
                  <button
                    type="button"
                    className="settings-pane__icon-btn"
                    onClick={() => void removeModel(model.id)}
                    disabled={mutatingModelId === model.id}
                    title="Remove model"
                    aria-label={`Remove ${label}`}
                  >
                    <Icon icon="solar:trash-bin-trash-linear" width={13} height={13} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

// ---- Tools section -----------------------------------------------------

type ToolsSectionProps = {
  settings: ToolSettings | null;
  loading: boolean;
  saving: boolean;
  dirty: boolean;
  status: string | null;
  onSave: () => void;
  onUpdate: (name: string, patch: Partial<ToolConfig>) => void;
  onPlanModePromptChange: (value: string) => void;
  onImageProviderChange: (value: ImageProvider) => void;
  onOpenAiImageUseSubscriptionChange: (value: boolean) => void;
  onOpenAiImageApiKeyChange: (value: string) => void;
  onNanoBananaApiKeyChange: (value: string) => void;
  onWebSearchProviderChange: (value: WebSearchProvider) => void;
  onShellPreferenceChange: (value: ShellPreference) => void;
  onPermissionModeChange: (value: PermissionMode) => void;
  onPermissionRulesChange: (value: PermissionRules) => void;
  onNotificationsEnabledChange: (value: boolean) => void;
  onPonytailEnabledChange: (value: boolean) => void;
  onRtkEnabledChange: (value: boolean) => void;
  onLspEnabledChange: (value: boolean) => void;
  onMemoryEnabledChange: (value: boolean) => void;
  onMemoryAutoSaveChange: (value: boolean) => void;
  onBrowserEnabledChange: (value: boolean) => void;
  onBrowserScriptsEnabledChange: (value: boolean) => void;
  onLspServerPathsChange: (value: Record<string, string>) => void;
  workspacePath: string;
  onLinkupApiKeyChange: (value: string) => void;
  openAiStatus: OpenAiProviderStatus | null;
};

const TOOL_GROUPS = [
  { id: "main", label: "Main Agent" },
  { id: "swarm", label: "Swarm Agents" },
] as const;

type ToolGroupId = (typeof TOOL_GROUPS)[number]["id"];

const SWARM_TOOL_NAMES = new Set([
  "send_message",
  "task_list",
]);

function ToolsSection({
  settings,
  loading,
  saving,
  dirty,
  status,
  onSave,
  onUpdate,
  onPlanModePromptChange,
  onImageProviderChange,
  onOpenAiImageUseSubscriptionChange,
  onOpenAiImageApiKeyChange,
  onNanoBananaApiKeyChange,
  onWebSearchProviderChange,
  onShellPreferenceChange,
  onPermissionModeChange,
  onPermissionRulesChange,
  onNotificationsEnabledChange,
  onPonytailEnabledChange,
  onRtkEnabledChange,
  onLspEnabledChange,
  onLspServerPathsChange,
  onMemoryEnabledChange,
  onMemoryAutoSaveChange,
  onBrowserEnabledChange,
  onBrowserScriptsEnabledChange,
  workspacePath,
  onLinkupApiKeyChange,
  openAiStatus,
}: ToolsSectionProps) {
  const tools = settings?.tools ?? [];
  const planModePrompt = settings?.planModePrompt ?? "";
  const defaultPlanModePrompt = settings?.defaultPlanModePrompt ?? "";
  const imageProvider = settings?.imageProvider ?? "gptImage2";
  const openaiImageUseSubscription = settings?.openaiImageUseSubscription ?? false;
  const openaiImageApiKey = settings?.openaiImageApiKey ?? "";
  const nanoBananaApiKey = settings?.nanoBananaApiKey ?? "";
  const webSearchProvider = settings?.webSearchProvider ?? "classic";
  const linkupApiKey = settings?.linkupApiKey ?? "";
  const shellPreference = settings?.shellPreference ?? "auto";
  const notificationsEnabled = settings?.notificationsEnabled ?? true;
  const ponytailEnabled = settings?.ponytailEnabled ?? false;
  const rtkEnabled = settings?.rtkEnabled ?? false;
  const permissionMode = settings?.permissionMode ?? "auto";
  const permissionRules = settings?.permissionRules ?? { allow: [], ask: [], deny: [] };
  const openAiConnected = openAiStatus?.connected === true;
  const subscriptionActive =
    imageProvider === "gptImage2" && openAiConnected && openaiImageUseSubscription;
  const showImageKeyField =
    imageProvider === "nanoBanana2" || !subscriptionActive;
  const activeImageKey =
    imageProvider === "nanoBanana2" ? nanoBananaApiKey : openaiImageApiKey;
  const hasImageTool = tools.some((tool) => canonicalToolName(tool.name) === "create_image");
  const hasWebSearchTool = tools.some((tool) => canonicalToolName(tool.name) === "web_search");
  const enabledCount = tools.filter((tool) => tool.enabled).length;
  const groups = TOOL_GROUPS.map((group) => {
    const groupTools = tools.filter((tool) => toolGroupId(tool) === group.id);
    return {
      ...group,
      tools: groupTools,
      enabled: groupTools.filter((tool) => tool.enabled).length,
    };
  }).filter((group) => group.tools.length > 0);

  return (
    <>
      <header className="settings-pane__header">
        <div className="settings-pane__header-text">
          <h1 className="settings-pane__title">Tools</h1>
          <p className="settings-pane__subtitle">
            {loading ? "Loading…" : `${enabledCount}/${tools.length} enabled`}
          </p>
        </div>
        <div className="settings-pane__actions">
          {status && (
            <span
              className="settings-pane__status"
              data-tone={status === "Saved" || status === "Deleted" ? "ok" : "error"}
            >
              {status}
            </span>
          )}
          <button
            type="button"
            className="settings-pane__btn"
            data-primary="true"
            onClick={onSave}
            disabled={loading || saving || !dirty}
          >
            <Icon
              icon={saving ? "solar:refresh-linear" : "solar:diskette-linear"}
              width={13}
              height={13}
            />
            <span>{saving ? "Saving…" : "Save"}</span>
          </button>
        </div>
      </header>

      <div className="settings-pane__body settings-pane__body--tools">
        <div className="settings-pane__tool-settings-list">
          <section className="settings-pane__tool-group">
            <div className="settings-pane__tool-group-head">
              <h2>Plan mode prompt</h2>
              <span>
                {planModePrompt === defaultPlanModePrompt ? "Default" : "Custom"}
              </span>
            </div>
            <PlanModePromptSettingsItem
              value={planModePrompt}
              defaultValue={defaultPlanModePrompt}
              onChange={onPlanModePromptChange}
            />
          </section>
          {hasImageTool && (
            <section className="settings-pane__tool-group">
              <div className="settings-pane__tool-group-head">
                <h2>Image generation</h2>
              </div>
              <div
                className="settings-pane__tool-provider-switch"
                role="group"
                aria-label="Image provider"
              >
                <button
                  type="button"
                  data-active={imageProvider === "gptImage2" ? "true" : "false"}
                  onClick={() => onImageProviderChange("gptImage2")}
                >
                  GPT Image 2
                </button>
                <button
                  type="button"
                  data-active={imageProvider === "nanoBanana2" ? "true" : "false"}
                  onClick={() => onImageProviderChange("nanoBanana2")}
                >
                  Nano Banana 2
                </button>
              </div>
              {imageProvider === "gptImage2" && (
                <div
                  className="settings-pane__tool-toggle-row"
                  data-disabled={openAiConnected ? "false" : "true"}
                >
                  <div className="settings-pane__tool-toggle-text">
                    <span className="settings-pane__tool-toggle-label">
                      Use OpenAI subscription
                    </span>
                    <span className="settings-pane__tool-toggle-hint">
                      {openAiConnected
                        ? "Authenticate image requests with your connected OpenAI account instead of an API key."
                        : "Connect OpenAI in Settings → Providers to use your subscription."}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="settings-pane__switch"
                    role="switch"
                    aria-checked={subscriptionActive}
                    aria-label={
                      subscriptionActive
                        ? "Disable OpenAI subscription mode"
                        : "Enable OpenAI subscription mode"
                    }
                    data-on={subscriptionActive ? "true" : "false"}
                    disabled={!openAiConnected}
                    onClick={() =>
                      onOpenAiImageUseSubscriptionChange(!openaiImageUseSubscription)
                    }
                  >
                    <span className="settings-pane__switch-thumb" />
                  </button>
                </div>
              )}
              {showImageKeyField && (
                <ApiKeyField
                  label={
                    imageProvider === "nanoBanana2"
                      ? "Gemini API key"
                      : "OpenAI API key"
                  }
                  value={activeImageKey}
                  placeholder={imageProvider === "nanoBanana2" ? "AIza..." : "sk-..."}
                  onChange={
                    imageProvider === "nanoBanana2"
                      ? onNanoBananaApiKeyChange
                      : onOpenAiImageApiKeyChange
                  }
                />
              )}
            </section>
          )}
          {hasWebSearchTool && (
            <section className="settings-pane__tool-group">
              <div className="settings-pane__tool-group-head">
                <h2>Web search</h2>
              </div>
              <div
                className="settings-pane__tool-provider-switch"
                role="group"
                aria-label="Web search provider"
              >
                <button
                  type="button"
                  data-active={webSearchProvider === "classic" ? "true" : "false"}
                  onClick={() => onWebSearchProviderChange("classic")}
                >
                  Classic
                </button>
                <button
                  type="button"
                  data-active={webSearchProvider === "linkup" ? "true" : "false"}
                  onClick={() => onWebSearchProviderChange("linkup")}
                >
                  LinkUp
                </button>
              </div>
              {webSearchProvider === "linkup" && (
                <ApiKeyField
                  label="LinkUp API key"
                  value={linkupApiKey}
                  placeholder="linkup key"
                  onChange={onLinkupApiKeyChange}
                />
              )}
            </section>
          )}
          <section className="settings-pane__tool-group">
            <div className="settings-pane__tool-group-head">
              <h2>Notifications</h2>
            </div>
            <div
              className="settings-pane__tool-provider-switch"
              role="group"
              aria-label="Desktop notifications"
            >
              <button
                type="button"
                data-active={notificationsEnabled ? "true" : "false"}
                onClick={() => onNotificationsEnabledChange(true)}
              >
                On
              </button>
              <button
                type="button"
                data-active={!notificationsEnabled ? "true" : "false"}
                onClick={() => onNotificationsEnabledChange(false)}
              >
                Off
              </button>
            </div>
            <p className="settings-pane__field-hint">
              {notificationsEnabled
                ? "Sinew pings the taskbar and sends an OS notification when the agent finishes a turn or asks a question and the window is not focused."
                : "Sinew stays silent. You'll need to come back to the window to know an answer is ready."}
            </p>
          </section>
          <section className="settings-pane__tool-group">
            <div className="settings-pane__tool-group-head">
              <h2>Ponytail</h2>
            </div>
            <div
              className="settings-pane__tool-provider-switch"
              role="group"
              aria-label="Ponytail lazy senior dev mode"
            >
              <button
                type="button"
                data-active={ponytailEnabled ? "true" : "false"}
                onClick={() => onPonytailEnabledChange(true)}
              >
                On
              </button>
              <button
                type="button"
                data-active={!ponytailEnabled ? "true" : "false"}
                onClick={() => onPonytailEnabledChange(false)}
              >
                Off
              </button>
            </div>
            <p className="settings-pane__field-hint">
              {ponytailEnabled
                ? "Ponytail is active. The agent follows a YAGNI philosophy: it reuses existing code, avoids unnecessary abstractions, and writes the shortest working diff."
                : "Ponytail is off. The agent uses its default coding style without additional constraints."}
            </p>
          </section>
          <section className="settings-pane__tool-group">
            <div className="settings-pane__tool-group-head">
              <h2>RTK</h2>
            </div>
            <div
              className="settings-pane__tool-provider-switch"
              role="group"
              aria-label="RTK command compression"
            >
              <button
                type="button"
                data-active={rtkEnabled ? "true" : "false"}
                onClick={() => onRtkEnabledChange(true)}
              >
                On
              </button>
              <button
                type="button"
                data-active={!rtkEnabled ? "true" : "false"}
                onClick={() => onRtkEnabledChange(false)}
              >
                Off
              </button>
            </div>
            <p className="settings-pane__field-hint">
              {rtkEnabled
                ? "RTK is active. Shell commands (git, cargo, npm, etc.) are automatically routed through RTK for compressed output, reducing token usage by 60–90%."
                : "RTK is off. Shell output goes to the context as-is. Requires the rtk binary on the system PATH."}
            </p>
          </section>
          <DiagnosticsSettings
            workspacePath={workspacePath}
            enabled={settings?.lspEnabled ?? true}
            serverPaths={settings?.lspServerPaths ?? {}}
            onEnabledChange={onLspEnabledChange}
            onServerPathsChange={onLspServerPathsChange}
          />
          <section className="settings-pane__tool-group">
            <div className="settings-pane__tool-group-head">
              <h2>Browser</h2>
            </div>
            <div className="settings-pane__tool-provider-switch" role="group" aria-label="Browser">
              <button
                type="button"
                data-active={settings?.browserEnabled !== false ? "true" : "false"}
                onClick={() => onBrowserEnabledChange(true)}
              >
                On
              </button>
              <button
                type="button"
                data-active={settings?.browserEnabled === false ? "true" : "false"}
                onClick={() => onBrowserEnabledChange(false)}
              >
                Off
              </button>
            </div>
            {settings?.browserEnabled !== false && (
              <div
                className="settings-pane__tool-provider-switch"
                role="group"
                aria-label="Page scripts and uploads"
              >
                <button
                  type="button"
                  data-active={settings?.browserScriptsEnabled !== true ? "true" : "false"}
                  onClick={() => onBrowserScriptsEnabledChange(false)}
                >
                  Safe
                </button>
                <button
                  type="button"
                  data-active={settings?.browserScriptsEnabled === true ? "true" : "false"}
                  onClick={() => onBrowserScriptsEnabledChange(true)}
                >
                  Scripts and uploads
                </button>
              </div>
            )}
            <p className="settings-pane__field-hint">
              {settings?.browserEnabled === false
                ? "The agent has no browser."
                : settings?.browserScriptsEnabled === true
                  ? "The agent can also run JavaScript in pages (browser_eval) and send project files to them (browser_upload). A malicious page could try to talk it into misusing them."
                  : "The agent drives Chrome: it reads pages, clicks, types, and checks the console, network and performance. Running JavaScript in pages and uploading files are off."}
            </p>
          </section>
          <LocalLinksSection />
          <section className="settings-pane__tool-group">
            <div className="settings-pane__tool-group-head">
              <h2>Memory</h2>
            </div>
            <div className="settings-pane__tool-provider-switch" role="group" aria-label="Memory">
              <button
                type="button"
                data-active={settings?.memoryEnabled !== false ? "true" : "false"}
                onClick={() => onMemoryEnabledChange(true)}
              >
                On
              </button>
              <button
                type="button"
                data-active={settings?.memoryEnabled === false ? "true" : "false"}
                onClick={() => onMemoryEnabledChange(false)}
              >
                Off
              </button>
            </div>
            {settings?.memoryEnabled !== false && (
              <div
                className="settings-pane__tool-provider-switch"
                role="group"
                aria-label="Who saves memories"
              >
                <button
                  type="button"
                  data-active={settings?.memoryAutoSave !== false ? "true" : "false"}
                  onClick={() => onMemoryAutoSaveChange(true)}
                >
                  Agent decides
                </button>
                <button
                  type="button"
                  data-active={settings?.memoryAutoSave === false ? "true" : "false"}
                  onClick={() => onMemoryAutoSaveChange(false)}
                >
                  Only when asked
                </button>
              </div>
            )}
            <p className="settings-pane__field-hint">
              {settings?.memoryEnabled === false
                ? "Off. Every conversation starts from the project files only."
                : settings?.memoryAutoSave === false
                  ? "The agent reads its memory every turn but only saves when you ask (\"remember…\", /remember)."
                  : "The agent reads its memory every turn and saves what is worth keeping: your preferences, your corrections, durable facts about the project. Review it in Settings → Memory."}
            </p>
          </section>
          <section className="settings-pane__tool-group">
            <div className="settings-pane__tool-group-head">
              <h2>Permissions</h2>
            </div>
            <div
              className="settings-pane__tool-provider-switch"
              role="group"
              aria-label="Permission mode"
            >
              <button
                type="button"
                data-active={permissionMode === "full_access" ? "true" : "false"}
                onClick={() => onPermissionModeChange("full_access")}
              >
                Full access
              </button>
              <button
                type="button"
                data-active={permissionMode === "auto" ? "true" : "false"}
                onClick={() => onPermissionModeChange("auto")}
              >
                Auto
              </button>
              <button
                type="button"
                data-active={permissionMode === "ask_shell" ? "true" : "false"}
                onClick={() => onPermissionModeChange("ask_shell")}
              >
                Ask for shell
              </button>
              <button
                type="button"
                data-active={permissionMode === "ask_all" ? "true" : "false"}
                onClick={() => onPermissionModeChange("ask_all")}
              >
                Ask for everything
              </button>
            </div>
            <p className="settings-pane__field-hint">
              {permissionMode === "full_access"
                ? "Nothing asks for approval. Machine-wiping commands (rm -rf /, format C:, mkfs…) and your deny rules still block, and your ask rules still ask."
                : permissionMode === "auto"
                ? "The agent runs freely. Machine-wiping commands (rm -rf /, format C:, mkfs…) are always blocked, and risky ones (git push --force, rm -rf outside the project and temp folders, curl | sh…) ask first."
                : permissionMode === "ask_shell"
                  ? "Every shell command asks for approval unless an allow rule covers it. File edits stay automatic."
                  : "Shell commands, file edits and MCP tools all ask for approval unless an allow rule covers them."}
            </p>
            {(["allow", "ask", "deny"] as const).map((list) => (
              <PermissionRuleList
                key={list}
                list={list}
                rules={permissionRules[list]}
                onChange={(rules) =>
                  onPermissionRulesChange({ ...permissionRules, [list]: rules })
                }
              />
            ))}
            <p className="settings-pane__field-hint">
              One rule per line: <code>bash: npm run *</code>, <code>edit: src/**</code>,{" "}
              <code>mcp: mcp__github__*</code>. Projects can add their own in{" "}
              <code>.sinew/permissions.json</code> ("Always allow in this project" writes
              there). Deny beats ask, ask beats allow; the built-in blocklist always wins.
            </p>
          </section>
          {IS_WINDOWS && (
            <section className="settings-pane__tool-group">
              <div className="settings-pane__tool-group-head">
                <h2>Terminal &amp; shell</h2>
              </div>
              <div
                className="settings-pane__tool-provider-switch"
                role="group"
                aria-label="Shell"
              >
                <button
                  type="button"
                  data-active={shellPreference === "auto" ? "true" : "false"}
                  onClick={() => onShellPreferenceChange("auto")}
                >
                  Auto
                </button>
                <button
                  type="button"
                  data-active={shellPreference === "powershell" ? "true" : "false"}
                  onClick={() => onShellPreferenceChange("powershell")}
                >
                  PowerShell
                </button>
                <button
                  type="button"
                  data-active={shellPreference === "wsl" ? "true" : "false"}
                  onClick={() => onShellPreferenceChange("wsl")}
                >
                  WSL (Ubuntu)
                </button>
              </div>
              <p className="settings-pane__field-hint">
                {shellPreference === "auto"
                  ? "Sinew picks WSL when the workspace lives on the WSL filesystem (\\\\wsl$\\…) and PowerShell otherwise. Recommended."
                  : shellPreference === "wsl"
                    ? "Always run the bash tool and the integrated terminal inside your default WSL distribution. Even on Windows-native paths (mounted as /mnt/c) — be aware of the performance hit."
                    : "Always use PowerShell 7+, even on workspaces that live under \\\\wsl$\\."}
              </p>
            </section>
          )}
          {groups.map((group) => (
            <section className="settings-pane__tool-group" key={group.id}>
              <div className="settings-pane__tool-group-head">
                <h2>{group.label}</h2>
                <span>
                  {group.enabled}/{group.tools.length}
                </span>
              </div>
              <div className="settings-pane__tool-group-list">
                {group.tools.map((tool) => (
                  <ToolSettingsItem
                    key={tool.name}
                    tool={tool}
                    onUpdate={(patch) => onUpdate(tool.name, patch)}
                  />
                ))}
              </div>
            </section>
          ))}
          {!loading && tools.length === 0 && (
            <div className="settings-pane__empty settings-pane__empty--main">
              <WrenchIcon size={22} />
              <span className="settings-pane__empty-title">No tools</span>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function toolGroupId(tool: ToolConfig): ToolGroupId {
  return SWARM_TOOL_NAMES.has(canonicalToolName(tool.name)) ? "swarm" : "main";
}

function PlanModePromptSettingsItem({
  value,
  defaultValue,
  onChange,
}: {
  value: string;
  defaultValue: string;
  onChange: (value: string) => void;
}) {
  const canReset = value !== defaultValue;
  const rows = Math.min(18, Math.max(10, value.split("\n").length + 1));

  return (
    <div className="settings-pane__tool-config" data-on="true">
      <div className="settings-pane__tool-config-head">
        <span className="settings-pane__tool-config-name">
          <span className="settings-pane__tool-config-glyph" aria-hidden>
            <Icon icon="solar:document-text-linear" width={15} height={15} />
          </span>
          <span className="settings-pane__tool-config-label">
            Prompt injected into Plan mode
          </span>
        </span>
        <div className="settings-pane__tool-config-actions">
          <button
            type="button"
            className="settings-pane__icon-btn"
            aria-label="Reset Plan mode prompt"
            title="Reset prompt"
            disabled={!canReset}
            onClick={() => onChange(defaultValue)}
          >
            <Icon icon="solar:refresh-linear" width={14} height={14} />
          </button>
        </div>
      </div>
      <p className="settings-pane__tool-config-help">
        This text is appended to the system prompt only when the conversation is in
        Plan mode.
      </p>
      <textarea
        className="settings-pane__tool-config-desc settings-pane__tool-config-desc--prompt"
        aria-label="Plan mode prompt"
        value={value}
        rows={rows}
        placeholder="Plan mode instructions…"
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function ToolSettingsItem({
  tool,
  onUpdate,
}: {
  tool: ToolConfig;
  onUpdate: (patch: Partial<ToolConfig>) => void;
}) {
  const canReset = tool.description !== tool.defaultDescription;
  const rows = Math.min(8, Math.max(3, tool.description.split("\n").length + 1));

  return (
    <div
      className="settings-pane__tool-config"
      data-on={tool.enabled ? "true" : "false"}
    >
      <div className="settings-pane__tool-config-head">
        <span className="settings-pane__tool-config-name">
          <span
            className="settings-pane__tool-config-glyph"
            aria-hidden
          >
            <ToolGlyph name={tool.name} />
          </span>
          <span className="settings-pane__tool-config-label">
            {labelForTool(tool)}
          </span>
        </span>
        <div className="settings-pane__tool-config-actions">
          <button
            type="button"
            className="settings-pane__icon-btn"
            aria-label={`Reset ${tool.name} description`}
            title="Reset description"
            disabled={!canReset}
            onClick={() => onUpdate({ description: tool.defaultDescription })}
          >
            <Icon icon="solar:refresh-linear" width={14} height={14} />
          </button>
          <button
            type="button"
            className="settings-pane__switch"
            role="switch"
            aria-checked={tool.enabled}
            aria-label={`${tool.enabled ? "Disable" : "Enable"} ${tool.name}`}
            data-on={tool.enabled ? "true" : "false"}
            onClick={() => onUpdate({ enabled: !tool.enabled })}
          >
            <span className="settings-pane__switch-thumb" />
          </button>
        </div>
      </div>
      <textarea
        className="settings-pane__tool-config-desc"
        aria-label={`${tool.name} description`}
        value={tool.description}
        rows={rows}
        onChange={(event) => onUpdate({ description: event.target.value })}
      />
    </div>
  );
}

// ---- MCP section component ---------------------------------------------

type McpSectionProps = {
  loading: boolean;
  saving: boolean;
  probing: boolean;
  dirty: boolean;
  status: string | null;
  parseError: string | null;
  jsonText: string;
  onJsonChange: (value: string) => void;
  onSave: () => void;
  servers: McpServerConfig[];
  probes: McpServerProbe[];
  onSelectServer: (id: string) => void;
  selectedServer: McpServerConfig | null;
  advancedOpen: boolean;
  onAdvancedOpenChange: (open: boolean) => void;
  selectedProbe: McpServerProbe | null;
  knownToolCounts: Record<string, number>;
  onToggleEnabled: (id: string) => void;
  onDeleteServer: (id: string) => void;
  onMount: OnMount;
  onImport: () => void;
  onAdd: () => void;
  onReprobe: () => void;
};

function McpSection({
  loading,
  saving,
  probing,
  dirty,
  status,
  parseError,
  jsonText,
  onJsonChange,
  onSave,
  servers,
  probes,
  onSelectServer,
  selectedServer,
  advancedOpen,
  onAdvancedOpenChange,
  selectedProbe,
  knownToolCounts,
  onToggleEnabled,
  onDeleteServer,
  onMount,
  onImport,
  onAdd,
  onReprobe,
}: McpSectionProps) {
  const enabledCount = servers.filter((server) => server.enabled).length;
  const failedCount = probes.filter((probe) => probe.enabled && !probe.ok).length;

  return (
    <>
      <header className="settings-pane__header">
        <div className="settings-pane__header-text">
          <h1 className="settings-pane__title">MCP servers</h1>
          <p className="settings-pane__subtitle">
            {loading
              ? "Loading servers…"
              : servers.length === 0
        ? "Add remote HTTP/SSE servers like Figma, or stdio servers in advanced config."
                : `${enabledCount}/${servers.length} enabled${failedCount ? ` · ${failedCount} need attention` : ""}`}
          </p>
        </div>
        <div className="settings-pane__actions">
          {status && (
            <span className="settings-pane__status" data-tone={parseError ? "error" : "ok"}>
              {status}
            </span>
          )}
          <button
            type="button"
            className="settings-pane__btn"
            onClick={onAdd}
            disabled={loading || saving}
            title="Add a single MCP server via a guided form or by pasting its config"
          >
            <Icon icon="solar:add-square-linear" width={13} height={13} />
            <span>Add server…</span>
          </button>
          <button
            type="button"
            className="settings-pane__btn"
            onClick={onImport}
            disabled={loading || saving}
            title="Import MCP servers from a Claude Code or Codex config file"
          >
            <Icon icon="solar:download-linear" width={13} height={13} />
            <span>Import…</span>
          </button>
          <button
            type="button"
            className="settings-pane__btn"
            onClick={() => onAdvancedOpenChange(!advancedOpen)}
            disabled={loading}
          >
            <Icon icon="solar:code-square-linear" width={13} height={13} />
            <span>{advancedOpen ? "Hide config" : "Advanced config"}</span>
          </button>
          <button
            type="button"
            className="settings-pane__btn"
            data-primary="true"
            onClick={onSave}
            disabled={loading || saving || !dirty}
          >
            <Icon
              icon={saving ? "solar:refresh-linear" : "solar:diskette-linear"}
              width={13}
              height={13}
            />
            <span>{saving ? "Checking…" : dirty ? "Save changes" : "Saved"}</span>
          </button>
        </div>
      </header>

      <div className="settings-pane__body settings-pane__body--mcp">
        <aside className="settings-pane__nav-list">
          <div className="settings-pane__nav-list-head">
            <span>Servers</span>
            {probing && (
              <span className="settings-pane__servers-meta">probing…</span>
            )}
          </div>
          <div className="settings-pane__nav-list-items">
            {servers.map((server) => {
              const probe = probes.find((item) => item.serverId === server.id);
              const tone = !server.enabled
                ? "off"
                : !probe
                  ? "pending"
                  : probe.ok
                    ? "ok"
                    : "error";
              const isActive = selectedServer?.id === server.id;
              const knownCount = knownToolCounts[server.id];
              const toolCount = probe?.ok
                ? probe.tools.length
                : knownCount ?? null;
              const toggleDisabled =
                loading || saving || Boolean(parseError);
              const displayName = server.name || "Untitled";
              return (
                <div
                  key={server.id}
                  className="settings-pane__nav-list-item"
                  data-active={isActive ? "true" : "false"}
                  data-on={server.enabled ? "true" : "false"}
                >
                  <button
                    type="button"
                    className="settings-pane__nav-list-item-main"
                    onClick={() => onSelectServer(server.id)}
                  >
                    <span
                      className="settings-pane__nav-list-item-dot"
                      data-tone={tone}
                      aria-hidden
                    />
                    <span className="settings-pane__nav-list-item-name">
                      {displayName}
                    </span>
                    {toolCount !== null && (
                      <span
                        className="settings-pane__nav-list-item-count"
                        data-on={server.enabled ? "true" : "false"}
                        title={`${toolCount} tool${toolCount === 1 ? "" : "s"}`}
                        aria-label={`${toolCount} tool${toolCount === 1 ? "" : "s"}`}
                      >
                        {toolCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="settings-pane__switch"
                    role="switch"
                    aria-checked={server.enabled}
                    aria-label={`${server.enabled ? "Disable" : "Enable"} ${displayName}`}
                    data-on={server.enabled ? "true" : "false"}
                    disabled={toggleDisabled}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleEnabled(server.id);
                    }}
                  >
                    <span className="settings-pane__switch-thumb" />
                  </button>
                </div>
              );
            })}
            {servers.length === 0 && (
              <div className="settings-pane__nav-list-empty">
                No servers yet — import from Claude/Codex or add one in the raw config.
              </div>
            )}
          </div>
        </aside>

        <main className="settings-pane__detail-pane">
          {advancedOpen ? (
            <div className="settings-pane__editor-card">
              <div className="settings-pane__editor-bar">
                <div className="settings-pane__editor-bar-left">
                  <Icon icon="solar:code-square-linear" width={13} height={13} />
                  <span>mcp.json</span>
                </div>
                <div className="settings-pane__editor-bar-right">
                  {dirty ? (
                    <span className="settings-pane__pill" data-tone="dirty">
                      <span className="settings-pane__pill-dot" />
                      Unsaved
                    </span>
                  ) : (
                    <span className="settings-pane__pill" data-tone="ok">
                      Synced
                    </span>
                  )}
                </div>
              </div>
              <div className="settings-pane__editor-host">
                <Editor
                  value={jsonText}
                  language="json"
                  theme="sinew-cool"
                  onChange={(value) => onJsonChange(value ?? "")}
                  onMount={onMount}
                  options={{
                    fontFamily:
                      '"Geist Mono", ui-monospace, "SF Mono", Menlo, monospace',
                    fontSize: 12,
                    lineHeight: 18,
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    smoothScrolling: true,
                    renderLineHighlight: "line",
                    padding: { top: 12, bottom: 12 },
                    tabSize: 2,
                    wordWrap: "off",
                    automaticLayout: true,
                    lineNumbers: "on",
                    lineNumbersMinChars: 3,
                    folding: true,
                    bracketPairColorization: { enabled: true },
                    scrollbar: {
                      verticalScrollbarSize: 9,
                      horizontalScrollbarSize: 9,
                    },
                  }}
                />
              </div>
              {parseError && (
                <div className="settings-pane__editor-error">
                  <Icon icon="solar:danger-triangle-linear" width={13} height={13} />
                  <span>{parseError}</span>
                </div>
              )}
            </div>
          ) : selectedServer ? (
            <ServerDetail
              server={selectedServer}
              probe={selectedProbe}
              probing={probing}
              knownToolCount={knownToolCounts[selectedServer.id]}
              onReprobe={onReprobe}
              deleteBlocked={dirty ? "Save or discard your raw config changes first" : saving ? "Saving…" : null}
              onDelete={() => onDeleteServer(selectedServer.id)}
            />
          ) : (
            <div className="settings-pane__empty-state">
              <Icon icon="solar:server-square-cloud-linear" width={18} height={18} />
              <div>
                <strong>No MCP servers configured yet.</strong>
                <span>
                  Use Advanced config to paste <code>stdio</code>, <code>http</code>, or <code>sse</code> MCP server blocks.
                </span>
              </div>
            </div>
          )}
        </main>
      </div>
    </>
  );
}

type ServerDetailProps = {
  server: McpServerConfig;
  probe: McpServerProbe | null;
  probing: boolean;
  knownToolCount: number | undefined;
  onReprobe: () => void;
  /// Why the server cannot be deleted right now.
  deleteBlocked: string | null;
  onDelete: () => void;
};

function ServerDetail({
  server,
  probe,
  probing,
  knownToolCount,
  onReprobe,
  deleteBlocked,
  onDelete,
}: ServerDetailProps) {
  // Two clicks: the first arms the button for a few seconds.
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    setConfirmDelete(false);
  }, [server.id]);
  useEffect(() => {
    if (!confirmDelete) return;
    const id = window.setTimeout(() => setConfirmDelete(false), 3000);
    return () => window.clearTimeout(id);
  }, [confirmDelete]);
  const [expandedTools, setExpandedTools] = useState<Set<string>>(
    () => new Set<string>(),
  );
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthMessage, setOauthMessage] = useState<string | null>(null);

  const signIn = useCallback(async () => {
    setOauthBusy(true);
    setOauthMessage("Opening browser…");
    try {
      const login = await api.startMcpOAuthLogin(server.id);
      await api.openExternalUrl(login.authUrl);
      setOauthMessage("Waiting for browser confirmation…");
      // Poll until the loopback callback resolves the attempt.
      for (let i = 0; i < 300; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const status = await api.pollMcpOAuthLogin();
        if (!status.pending) {
          if (status.success) {
            setOauthMessage("Connected");
            onReprobe();
          } else {
            setOauthMessage(status.error ?? "Sign-in failed");
          }
          return;
        }
      }
      setOauthMessage("Sign-in timed out");
    } catch (err) {
      setOauthMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setOauthBusy(false);
    }
  }, [server.id, onReprobe]);

  const signOut = useCallback(async () => {
    setOauthBusy(true);
    setOauthMessage(null);
    try {
      await api.disconnectMcpOAuth(server.id);
      setOauthMessage("Disconnected");
      onReprobe();
    } catch (err) {
      setOauthMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setOauthBusy(false);
    }
  }, [server.id, onReprobe]);
  const toggleTool = useCallback((toolName: string) => {
    setExpandedTools((prev) => {
      const next = new Set(prev);
      if (next.has(toolName)) {
        next.delete(toolName);
      } else {
        next.add(toolName);
      }
      return next;
    });
  }, []);
  const tone = !server.enabled
    ? "off"
    : !probe
      ? "pending"
      : probe.ok
        ? "ok"
        : "error";
  const statusLabel = !server.enabled
    ? knownToolCount != null
      ? `${knownToolCount} tool${knownToolCount === 1 ? "" : "s"}`
      : "disabled"
    : !probe
      ? probing
        ? "probing…"
        : "pending"
      : !probe.ok
        ? "failed"
        : `${probe.tools.length} tool${probe.tools.length === 1 ? "" : "s"}`;
  const transport = server.transport ?? (server.url?.trim() ? "http" : "stdio");
  const isRemote = transport === "http" || transport === "sse" || !!server.url?.trim();
  const command = isRemote ? server.url! : [server.command, ...server.args].join(" ").trim();

  return (
    <div className="settings-pane__detail">
      <div className="settings-pane__detail-head">
        <span className="settings-pane__detail-title">{server.name}</span>
        <div className="settings-pane__detail-head-actions">
          <span className="settings-pane__chip" data-tone={tone}>
            <span className="settings-pane__chip-dot" />
            {statusLabel}
          </span>
          <button
            type="button"
            className="settings-pane__server-delete"
            data-armed={confirmDelete ? "true" : "false"}
            disabled={deleteBlocked !== null}
            title={deleteBlocked ?? `Delete ${server.name}`}
            aria-label={confirmDelete ? `Confirm deleting ${server.name}` : `Delete ${server.name}`}
            onClick={() => {
              if (confirmDelete) onDelete();
              else setConfirmDelete(true);
            }}
          >
            <Icon icon="solar:trash-bin-minimalistic-linear" width={14} height={14} />
            {confirmDelete && <span>Confirm</span>}
          </button>
        </div>
      </div>

      <div className="settings-pane__detail-body">
        {command && (
          <code className="settings-pane__detail-cmd" title={command}>
            {command}
          </code>
        )}
        {!isRemote && server.cwd && (
          <div className="settings-pane__detail-meta">
            <span className="settings-pane__detail-key">cwd</span>
            <code>{server.cwd}</code>
          </div>
        )}
        {!isRemote && server.env.length > 0 && (
          <div className="settings-pane__detail-meta">
            <span className="settings-pane__detail-key">env</span>
            <code>{server.env.map((item) => item.key).join(", ")}</code>
          </div>
        )}
        {isRemote && (server.headers ?? []).length > 0 && (
          <div className="settings-pane__detail-meta">
            <span className="settings-pane__detail-key">headers</span>
            <code>{(server.headers ?? []).map((h) => h.key).join(", ")}</code>
          </div>
        )}

        {isRemote && (
          <div className="settings-pane__detail-meta">
            <span className="settings-pane__detail-key">transport</span>
            <code>{transport === "sse" ? "SSE (legacy)" : "HTTP (streamable)"}</code>
          </div>
        )}

        {probe?.error && (
          <div className="settings-pane__tools-error">{probe.error}</div>
        )}

        {isRemote && (() => {
          const hasAuth = (server.headers ?? []).some(
            (h) =>
              h.key.trim().toLowerCase() === "authorization" &&
              h.value.trim().length > "Bearer ".length,
          );
          return (
            <div className="settings-pane__oauth-row">
              <button
                type="button"
                className="settings-pane__btn"
                onClick={() => void signIn()}
                disabled={oauthBusy}
              >
                <Icon icon="solar:key-minimalistic-square-2-linear" width={14} height={14} />
                {oauthBusy
                  ? "Signing in…"
                  : hasAuth
                    ? "Re-authenticate (OAuth)"
                    : "Sign in with OAuth"}
              </button>
              {hasAuth && !oauthBusy && (
                <button
                  type="button"
                  className="settings-pane__btn"
                  onClick={() => void signOut()}
                  disabled={oauthBusy}
                >
                  Sign out
                </button>
              )}
              {oauthMessage && (
                <span className="settings-pane__status" data-tone="ok">
                  {oauthMessage}
                </span>
              )}
            </div>
          );
        })()}

        <div className="settings-pane__detail-section">Tools</div>
        <div className="settings-pane__tool-list">
          {probe?.tools.map((tool) => {
            const isOpen = expandedTools.has(tool.toolName);
            const hasDescription = Boolean(tool.description?.trim());
            return (
              <div className="settings-pane__tool" key={tool.toolName}>
                <button
                  type="button"
                  className="settings-pane__tool-head"
                  onClick={() => toggleTool(tool.toolName)}
                  aria-expanded={isOpen}
                  data-open={isOpen ? "true" : "false"}
                >
                  <span className="settings-pane__tool-head-text">
                    <span className="settings-pane__tool-name">
                      {tool.title || tool.name}
                    </span>
                    <code className="settings-pane__tool-id">
                      {tool.toolName}
                    </code>
                  </span>
                  <Icon
                    icon="solar:alt-arrow-down-linear"
                    width={12}
                    height={12}
                    className="settings-pane__tool-caret"
                  />
                </button>
                {isOpen && (
                  <div className="settings-pane__tool-body">
                    {hasDescription ? (
                      <Markdown
                        text={tool.description ?? ""}
                        onOpenFile={noop}
                      />
                    ) : (
                      <div className="settings-pane__muted">
                        No description provided.
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {probe?.ok && probe.tools.length === 0 && (
            <div className="settings-pane__muted">Server returned no tools.</div>
          )}
          {!probe && (
            <div className="settings-pane__muted">
              {probing ? "Probing server…" : "No probe data yet."}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---- Sub-agent section -------------------------------------------------

const SUB_AGENT_IMPORT_SOURCES = [
  {
    id: "claude" as const,
    label: "Claude Code",
    hint: "~/.claude/agents · .claude/agents",
    icon: PROVIDERS.find((p) => p.value === "anthropic")?.icon ?? "simple-icons:anthropic",
  },
];

function SubAgentImportPicker({
  disabled,
  onImport,
}: {
  disabled: boolean;
  onImport: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (
        ref.current &&
        event.target instanceof Node &&
        !ref.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div className="composer__picker settings-pane__skill-import" ref={ref}>
      <button
        type="button"
        className="composer__picker-btn"
        data-open={open ? "true" : "false"}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setOpen((value) => !value);
        }}
        title="Import sub-agents from Claude Code"
      >
        <span className="composer__picker-label">Import from</span>
        <Icon icon="solar:alt-arrow-down-linear" width={11} height={11} />
      </button>
      {open && !disabled && (
        <div
          className="composer__popover settings-pane__skill-import-pop"
          role="menu"
          aria-label="Import sub-agents from"
        >
          {SUB_AGENT_IMPORT_SOURCES.map((source) => (
            <button
              key={source.id}
              type="button"
              className="composer__popover-row composer__popover-row--stacked"
              onClick={() => {
                setOpen(false);
                onImport();
              }}
            >
              <span className="composer__popover-label">
                <Icon icon={source.icon} width={14} height={14} />
                <span className="composer__popover-label-text">
                  <span>{source.label}</span>
                  <span className="composer__popover-hint">{source.hint}</span>
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

type SubAgentsSectionProps = {
  agents: SubAgentConfig[];
  allAgents: SubAgentConfig[];
  selectedAgent: SubAgentConfig | null;
  loading: boolean;
  saving: boolean;
  dirty: boolean;
  error: string | null;
  status: string | null;
  filter: string;
  onFilterChange: (value: string) => void;
  availableModels: readonly ModelEntry[];
  onSelect: (id: string) => void;
  onAdd: () => void;
  onDelete: (id: string) => void;
  onSave: () => void;
  onUpdate: (id: string, patch: Partial<SubAgentConfig>) => void;
  onImport: () => void;
  onRescan: () => void;
  onReveal: (agent: SubAgentConfig) => void;
};

function SubAgentsSection({
  agents,
  allAgents,
  selectedAgent,
  loading,
  saving,
  dirty,
  error,
  status,
  filter,
  onFilterChange,
  availableModels,
  onSelect,
  onAdd,
  onDelete,
  onSave,
  onUpdate,
  onImport,
  onRescan,
  onReveal,
}: SubAgentsSectionProps) {
  const total = allAgents.length;
  const visible = agents.length;
  const enabled = allAgents.filter((agent) => agent.enabled).length;

  return (
    <>
      <header className="settings-pane__header">
        <div className="settings-pane__header-text">
          <h1 className="settings-pane__title">Sub-agents</h1>
          <p className="settings-pane__subtitle">
            {loading
              ? "Loading…"
              : total === 0
                ? "Add agents or import from .claude/agents."
                : `${enabled}/${total} available to the main agent`}
          </p>
        </div>
        <div className="settings-pane__actions">
          {status && (
            <span
              className="settings-pane__status"
              data-tone={settingsStatusTone(status)}
            >
              {status}
            </span>
          )}
          <SubAgentImportPicker disabled={loading || saving} onImport={onImport} />
          <button
            type="button"
            className="settings-pane__btn"
            onClick={onAdd}
            disabled={loading || saving}
          >
            <Icon icon="solar:add-circle-linear" width={13} height={13} />
            <span>Add</span>
          </button>
          <button
            type="button"
            className="settings-pane__btn"
            onClick={onRescan}
            disabled={loading || saving}
            title="Import new definitions from Claude Code paths"
          >
            <Icon icon="solar:refresh-linear" width={13} height={13} />
            <span>Rescan</span>
          </button>
          <button
            type="button"
            className="settings-pane__btn"
            data-primary="true"
            onClick={onSave}
            disabled={loading || saving || !dirty}
          >
            <Icon
              icon={saving ? "solar:refresh-linear" : "solar:diskette-linear"}
              width={13}
              height={13}
            />
            <span>{saving ? "Saving…" : "Save"}</span>
          </button>
        </div>
      </header>

      <div className="settings-pane__body settings-pane__body--subagents">
        <aside className="settings-pane__skill-list">
          <div className="settings-pane__search">
            <Icon icon="solar:magnifer-linear" width={13} height={13} />
            <input
              type="search"
              value={filter}
              onChange={(event) => onFilterChange(event.target.value)}
              placeholder={total ? `Search ${total} agents` : "Search agents"}
            />
          </div>

          {error && (
            <div className="settings-pane__editor-error">
              <Icon icon="solar:danger-triangle-linear" width={13} height={13} />
              <span>{error}</span>
            </div>
          )}

          <div className="settings-pane__skill-scroll">
            {agents.map((agent) => (
              <div
                key={agent.id}
                className="settings-pane__skill-item"
                data-active={selectedAgent?.id === agent.id ? "true" : "false"}
                role="button"
                tabIndex={0}
                onClick={() => onSelect(agent.id)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  onSelect(agent.id);
                }}
              >
                <div className="settings-pane__skill-row">
                  <div className="settings-pane__subagent-list-head">
                    <span className="settings-pane__skill-name">
                      {agent.name || "Untitled"}
                    </span>
                    {agent.source && (
                      <span
                        className="settings-pane__skill-source"
                        data-source={agent.source}
                      >
                        {agent.source === "workspace" ? "workspace" : "global"}
                      </span>
                    )}
                    <span
                      className="settings-pane__skill-state"
                      data-enabled={agent.enabled ? "true" : "false"}
                    >
                      {agent.enabled ? "enabled" : "off"}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="settings-pane__switch"
                    role="switch"
                    aria-checked={agent.enabled}
                    aria-label={`${agent.enabled ? "Disable" : "Enable"} ${agent.name}`}
                    data-on={agent.enabled ? "true" : "false"}
                    onKeyDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      onUpdate(agent.id, { enabled: !agent.enabled });
                    }}
                  >
                    <span className="settings-pane__switch-thumb" />
                  </button>
                </div>
                {agent.description && (
                  <span className="settings-pane__skill-desc">{agent.description}</span>
                )}
              </div>
            ))}
            {!loading && visible === 0 && total > 0 && (
              <div className="settings-pane__muted settings-pane__muted--center">
                No agents match.
              </div>
            )}
            {!loading && total === 0 && (
              <div className="settings-pane__empty">
                <Icon icon="solar:branching-paths-down-linear" width={22} height={22} />
                <span className="settings-pane__empty-title">No sub-agents yet</span>
                <span className="settings-pane__empty-sub">
                  Add one here or import <code>.md</code> files from{" "}
                  <code>.claude/agents/</code>.
                </span>
              </div>
            )}
          </div>
        </aside>

        <div className="settings-pane__skill-preview">
          {selectedAgent ? (
            <SubAgentPreview
              agent={selectedAgent}
              saving={saving}
              availableModels={availableModels}
              onUpdate={(patch) => onUpdate(selectedAgent.id, patch)}
              onDelete={() => onDelete(selectedAgent.id)}
              onReveal={() => onReveal(selectedAgent)}
            />
          ) : (
            <div className="settings-pane__empty settings-pane__empty--main">
              <Icon icon="solar:branching-paths-down-linear" width={22} height={22} />
              <span className="settings-pane__empty-title">
                {total === 0 ? "Nothing to preview" : "Select an agent"}
              </span>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function SettingsPicker({
  value,
  options,
  onSelect,
}: {
  value: string;
  options: { value: string; label: string; icon?: string }[];
  onSelect: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (
        ref.current &&
        event.target instanceof Node &&
        !ref.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const selected = options.find((opt) => opt.value === value);

  return (
    <div className="settings-pane__picker" ref={ref}>
      <button
        type="button"
        className="settings-pane__picker-btn"
        data-open={open ? "true" : "false"}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="settings-pane__picker-label">
          {selected?.icon && (
            <Icon icon={selected.icon} width={12} height={12} />
          )}
          <span>{selected?.label ?? "—"}</span>
        </span>
        <Icon icon="solar:alt-arrow-down-linear" width={11} height={11} />
      </button>
      {open && (
        <div className="settings-pane__picker-pop" role="menu">
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <button
                type="button"
                key={opt.value}
                className="settings-pane__picker-row"
                data-selected={isSelected ? "true" : "false"}
                onClick={() => {
                  onSelect(opt.value);
                  setOpen(false);
                }}
              >
                <span className="settings-pane__picker-row-label">
                  {opt.icon && (
                    <Icon icon={opt.icon} width={12} height={12} />
                  )}
                  <span>{opt.label}</span>
                </span>
                {isSelected && (
                  <Icon
                    icon="solar:check-read-linear"
                    width={12}
                    height={12}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function settingsThinkingLabel(
  level: (typeof THINKING_LEVELS)[number],
  model: ModelEntry | null,
): string {
  if (model?.provider === "kimi" && level.value !== "off") return "Thinking";
  return level.label;
}

function SubAgentPreview({
  agent,
  saving,
  availableModels,
  onUpdate,
  onDelete,
  onReveal,
}: {
  agent: SubAgentConfig;
  saving: boolean;
  availableModels: readonly ModelEntry[];
  onUpdate: (patch: Partial<SubAgentConfig>) => void;
  onDelete: () => void;
  onReveal: () => void;
}) {
  const enabledEarlierModels = useEnabledEarlierModels();
  const rawModelId = modelIdFromRef(agent.model);
  const thinking = thinkingFromRef(agent.model);
  const modelEntry =
    availableModels.find((model) => model.value === rawModelId) ??
    availableModels[0] ??
    null;
  const modelId = modelEntry?.value ?? rawModelId;
  const thinkingOptions = modelEntry
    ? THINKING_LEVELS.filter((level) => modelEntry.thinking.includes(level.value))
    : [];

  const updateModel = (nextModelId: ModelId) => {
    const nextEntry =
      availableModels.find((model) => model.value === nextModelId) ??
      availableModels[0];
    if (!nextEntry) return;
    const nextThinking = nextEntry.thinking.includes(thinking)
      ? thinking
      : nextEntry.defaultThinking;
    onUpdate({
      model: modelRefWithThinking(modelRefFromId(nextModelId), nextThinking),
    });
  };

  const updateThinking = (nextThinking: ThinkingLevel) => {
    if (!modelEntry) return;
    onUpdate({
      model: modelRefWithThinking(modelRefFromId(modelId), nextThinking),
    });
  };

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingPrompt, setEditingPrompt] = useState(false);
  useEffect(() => {
    if (!confirmDelete) return;
    const id = window.setTimeout(() => setConfirmDelete(false), 3000);
    return () => window.clearTimeout(id);
  }, [confirmDelete]);
  useEffect(() => {
    setConfirmDelete(false);
    setEditingPrompt(false);
  }, [agent.id]);

  return (
    <article className="settings-pane__skill-doc">
      <header className="settings-pane__skill-doc-head">
        <div className="settings-pane__skill-doc-top">
          <div className="settings-pane__skill-doc-title">
            <input
              className="settings-pane__skill-doc-title-input"
              value={agent.name}
              onChange={(event) => onUpdate({ name: event.target.value })}
              placeholder="agent-name"
              spellCheck={false}
            />
            {agent.source && (
              <span
                className="settings-pane__skill-source"
                data-source={agent.source}
              >
                {agent.source === "workspace" ? "workspace" : "global"}
              </span>
            )}
          </div>
          <div className="settings-pane__skill-doc-actions">
            <button
              type="button"
              className="settings-pane__skill-doc-action"
              onClick={() => setEditingPrompt((value) => !value)}
              disabled={saving}
              title={editingPrompt ? "Show preview" : "Edit prompt"}
            >
              <Icon icon="solar:code-square-linear" width={13} height={13} />
              <span>{editingPrompt ? "Preview" : "Edit"}</span>
            </button>
            {agent.sourcePath && (
              <button
                type="button"
                className="settings-pane__skill-doc-action"
                onClick={onReveal}
                disabled={saving}
                title={revealInFileManagerLabel()}
              >
                <Icon icon="solar:folder-open-linear" width={13} height={13} />
                <span>{revealInFileManagerLabel()}</span>
              </button>
            )}
            <button
              type="button"
              className="settings-pane__skill-doc-action"
              data-danger="true"
              data-confirm={confirmDelete ? "true" : "false"}
              disabled={saving}
              title={confirmDelete ? "Click again to confirm" : "Delete agent"}
              onClick={() => {
                if (confirmDelete) onDelete();
                else setConfirmDelete(true);
              }}
            >
              <Icon icon="solar:trash-bin-trash-linear" width={13} height={13} />
              <span>{confirmDelete ? "Confirm delete" : "Delete"}</span>
            </button>
          </div>
        </div>
        <code
          className="settings-pane__skill-path"
          title={agent.sourcePath ?? undefined}
        >
          {formatSubAgentDisplayPath(agent)}
        </code>
        <input
          className="settings-pane__skill-doc-desc-input"
          value={agent.description}
          onChange={(event) => onUpdate({ description: event.target.value })}
          placeholder="When should the main agent delegate to this sub-agent?"
          spellCheck={false}
        />
        <div className="settings-pane__subagent-row settings-pane__subagent-row--inline">
          <label className="settings-pane__field">
            <span>Model</span>
            <SettingsPicker
              value={modelId}
              options={modelsForPicker(availableModels, enabledEarlierModels, rawModelId).map((model) => ({
                value: model.value,
                label: model.label,
                icon: PROVIDERS.find((p) => p.value === model.provider)?.icon,
              }))}
              onSelect={(value) => updateModel(value as ModelId)}
            />
          </label>
          <label className="settings-pane__field">
            <span>Thinking</span>
            <SettingsPicker
              value={thinking}
              options={thinkingOptions.map((level) => ({
                value: level.value,
                label: settingsThinkingLabel(level, modelEntry),
              }))}
              onSelect={(value) => updateThinking(value as ThinkingLevel)}
            />
          </label>
          <div className="settings-pane__field settings-pane__field--toggle">
            <span>Visibility</span>
            <button
              type="button"
              className="settings-pane__inline-toggle"
              role="switch"
              aria-checked={agent.hideForSameModel}
              aria-label="Hide this sub-agent from the main agent when it uses the same model"
              title="Hide this sub-agent from the main agent when it uses the same model"
              data-on={agent.hideForSameModel ? "true" : "false"}
              onClick={() => onUpdate({ hideForSameModel: !agent.hideForSameModel })}
            >
              <span className="settings-pane__inline-toggle-text">
                Hide for same model
              </span>
              <span className="settings-pane__inline-toggle-track" aria-hidden="true">
                <span className="settings-pane__inline-toggle-thumb" />
              </span>
            </button>
          </div>
        </div>
      </header>
      {editingPrompt ? (
        <div className="settings-pane__skill-doc-editor">
          <div className="settings-pane__skill-doc-editor-host">
            <textarea
              className="settings-pane__subagent-prompt-input"
              value={agent.prompt}
              onChange={(event) => onUpdate({ prompt: event.target.value })}
              placeholder="System prompt for this sub-agent…"
              spellCheck={false}
            />
          </div>
        </div>
      ) : (
        <div className="settings-pane__skill-doc-body">
          {agent.prompt.trim() ? (
            <Markdown text={agent.prompt} onOpenFile={() => {}} />
          ) : (
            <p className="settings-pane__muted">No internal prompt yet.</p>
          )}
        </div>
      )}
    </article>
  );
}

// ---- Skills section ----------------------------------------------------

const SKILL_IMPORT_SOURCES = [
  {
    id: "claude" as const,
    label: "Claude / Claude Code",
    hint: "~/.claude/skills · .claude/skills",
    icon: PROVIDERS.find((p) => p.value === "anthropic")?.icon ?? "simple-icons:anthropic",
  },
  {
    id: "codex" as const,
    label: "ChatGPT / Codex",
    hint: "~/.agents/skills · ~/.codex/skills (same layout as Sinew)",
    icon: PROVIDERS.find((p) => p.value === "openai")?.icon ?? "simple-icons:openai",
  },
];

function SkillImportPicker({
  disabled,
  onImport,
}: {
  disabled: boolean;
  onImport: (provider: "claude" | "codex") => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (
        ref.current &&
        event.target instanceof Node &&
        !ref.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div className="composer__picker settings-pane__skill-import" ref={ref}>
      <button
        type="button"
        className="composer__picker-btn"
        data-open={open ? "true" : "false"}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setOpen((value) => !value);
        }}
        title="Import skills from another agent"
      >
        <span className="composer__picker-label">Import from</span>
        <Icon icon="solar:alt-arrow-down-linear" width={11} height={11} />
      </button>
      {open && !disabled && (
        <div
          className="composer__popover settings-pane__skill-import-pop"
          role="menu"
          aria-label="Import skills from"
        >
          {SKILL_IMPORT_SOURCES.map((source) => (
            <button
              key={source.id}
              type="button"
              className="composer__popover-row composer__popover-row--stacked"
              onClick={() => {
                setOpen(false);
                onImport(source.id);
              }}
            >
              <span className="composer__popover-label">
                <Icon icon={source.icon} width={14} height={14} />
                <span className="composer__popover-label-text">
                  <span>{source.label}</span>
                  <span className="composer__popover-hint">{source.hint}</span>
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

type SkillsSectionProps = {
  skills: InstalledSkill[];
  allSkills: InstalledSkill[] | null;
  loading: boolean;
  saving: boolean;
  dirty: boolean;
  error: string | null;
  status: string | null;
  filter: string;
  onFilterChange: (value: string) => void;
  selectedSkill: InstalledSkill | null;
  deleting: boolean;
  onSelectSkill: (name: string) => void;
  onRefresh: () => void;
  onSave: () => void;
  onCreate: () => void;
  onImport: (provider: "claude" | "codex") => void;
  onToggleSkill: (name: string) => void;
  onToggleSkillsBulk: (names: ReadonlySet<string> | null) => void;
  onRevealSkill: (skill: InstalledSkill) => void;
  onDeleteSkill: (skill: InstalledSkill) => void;
  onSaveSkillContent: (skill: InstalledSkill, content: string) => Promise<boolean>;
};

function SkillsSection({
  skills,
  allSkills,
  loading,
  saving,
  dirty,
  error,
  status,
  filter,
  onFilterChange,
  selectedSkill,
  deleting,
  onSelectSkill,
  onRefresh,
  onSave,
  onCreate,
  onImport,
  onToggleSkill,
  onToggleSkillsBulk,
  onRevealSkill,
  onDeleteSkill,
  onSaveSkillContent,
}: SkillsSectionProps) {
  const total = allSkills?.length ?? 0;
  const visible = skills.length;
  const enabled = allSkills?.filter((skill) => skill.enabled).length ?? 0;
  const allEnabled = total > 0 && enabled === total;
  const groupedSkills = useMemo(() => groupSkillsByCategory(skills), [skills]);

  // Accordion state: a category is collapsed by default; clicking the
  // header toggles it. While the user is filtering, every group is
  // force-expanded so search results are never hidden behind a closed
  // accordion. The state is per-section-render lifetime; persisting it
  // across reloads isn't worth the complexity here.
  const [expandedCategories, setExpandedCategories] = useState<Set<SkillCategory>>(
    () => new Set(),
  );
  const filterActive = filter.trim().length > 0;
  const isCategoryOpen = (cat: SkillCategory) =>
    filterActive || expandedCategories.has(cat);
  const toggleCategoryOpen = (cat: SkillCategory) =>
    setExpandedCategories((current) => {
      const next = new Set(current);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });

  return (
    <>
      <header className="settings-pane__header">
        <div className="settings-pane__header-text">
          <h1 className="settings-pane__title">Skills</h1>
          <p className="settings-pane__subtitle">
            {loading
              ? "Scanning…"
              : total === 0
                ? "Drop SKILL.md files in .agents/skills or ~/.agents/skills."
                : `${enabled}/${total} available to the agent`}
          </p>
        </div>
        <div className="settings-pane__actions">
          {status && (
            <span
              className="settings-pane__status"
              data-tone={settingsStatusTone(status)}
            >
              {status}
            </span>
          )}
          <SkillImportPicker
            disabled={loading || saving || deleting}
            onImport={onImport}
          />
          <button
            type="button"
            className="settings-pane__btn"
            onClick={onCreate}
            disabled={loading || saving || deleting}
          >
            <Icon icon="solar:add-circle-linear" width={13} height={13} />
            <span>Add</span>
          </button>
          <button
            type="button"
            className="settings-pane__btn"
            onClick={onRefresh}
            disabled={loading || deleting}
          >
            <Icon icon="solar:refresh-linear" width={13} height={13} />
            <span>Rescan</span>
          </button>
          <button
            type="button"
            className="settings-pane__btn"
            onClick={() => onToggleSkillsBulk(null)}
            disabled={loading || saving || deleting || total === 0}
            title={
              allEnabled
                ? "Disable every skill"
                : "Enable every skill"
            }
          >
            <Icon
              icon={
                allEnabled
                  ? "solar:eye-closed-linear"
                  : "solar:check-square-linear"
              }
              width={13}
              height={13}
            />
            <span>{allEnabled ? "Disable all" : "Enable all"}</span>
          </button>
          <button
            type="button"
            className="settings-pane__btn"
            data-primary="true"
            onClick={onSave}
            disabled={loading || saving || deleting || !dirty}
          >
            <Icon
              icon={saving ? "solar:refresh-linear" : "solar:diskette-linear"}
              width={13}
              height={13}
            />
            <span>{saving ? "Saving…" : "Save"}</span>
          </button>
        </div>
      </header>

      <div className="settings-pane__body settings-pane__body--skills">
        <aside className="settings-pane__skill-list">
          <div className="settings-pane__search">
            <Icon icon="solar:magnifer-linear" width={13} height={13} />
            <input
              type="search"
              value={filter}
              onChange={(event) => onFilterChange(event.target.value)}
              placeholder={total ? `Search ${total} skills` : "Search skills"}
            />
          </div>

          {error && (
            <div className="settings-pane__editor-error">
              <Icon icon="solar:danger-triangle-linear" width={13} height={13} />
              <span>{error}</span>
            </div>
          )}

          <div className="settings-pane__skill-scroll">
            {groupedSkills.map((group) => {
              const groupEnabled = group.skills.filter((s) => s.enabled).length;
              const groupTotal = group.skills.length;
              const groupAllOn = groupTotal > 0 && groupEnabled === groupTotal;
              const open = isCategoryOpen(group.category);
              return (
                <section
                  key={group.category}
                  className="settings-pane__skill-group"
                  data-open={open ? "true" : "false"}
                >
                  <button
                    type="button"
                    className="settings-pane__skill-group-head"
                    aria-expanded={open}
                    onClick={() => toggleCategoryOpen(group.category)}
                  >
                    <Icon
                      icon={
                        open
                          ? "solar:alt-arrow-down-linear"
                          : "solar:alt-arrow-right-linear"
                      }
                      width={12}
                      height={12}
                    />
                    <span className="settings-pane__skill-group-title">
                      {group.category}
                    </span>
                    <span className="settings-pane__skill-group-count">
                      {groupEnabled}/{groupTotal}
                    </span>
                    <span
                      className="settings-pane__skill-group-toggle"
                      role="button"
                      tabIndex={0}
                      title={groupAllOn ? "Disable all in this category" : "Enable all in this category"}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggleSkillsBulk(new Set(group.skills.map((s) => s.name)));
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.stopPropagation();
                        event.preventDefault();
                        onToggleSkillsBulk(new Set(group.skills.map((s) => s.name)));
                      }}
                    >
                      {groupAllOn ? "Disable all" : "Enable all"}
                    </span>
                  </button>
                  {open && group.skills.map((skill) => (
                    <div
                      key={skill.name}
                      className="settings-pane__skill-item"
                      data-active={selectedSkill?.name === skill.name ? "true" : "false"}
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectSkill(skill.name)}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        onSelectSkill(skill.name);
                      }}
                    >
                      <div className="settings-pane__skill-row">
                        <div className="settings-pane__subagent-list-head">
                          <span className="settings-pane__skill-name">{skill.name}</span>
                          <span
                            className="settings-pane__skill-source"
                            data-source={skill.source}
                          >
                            {skill.source === "workspace" ? "workspace" : "global"}
                          </span>
                          <span
                            className="settings-pane__skill-state"
                            data-enabled={skill.enabled ? "true" : "false"}
                          >
                            {skill.enabled ? "enabled" : "off"}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="settings-pane__switch"
                          role="switch"
                          aria-checked={skill.enabled}
                          aria-label={`${skill.enabled ? "Disable" : "Enable"} ${skill.name}`}
                          data-on={skill.enabled ? "true" : "false"}
                          onKeyDown={(event) => {
                            event.stopPropagation();
                          }}
                          onClick={(event) => {
                            event.stopPropagation();
                            onToggleSkill(skill.name);
                          }}
                        >
                          <span className="settings-pane__switch-thumb" />
                        </button>
                      </div>
                      {skill.description && (
                        <span className="settings-pane__skill-desc">
                          {skill.description}
                        </span>
                      )}
                    </div>
                  ))}
                </section>
              );
            })}
            {!loading && visible === 0 && total > 0 && (
              <div className="settings-pane__muted settings-pane__muted--center">
                No skills match.
              </div>
            )}
            {!loading && total === 0 && (
              <div className="settings-pane__empty">
                <Icon icon="solar:magic-stick-3-linear" width={22} height={22} />
                <span className="settings-pane__empty-title">No skills yet</span>
                <span className="settings-pane__empty-sub">
                  Create a folder under <code>.agents/skills/&lt;name&gt;/</code>{" "}
                  with a <code>SKILL.md</code> file.
                </span>
              </div>
            )}
          </div>
        </aside>

        <div className="settings-pane__skill-preview">
          {selectedSkill ? (
            <SkillPreview
              skill={selectedSkill}
              saving={saving}
              deleting={deleting}
              onReveal={() => onRevealSkill(selectedSkill)}
              onDelete={() => onDeleteSkill(selectedSkill)}
              onSaveContent={(content) => onSaveSkillContent(selectedSkill, content)}
            />
          ) : (
            <div className="settings-pane__empty settings-pane__empty--main">
              <Icon icon="solar:document-text-linear" width={22} height={22} />
              <span className="settings-pane__empty-title">
                {total === 0 ? "Nothing to preview" : "Select a skill"}
              </span>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function SkillPreview({
  skill,
  saving,
  deleting,
  onReveal,
  onDelete,
  onSaveContent,
}: {
  skill: InstalledSkill;
  saving: boolean;
  deleting: boolean;
  onReveal: () => void;
  onDelete: () => void;
  onSaveContent: (content: string) => Promise<boolean>;
}) {
  const body = stripFrontmatter(skill.content);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(skill.name);
  const [draftDescription, setDraftDescription] = useState(skill.description ?? "");
  const [draftBody, setDraftBody] = useState(body);
  const nameValid = draftName.trim().length > 0;

  const resetDraft = useCallback(() => {
    setDraftName(skill.name);
    setDraftDescription(skill.description ?? "");
    setDraftBody(stripFrontmatter(skill.content));
  }, [skill.content, skill.description, skill.name]);

  useEffect(() => {
    if (!confirmDelete) return;
    const id = window.setTimeout(() => setConfirmDelete(false), 3000);
    return () => window.clearTimeout(id);
  }, [confirmDelete]);

  useEffect(() => {
    setConfirmDelete(false);
    setEditing(false);
    resetDraft();
  }, [resetDraft, skill.absolutePath]);

  const saveDraft = useCallback(async () => {
    if (!nameValid || saving || deleting) return;
    const ok = await onSaveContent(
      buildSkillContent(draftName, draftDescription, draftBody),
    );
    if (ok) setEditing(false);
  }, [deleting, draftBody, draftDescription, draftName, nameValid, onSaveContent, saving]);

  return (
    <article className="settings-pane__skill-doc">
      <header className="settings-pane__skill-doc-head">
        <div className="settings-pane__skill-doc-top">
          <div className="settings-pane__skill-doc-title">
            {editing ? (
              <input
                className="settings-pane__skill-doc-title-input"
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                placeholder="skill-name"
                aria-invalid={!nameValid}
                spellCheck={false}
                autoFocus
              />
            ) : (
              <h2>{skill.name}</h2>
            )}
            <span
              className="settings-pane__skill-source"
              data-source={skill.source}
            >
              {skill.source === "workspace" ? "workspace" : "global"}
            </span>
          </div>
          <div className="settings-pane__skill-doc-actions">
            {editing ? (
              <>
                <button
                  type="button"
                  className="settings-pane__skill-doc-action"
                  onClick={() => {
                    resetDraft();
                    setEditing(false);
                  }}
                  disabled={saving || deleting}
                >
                  <Icon icon="solar:close-circle-linear" width={13} height={13} />
                  <span>Cancel</span>
                </button>
                <button
                  type="button"
                  className="settings-pane__skill-doc-action"
                  data-primary="true"
                  onClick={() => void saveDraft()}
                  disabled={saving || deleting || !nameValid}
                >
                  <Icon
                    icon={saving ? "solar:refresh-linear" : "solar:diskette-linear"}
                    width={13}
                    height={13}
                  />
                  <span>{saving ? "Saving…" : "Save"}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="settings-pane__skill-doc-action"
                onClick={() => setEditing(true)}
                disabled={saving || deleting}
                title="Edit skill content"
              >
                <Icon icon="solar:code-square-linear" width={13} height={13} />
                <span>Raw</span>
              </button>
            )}
            {!editing && (
              <>
                <button
                  type="button"
                  className="settings-pane__skill-doc-action"
                  onClick={onReveal}
                  disabled={saving || deleting}
                  title={revealInFileManagerLabel()}
                  aria-label={`${revealInFileManagerLabel()} — ${skill.name}`}
                >
                  <Icon icon="solar:folder-open-linear" width={13} height={13} />
                  <span>{revealInFileManagerLabel()}</span>
                </button>
                <button
                  type="button"
                  className="settings-pane__skill-doc-action"
                  data-danger="true"
                  data-confirm={confirmDelete ? "true" : "false"}
                  disabled={saving || deleting}
                  title={confirmDelete ? "Click again to confirm" : "Delete skill"}
                  aria-label={confirmDelete ? "Confirm skill delete" : `Delete ${skill.name}`}
                  onClick={() => {
                    if (confirmDelete) {
                      onDelete();
                    } else {
                      setConfirmDelete(true);
                    }
                  }}
                >
                  <Icon
                    icon={
                      deleting
                        ? "solar:refresh-linear"
                        : "solar:trash-bin-trash-linear"
                    }
                    width={13}
                    height={13}
                  />
                  <span>
                    {deleting
                      ? "Deleting..."
                      : confirmDelete
                        ? "Confirm delete"
                        : "Delete"}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
        <code className="settings-pane__skill-path" title={skill.absolutePath}>
          {formatSkillDisplayPath(skill)}
        </code>
        {editing ? (
          <input
            className="settings-pane__skill-doc-desc-input"
            value={draftDescription}
            onChange={(event) => setDraftDescription(event.target.value)}
            placeholder="When should the agent reach for this skill?"
            spellCheck={false}
          />
        ) : (
          skill.description && (
            <p className="settings-pane__skill-doc-desc">{skill.description}</p>
          )
        )}
      </header>
      {editing ? (
        <div className="settings-pane__skill-doc-editor">
          {!nameValid && (
            <div className="settings-pane__editor-error">
              <Icon icon="solar:danger-triangle-linear" width={13} height={13} />
              <span>Name is required.</span>
            </div>
          )}
          <div className="settings-pane__skill-doc-editor-host">
            <Editor
              value={draftBody}
              language="markdown"
              theme="sinew-cool"
              onChange={(value) => setDraftBody(value ?? "")}
              onMount={(_editor, monaco) => defineSinewCoolTheme(monaco)}
              options={{
                fontFamily:
                  '"Geist Mono", ui-monospace, "SF Mono", Menlo, monospace',
                fontSize: 12,
                lineHeight: 18,
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                smoothScrolling: true,
                renderLineHighlight: "line",
                padding: { top: 12, bottom: 12 },
                tabSize: 2,
                wordWrap: "on",
                automaticLayout: true,
                lineNumbers: "on",
                lineNumbersMinChars: 3,
                folding: true,
                scrollbar: {
                  verticalScrollbarSize: 9,
                  horizontalScrollbarSize: 9,
                },
              }}
            />
          </div>
        </div>
      ) : (
        <div className="settings-pane__skill-doc-body">
          <Markdown text={body || "_(empty SKILL.md)_"} onOpenFile={noop} />
        </div>
      )}
    </article>
  );
}

function noop(): void {}

function WrenchIcon({
  size,
  className,
}: {
  size: number;
  className?: string;
}) {
  return (
    <Wrench
      size={size}
      strokeWidth={2}
      className={className}
      aria-hidden
    />
  );
}

function stripFrontmatter(content: string): string {
  if (!content.startsWith("---")) return content.trim();
  const end = content.indexOf("\n---", 3);
  if (end === -1) return content.trim();
  return content.slice(end + 4).trim();
}

type MonacoNs = Parameters<OnMount>[1];

function defineSinewCoolTheme(monaco: MonacoNs): void {
  monaco.editor.defineTheme("sinew-cool", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "52555c" },
      { token: "keyword", foreground: "c4b5fd" },
      { token: "string", foreground: "86efac" },
      { token: "number", foreground: "f5a683" },
      { token: "type", foreground: "e8bb6a" },
      { token: "function", foreground: "9fc2ff" },
      { token: "variable", foreground: "e8e9ec" },
      { token: "constant", foreground: "f5a683" },
      { token: "regexp", foreground: "86efac" },
      { token: "tag", foreground: "f5a1ab" },
      { token: "attribute.name", foreground: "c4b5fd" },
    ],
    colors: {
      "editor.background": "#0b0b0d",
      "editor.foreground": "#e8e9ec",
      "editor.lineHighlightBackground": "#0f1013",
      "editorLineNumber.foreground": "#3a3d44",
      "editorLineNumber.activeForeground": "#9aa0a8",
      "editorCursor.foreground": "#3b82f6",
      "editor.selectionBackground": "#1e2b4a",
      "editor.inactiveSelectionBackground": "#141518",
      "editorIndentGuide.background1": "#141518",
      "editorIndentGuide.activeBackground1": "#23252b",
      "editorGutter.background": "#0b0b0d",
      "editorWidget.background": "#0f1013",
      "editorWidget.border": "#23252b",
      "editorHoverWidget.background": "#0f1013",
      "editorHoverWidget.border": "#23252b",
      "editorSuggestWidget.background": "#0f1013",
      "editorSuggestWidget.border": "#23252b",
      "editorSuggestWidget.selectedBackground": "#1e2b4a",
      "editorBracketMatch.background": "#1e2b4a",
      "editorBracketMatch.border": "#3b82f6",
      "scrollbarSlider.background": "#23252bcc",
      "scrollbarSlider.hoverBackground": "#2b2e35cc",
      "scrollbarSlider.activeBackground": "#3a3d44cc",
    },
  });
  monaco.editor.setTheme("sinew-cool");
}

function buildSkillContent(name: string, description: string, body: string): string {
  const normalizedBody = body.replace(/\r\n/g, "\n").trimEnd();
  return [
    "---",
    `name: ${cleanFrontmatterValue(name)}`,
    `description: ${cleanFrontmatterValue(description)}`,
    "---",
    "",
    normalizedBody,
  ].join("\n");
}

function cleanFrontmatterValue(value: string): string {
  return value.replace(/\r?\n/g, " ").trim();
}

function createSubAgent(
  index: number,
  availableModels: readonly ModelEntry[] = MODELS,
): SubAgentConfig {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `agent-${Date.now()}-${index}`;
  const model = availableModels[0] ?? MODELS[0];
  return {
    id,
    name: `Sub-agent ${index}`,
    description: "Use this agent for focused research or implementation tasks.",
    prompt: "",
    model: modelRefWithThinking(modelRefFromId(model.value), model.defaultThinking),
    hideForSameModel: false,
    enabled: true,
  };
}

function normalizeSubAgentSettings(settings: SubAgentSettings): SubAgentSettings {
  return {
    agents: (settings.agents ?? []).map((agent, index) => ({
      id: agent.id || `agent-${index + 1}`,
      name: agent.name || `Sub-agent ${index + 1}`,
      description: agent.description ?? "",
      prompt: agent.prompt ?? "",
      model:
        agent.model ??
        modelRefWithThinking(modelRefFromId(MODELS[0].value), MODELS[0].defaultThinking),
      hideForSameModel: agent.hideForSameModel === true,
      enabled: agent.enabled !== false,
      source: agent.source ?? null,
      sourcePath: agent.sourcePath ?? null,
    })),
  };
}

function subAgentSettingsFingerprint(settings: SubAgentSettings): string {
  return JSON.stringify(normalizeSubAgentSettings(settings));
}

function settingsFromSkills(skills: InstalledSkill[]): SkillSettings {
  return {
    skills: skills.map((skill) => ({
      name: skill.name,
      enabled: skill.enabled,
    })),
  };
}

function skillsFingerprint(skills: InstalledSkill[]): string {
  return JSON.stringify(settingsFromSkills(skills));
}

function normalizeToolSettings(settings: ToolSettings): ToolSettings {
  const seen = new Set<string>();
  const imageProvider =
    settings.imageProvider === "nanoBanana2" ? "nanoBanana2" : "gptImage2";
  const defaultPlanModePrompt = settings.defaultPlanModePrompt ?? "";
  const planModePrompt = settings.planModePrompt ?? defaultPlanModePrompt;
  return {
    imageProvider,
    openaiImageUseSubscription: settings.openaiImageUseSubscription === true,
    planModePrompt,
    defaultPlanModePrompt,
    openaiImageApiKey: settings.openaiImageApiKey ?? "",
    nanoBananaApiKey: settings.nanoBananaApiKey ?? "",
    webSearchProvider:
      settings.webSearchProvider === "linkup" ? "linkup" : "classic",
    linkupApiKey: settings.linkupApiKey ?? "",
    shellPreference:
      settings.shellPreference === "wsl"
        ? "wsl"
        : settings.shellPreference === "powershell"
          ? "powershell"
          : "auto",
    notificationsEnabled: settings.notificationsEnabled !== false,
    ponytailEnabled: settings.ponytailEnabled === true,
    ponytailPrompt: settings.ponytailPrompt ?? "",
    defaultPonytailPrompt: settings.defaultPonytailPrompt ?? "",
    rtkEnabled: settings.rtkEnabled === true,
    permissionMode:
      settings.permissionMode === "ask_shell" || settings.permissionMode === "ask_all"
        ? settings.permissionMode
        : "auto",
    permissionRules: {
      allow: settings.permissionRules?.allow ?? [],
      ask: settings.permissionRules?.ask ?? [],
      deny: settings.permissionRules?.deny ?? [],
    },
    lspEnabled: settings.lspEnabled !== false,
    lspServerPaths: settings.lspServerPaths ?? {},
    memoryEnabled: settings.memoryEnabled !== false,
    memoryAutoSave: settings.memoryAutoSave !== false,
    browserEnabled: settings.browserEnabled !== false,
    browserScriptsEnabled: settings.browserScriptsEnabled === true,
    tools: (settings.tools ?? []).flatMap((tool) => {
      const name = canonicalToolName(tool.name?.trim() ?? "");
      if (!name || seen.has(name)) return [];
      seen.add(name);
      const defaultDescription = tool.defaultDescription ?? tool.description ?? "";
      return [
        {
          name,
          displayName: tool.displayName?.trim() || undefined,
          description: tool.description ?? defaultDescription,
          defaultDescription,
          enabled: tool.enabled !== false,
        },
      ];
    }),
  };
}

function toolSettingsFingerprint(settings: ToolSettings): string {
  return JSON.stringify(normalizeToolSettings(settings));
}

// ---- JSON parsing helpers (unchanged) ----------------------------------

type AddServerModalProps = {
  open: boolean;
  saving: boolean;
  existingNames: string[];
  onCancel: () => void;
  onAdd: (servers: McpServerConfig[]) => Promise<string>;
};

type AddMode = "form" | "paste";
type ServerKind = "remote" | "local";
type AuthScheme = "bearer" | "header" | "none";

/// Split a free-text arguments field into a string[]. Users tend to paste
/// args either one-per-line or space-separated on a single line; support both.
function parseArgsText(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const parts = /\r?\n/.test(trimmed) ? trimmed.split(/\r?\n/) : trimmed.split(/\s+/);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/// Tokenize a shell-ish command line into argv, honoring single/double quotes.
/// Good enough for pasted MCP launch commands like `npx -y foo@latest start`.
function parseCommandLine(text: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const token = match[1] ?? match[2] ?? match[3] ?? "";
    if (token) tokens.push(token);
  }
  return tokens;
}

/// Guess a server name from a pasted command's argv: skip the runner and flags,
/// take the first real package/binary, and strip its scope + `@version`.
/// e.g. `npx -y convex@latest mcp start` -> "convex".
function deriveServerNameFromArgv(tokens: string[]): string {
  const runners = new Set([
    "npx", "uvx", "uv", "bunx", "bun", "pnpm", "dlx", "node", "deno",
    "python", "python3", "run", "exec",
  ]);
  for (const raw of tokens) {
    if (raw.startsWith("-")) continue;
    if (runners.has(raw)) continue;
    let name = raw;
    const slash = name.lastIndexOf("/");
    if (slash >= 0) name = name.slice(slash + 1);
    const at = name.indexOf("@");
    if (at > 0) name = name.slice(0, at);
    name = name.replace(/\.(exe|cmd|js|mjs|py)$/i, "");
    if (name) return name;
  }
  return "mcp-server";
}

/// Derive a server name from a bare URL's host, e.g.
/// https://mcp.clerk.com/mcp -> "clerk".
function deriveServerNameFromUrl(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    const parts = host.split(".").filter(Boolean);
    // Prefer the label before a known 2-level TLD-ish tail.
    const label = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
    if (label && label !== "mcp") return label;
    // "mcp.clerk.com" -> pick the label before "mcp" if present.
    const mcpIdx = parts.indexOf("mcp");
    if (mcpIdx >= 0 && parts[mcpIdx + 1]) return parts[mcpIdx + 1];
    return label || "mcp-server";
  } catch {
    return "mcp-server";
  }
}

/// Parse a `KEY=value` per-line env block into McpEnvVar pairs. Blank lines and
/// `#` comments are ignored; everything after the first `=` is the value.
function parseEnvText(text: string): McpEnvVar[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && line.includes("="))
    .map((line) => {
      const idx = line.indexOf("=");
      return { key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() };
    })
    .filter((pair) => pair.key.length > 0);
}

/// Guided "Add server" dialog. Two modes share one submit path:
///   - Form: name + transport, then URL + optional Bearer token (remote) or
///     command + args (stdio). The Bearer becomes an `Authorization` header,
///     which is exactly what the backend/probe already understand.
///   - Paste: drop the JSON a third-party tool hands you — a full
///     `{"mcpServers": {…}}` block, a `{"servers":[…]}` array, or a single
///     bare server object — and it is merged into the existing servers.
/// Either way we hand fully-formed McpServerConfig objects to `onAdd`, which
/// appends, persists, and re-probes.
function AddServerModal({
  open,
  saving,
  existingNames,
  onCancel,
  onAdd,
}: AddServerModalProps) {
  const [mode, setMode] = useState<AddMode>("form");
  // Two connection kinds cover every popular tool's config: a remote URL
  // (Claude/Cursor/VS Code/Windsurf HTTP or SSE) or a local command (stdio).
  const [kind, setKind] = useState<ServerKind>("remote");
  const [name, setName] = useState("");
  const [advOpen, setAdvOpen] = useState(false);

  // Remote fields
  const [url, setUrl] = useState("");
  const [authScheme, setAuthScheme] = useState<AuthScheme>("bearer");
  const [authValue, setAuthValue] = useState("");
  const [authHeader, setAuthHeader] = useState("X-API-Key");
  const [sse, setSse] = useState(false);
  const [oauthId, setOauthId] = useState("");
  const [oauthSecret, setOauthSecret] = useState("");

  // Local fields
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [cwd, setCwd] = useState("");
  const [envText, setEnvText] = useState("");

  // Paste
  const [pasteText, setPasteText] = useState("");
  const [pasteName, setPasteName] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode("form");
    setKind("remote");
    setName("");
    setAdvOpen(false);
    setUrl("");
    setAuthScheme("bearer");
    setAuthValue("");
    setAuthHeader("X-API-Key");
    setSse(false);
    setOauthId("");
    setOauthSecret("");
    setCommand("");
    setArgsText("");
    setCwd("");
    setEnvText("");
    setPasteText("");
    setPasteName("");
    setError(null);
    setBusy(false);
  }, [open]);

  if (!open) return null;

  const disabled = busy || saving;
  const existingLower = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const detected = mode === "paste" ? detectConfigFormat(pasteText) : null;

  const buildFromForm = (): McpServerConfig => {
    const trimmedName = name.trim();
    if (!trimmedName) throw new Error("Give the server a name");
    if (existingLower.has(trimmedName.toLowerCase()))
      throw new Error(`A server named "${trimmedName}" already exists`);

    if (kind === "remote") {
      const trimmedUrl = url.trim();
      if (!trimmedUrl) throw new Error("Enter the server URL");
      if (!/^https?:\/\//i.test(trimmedUrl))
        throw new Error("URL must start with http:// or https://");
      const headers: McpEnvVar[] = [];
      const token = authValue.trim();
      if (token && authScheme === "bearer") {
        headers.push({
          key: "Authorization",
          value: /^bearer\s/i.test(token) ? token : `Bearer ${token}`,
        });
      } else if (token && authScheme === "header") {
        const headerName = authHeader.trim() || "X-API-Key";
        headers.push({ key: headerName, value: token });
      }
      const oauth =
        oauthId.trim() || oauthSecret.trim()
          ? normalizeOauth({
              clientId: oauthId.trim() || null,
              clientSecret: oauthSecret.trim() || null,
              scope: null,
              authorizationEndpoint: null,
              tokenEndpoint: null,
              resource: null,
              tokenEndpointAuthMethod: null,
            })
          : null;
      return {
        id: deterministicId(trimmedName),
        name: trimmedName,
        command: "",
        args: [],
        env: [],
        cwd: null,
        enabled: true,
        transport: sse ? "sse" : "http",
        url: trimmedUrl,
        headers,
        oauth,
      };
    }

    const trimmedCmd = command.trim();
    if (!trimmedCmd) throw new Error("Enter the command to run");
    return {
      id: deterministicId(trimmedName),
      name: trimmedName,
      command: trimmedCmd,
      args: parseArgsText(argsText),
      env: parseEnvText(envText),
      cwd: cwd.trim() || null,
      enabled: true,
      transport: "stdio",
      url: null,
      headers: [],
      oauth: null,
    };
  };

  const buildFromPaste = (): McpServerConfig[] => {
    const text = pasteText.trim();
    if (!text) throw new Error("Paste a config, a command, or a URL");
    const override = pasteName.trim();
    let servers: McpServerConfig[];

    if (text.startsWith("{") || text.startsWith("[")) {
      // A JSON config block from any tool.
      try {
        servers = parseMcpJson(text).servers;
      } catch (err) {
        throw new Error(err instanceof Error ? err.message : "Invalid config");
      }
    } else if (/^https?:\/\//i.test(text)) {
      // A bare remote URL.
      const nm = override || deriveServerNameFromUrl(text);
      servers = [
        {
          id: deterministicId(nm),
          name: nm,
          command: "",
          args: [],
          env: [],
          cwd: null,
          enabled: true,
          transport: "http",
          url: text,
          headers: [],
          oauth: null,
        },
      ];
    } else {
      // A raw stdio launch command, e.g. `npx -y convex@latest mcp start`.
      const tokens = parseCommandLine(text);
      if (tokens.length === 0) throw new Error("Empty command");
      const nm = override || deriveServerNameFromArgv(tokens);
      servers = [
        {
          id: deterministicId(nm),
          name: nm,
          command: tokens[0],
          args: tokens.slice(1),
          env: [],
          cwd: null,
          enabled: true,
          transport: "stdio",
          url: null,
          headers: [],
          oauth: null,
        },
      ];
    }

    if (servers.length === 0)
      throw new Error("No server found in the pasted config");
    if (override && servers.length === 1) {
      servers = [
        { ...servers[0], name: override, id: deterministicId(override) },
      ];
    }
    return servers;
  };

  const submit = async () => {
    setError(null);
    let servers: McpServerConfig[];
    try {
      servers = mode === "form" ? [buildFromForm()] : buildFromPaste();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    setBusy(true);
    try {
      await onAdd(servers);
      onCancel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="addmcp__backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Add an MCP server"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !disabled) onCancel();
      }}
    >
      <div className="addmcp">
        <header className="addmcp__head">
          <div className="addmcp__head-text">
            <h2>Add an MCP server</h2>
            <p>
              Fill the short form, or paste a config from Claude, Cursor, VS
              Code, Windsurf or Codex — it's merged with your existing servers.
            </p>
          </div>
          <button
            type="button"
            className="addmcp__close"
            title="Cancel"
            onClick={onCancel}
            disabled={disabled}
          >
            <Icon icon="solar:close-square-linear" width={14} height={14} />
          </button>
        </header>

        <div className="addmcp__tabs" role="tablist">
          <button
            type="button"
            role="tab"
            className="addmcp__tab"
            aria-selected={mode === "form"}
            data-active={mode === "form"}
            onClick={() => setMode("form")}
          >
            <Icon icon="solar:widget-linear" width={13} height={13} />
            <span>Form</span>
          </button>
          <button
            type="button"
            role="tab"
            className="addmcp__tab"
            aria-selected={mode === "paste"}
            data-active={mode === "paste"}
            onClick={() => setMode("paste")}
          >
            <Icon icon="solar:clipboard-text-linear" width={13} height={13} />
            <span>Paste config</span>
          </button>
        </div>

        <div className="addmcp__body">
          {mode === "form" ? (
            <>
              <div className="addmcp__modes">
                <button
                  type="button"
                  className="addmcp__mode"
                  data-active={kind === "remote"}
                  onClick={() => setKind("remote")}
                >
                  <Icon icon="solar:server-square-cloud-linear" width={16} height={16} />
                  <span className="addmcp__mode-title">Remote URL</span>
                  <span className="addmcp__mode-sub">HTTP / SSE endpoint</span>
                </button>
                <button
                  type="button"
                  className="addmcp__mode"
                  data-active={kind === "local"}
                  onClick={() => setKind("local")}
                >
                  <Icon icon="solar:code-square-linear" width={16} height={16} />
                  <span className="addmcp__mode-title">Local command</span>
                  <span className="addmcp__mode-sub">stdio (npx, uvx…)</span>
                </button>
              </div>

              <div className="addmcp__field">
                <label htmlFor="addmcp-name">Name</label>
                <input
                  id="addmcp-name"
                  className="addmcp__input"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={kind === "remote" ? "clerk" : "filesystem"}
                  spellCheck={false}
                  autoComplete="off"
                  autoFocus
                />
              </div>

              {kind === "remote" ? (
                <>
                  <div className="addmcp__field">
                    <label htmlFor="addmcp-url">Server URL</label>
                    <input
                      id="addmcp-url"
                      className="addmcp__input"
                      value={url}
                      onChange={(event) => setUrl(event.target.value)}
                      placeholder="https://mcp.clerk.com/mcp"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </div>
                  <div className="addmcp__field">
                    <label>
                      Auth <span className="addmcp__opt">optional</span>
                    </label>
                    <div className="addmcp__seg">
                      {(["bearer", "header", "none"] as AuthScheme[]).map((scheme) => (
                        <button
                          key={scheme}
                          type="button"
                          className="addmcp__seg-btn"
                          data-active={authScheme === scheme}
                          onClick={() => setAuthScheme(scheme)}
                        >
                          {scheme === "bearer"
                            ? "Bearer token"
                            : scheme === "header"
                              ? "API key header"
                              : "None / OAuth"}
                        </button>
                      ))}
                    </div>
                    {authScheme === "bearer" && (
                      <input
                        className="addmcp__input"
                        value={authValue}
                        onChange={(event) => setAuthValue(event.target.value)}
                        placeholder="sk-… (sent as Authorization: Bearer …)"
                        spellCheck={false}
                        autoComplete="off"
                        type="password"
                      />
                    )}
                    {authScheme === "header" && (
                      <div className="addmcp__pair">
                        <input
                          className="addmcp__input addmcp__input--key"
                          value={authHeader}
                          onChange={(event) => setAuthHeader(event.target.value)}
                          placeholder="X-API-Key"
                          spellCheck={false}
                          autoComplete="off"
                        />
                        <input
                          className="addmcp__input"
                          value={authValue}
                          onChange={(event) => setAuthValue(event.target.value)}
                          placeholder="value"
                          spellCheck={false}
                          autoComplete="off"
                          type="password"
                        />
                      </div>
                    )}
                    {authScheme === "none" && (
                      <span className="addmcp__hint">
                        For OAuth servers, add it with no token and sign in from
                        the server's detail panel — or set client credentials in
                        Advanced below if the server needs them.
                      </span>
                    )}
                  </div>

                  <AddServerAdvanced open={advOpen} onToggle={() => setAdvOpen((v) => !v)}>
                    <label className="addmcp__check">
                      <input
                        type="checkbox"
                        checked={sse}
                        onChange={(event) => setSse(event.target.checked)}
                      />
                      <span>Use legacy SSE transport (default is HTTP streamable)</span>
                    </label>
                    <div className="addmcp__field">
                      <label htmlFor="addmcp-oauth-id">OAuth client ID</label>
                      <input
                        id="addmcp-oauth-id"
                        className="addmcp__input"
                        value={oauthId}
                        onChange={(event) => setOauthId(event.target.value)}
                        placeholder="only if the server can't self-register (e.g. Clerk)"
                        spellCheck={false}
                        autoComplete="off"
                      />
                    </div>
                    <div className="addmcp__field">
                      <label htmlFor="addmcp-oauth-secret">OAuth client secret</label>
                      <input
                        id="addmcp-oauth-secret"
                        className="addmcp__input"
                        value={oauthSecret}
                        onChange={(event) => setOauthSecret(event.target.value)}
                        placeholder="optional"
                        spellCheck={false}
                        autoComplete="off"
                        type="password"
                      />
                    </div>
                  </AddServerAdvanced>
                </>
              ) : (
                <>
                  <div className="addmcp__field">
                    <label htmlFor="addmcp-command">Command</label>
                    <input
                      id="addmcp-command"
                      className="addmcp__input"
                      value={command}
                      onChange={(event) => setCommand(event.target.value)}
                      placeholder="npx"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </div>
                  <div className="addmcp__field">
                    <label htmlFor="addmcp-args">
                      Arguments <span className="addmcp__opt">optional</span>
                    </label>
                    <textarea
                      id="addmcp-args"
                      className="addmcp__input addmcp__input--area"
                      value={argsText}
                      onChange={(event) => setArgsText(event.target.value)}
                      placeholder={"-y\n@modelcontextprotocol/server-filesystem"}
                      spellCheck={false}
                      rows={3}
                    />
                    <span className="addmcp__hint">
                      One per line, or space-separated on a single line.
                    </span>
                  </div>

                  <AddServerAdvanced open={advOpen} onToggle={() => setAdvOpen((v) => !v)}>
                    <div className="addmcp__field">
                      <label htmlFor="addmcp-cwd">Working directory (cwd)</label>
                      <input
                        id="addmcp-cwd"
                        className="addmcp__input"
                        value={cwd}
                        onChange={(event) => setCwd(event.target.value)}
                        placeholder="/home/you/projects/app  (or C:\\path)"
                        spellCheck={false}
                        autoComplete="off"
                      />
                      <span className="addmcp__hint">
                        Where the command runs — needed by project-scoped servers
                        like Convex when you don't pass a --project-dir flag.
                      </span>
                    </div>
                    <div className="addmcp__field">
                      <label htmlFor="addmcp-env">Environment variables</label>
                      <textarea
                        id="addmcp-env"
                        className="addmcp__input addmcp__input--area addmcp__input--code"
                        value={envText}
                        onChange={(event) => setEnvText(event.target.value)}
                        placeholder={"API_KEY=sk-…\nREGION=eu"}
                        spellCheck={false}
                        rows={3}
                      />
                      <span className="addmcp__hint">
                        One <code>KEY=value</code> per line.
                      </span>
                    </div>
                  </AddServerAdvanced>
                </>
              )}
            </>
          ) : (
            <>
              <div className="addmcp__field">
                <label htmlFor="addmcp-paste">Config</label>
                <textarea
                  id="addmcp-paste"
                  className="addmcp__input addmcp__input--area addmcp__input--code"
                  value={pasteText}
                  onChange={(event) => setPasteText(event.target.value)}
                  placeholder={
                    '{\n  "mcpServers": {\n    "clerk": {\n      "url": "https://mcp.clerk.com/mcp",\n      "headers": { "Authorization": "Bearer sk-…" }\n    }\n  }\n}'
                  }
                  spellCheck={false}
                  rows={9}
                  autoFocus
                />
                <span className="addmcp__hint">
                  {detected ? (
                    <>
                      Detected <strong>{detected}</strong> — paste as-is.
                    </>
                  ) : (
                    <>
                      Paste a JSON config (Claude/Cursor/Windsurf{" "}
                      <code>mcpServers</code>, VS Code <code>servers</code>, or a
                      single server), a launch command like{" "}
                      <code>npx -y convex@latest mcp start</code>, or a bare{" "}
                      <code>https://…</code> URL.
                    </>
                  )}
                </span>
              </div>
              <div className="addmcp__field">
                <label htmlFor="addmcp-paste-name">
                  Name override <span className="addmcp__opt">optional</span>
                </label>
                <input
                  id="addmcp-paste-name"
                  className="addmcp__input"
                  value={pasteName}
                  onChange={(event) => setPasteName(event.target.value)}
                  placeholder="Only used when the pasted config has no name"
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
            </>
          )}

          {error && (
            <div className="addmcp__error">
              <Icon icon="solar:danger-triangle-linear" width={13} height={13} />
              <span>{error}</span>
            </div>
          )}
        </div>

        <footer className="addmcp__foot">
          <button
            type="button"
            className="settings-pane__btn"
            onClick={onCancel}
            disabled={disabled}
          >
            Cancel
          </button>
          <button
            type="button"
            className="settings-pane__btn"
            data-primary="true"
            onClick={() => void submit()}
            disabled={disabled}
          >
            <Icon
              icon={disabled ? "solar:refresh-linear" : "solar:add-square-linear"}
              width={13}
              height={13}
            />
            <span>{disabled ? "Adding…" : "Add server"}</span>
          </button>
        </footer>
      </div>
    </div>
  );
}

/// Collapsible "Advanced" disclosure used inside the Add-server form so the
/// rarely-needed fields (OAuth creds, cwd, env, SSE) stay out of the way.
function AddServerAdvanced({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="addmcp__adv">
      <button type="button" className="addmcp__adv-toggle" onClick={onToggle}>
        <Icon
          icon={open ? "solar:alt-arrow-down-linear" : "solar:alt-arrow-right-linear"}
          width={13}
          height={13}
        />
        <span>Advanced</span>
      </button>
      {open && <div className="addmcp__adv-body">{children}</div>}
    </div>
  );
}

/// Cheap label for the "paste" tab so the user sees their config was
/// recognized before hitting Add. Best-effort — never throws.
function detectConfigFormat(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (/^\s*\[mcp_servers\b/m.test(trimmed) || /^\s*\[mcp\.servers\b/m.test(trimmed))
    return "Codex TOML (use Import for .toml files)";
  if (/^https?:\/\//i.test(trimmed)) return "remote URL";
  if (!trimmed.startsWith("{") && !trimmed.startsWith("["))
    return "shell command (stdio)";
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(parsed) && !Array.isArray(parsed)) return null;
  if (isRecord(parsed)) {
    if (isRecord(parsed.mcpServers)) return "mcpServers (Claude / Cursor / Windsurf)";
    if (isRecord(parsed.servers)) return "servers (VS Code)";
    if (Array.isArray(parsed.servers)) return "servers array";
    if (stringValue(parsed.serverUrl)) return "single server (Windsurf serverUrl)";
    if (stringValue(parsed.url) || stringValue(parsed.command)) return "single server";
  }
  return null;
}

function parseMcpJson(source: string): McpSettings {
  const trimmed = source.trim();
  if (!trimmed) return EMPTY_SETTINGS;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : "Invalid JSON");
  }

  return normalizeSettings(settingsFromUnknown(parsed));
}

function settingsFromUnknown(value: unknown): McpSettings {
  if (Array.isArray(value)) {
    return {
      servers: value.map((item, index) => serverFromUnknown(item, `server-${index + 1}`)),
    };
  }

  if (!isRecord(value)) {
    throw new Error("JSON must be an object or an array");
  }

  // Object-of-servers wrapper, keyed by name. Covers Claude Desktop/Code and
  // Cursor (`mcpServers`), VS Code (`servers`), and Codex-as-JSON
  // (`mcp_servers`). The first one present wins.
  const objectWrapper =
    (isRecord(value.mcpServers) && value.mcpServers) ||
    (isRecord(value.servers) && value.servers) ||
    (isRecord(value.mcp_servers) && value.mcp_servers) ||
    null;
  if (objectWrapper) {
    return {
      servers: Object.entries(objectWrapper).map(([name, config]) =>
        serverFromUnknown(config, name),
      ),
    };
  }

  // Array-of-servers wrapper (each entry carries its own `name`).
  if (Array.isArray(value.servers)) {
    return {
      servers: value.servers.map((item, index) =>
        serverFromUnknown(item, `server-${index + 1}`),
      ),
    };
  }

  // A single bare server object, e.g. what a "copy config" button often emits.
  if (stringValue(value.url) || stringValue(value.serverUrl) || stringValue(value.command)) {
    return { servers: [serverFromUnknown(value, "mcp-server")] };
  }

  throw new Error('Use {"mcpServers": {…}}, {"servers": {…}}, or a single server object');
}

function serverFromUnknown(value: unknown, fallbackName: string): McpServerConfig {
  if (!isRecord(value)) {
    throw new Error(`Invalid MCP config for ${fallbackName}`);
  }

  const name = stringValue(value.name) || fallbackName;
  // `url` is universal; Windsurf uses `serverUrl` for the same thing.
  const url = stringValue(value.url) || stringValue(value.serverUrl);
  const command = stringValue(value.command);
  if (!url && !command) throw new Error(`Missing command or url for ${name}`);

  return {
    id: stringValue(value.id) || deterministicId(name),
    name,
    command: command ?? "",
    args: arrayOfStrings(value.args),
    env: envFromUnknown(value.env),
    cwd: stringValue(value.cwd) || null,
    enabled: value.enabled === false || value.disabled === true ? false : true,
    transport: transportFromUnknown(value.transport ?? value.type, url),
    url: url || null,
    headers: envFromUnknown(value.headers),
    // Sinew stores OAuth client creds under `oauth`; Cursor emits the same
    // idea under `auth` (CLIENT_ID / CLIENT_SECRET / scopes).
    oauth: oauthFromUnknown(value.oauth ?? value.auth ?? value),
  };
}

function normalizeSettings(settings: McpSettings): McpSettings {
  const seen = new Map<string, number>();
  return {
    servers: (settings.servers ?? []).map((server, index) => {
      const name = server.name || `server-${index + 1}`;
      const baseId = server.id || deterministicId(name);
      const count = seen.get(baseId) ?? 0;
      seen.set(baseId, count + 1);
      const id = count ? `${baseId}-${count + 1}` : baseId;
      return {
        id,
        name,
        command: server.command ?? "",
        args: server.args ?? [],
        env: server.env ?? [],
        cwd: server.cwd ?? null,
        enabled: server.enabled ?? true,
        transport: normalizeTransport(server.transport, server.url),
        url: server.url ?? null,
        headers: server.headers ?? [],
        oauth: normalizeOauth(server.oauth),
      };
    }),
  };
}

function normalizeTransport(value: unknown, url?: string | null): "stdio" | "http" | "sse" {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "sse") return "sse";
  if (raw === "http" || raw === "streamable_http" || raw === "streamable-http") return "http";
  return url?.trim() ? "http" : "stdio";
}

function transportFromUnknown(value: unknown, url?: string | null): "stdio" | "http" | "sse" {
  return normalizeTransport(value, url);
}

function settingsToJson(settings: McpSettings): string {
  const mcpServers: Record<string, unknown> = {};
  for (const server of settings.servers) {
    const isRemote = !!(server.url?.trim());
    const transport = normalizeTransport(server.transport, server.url);
    const entry: Record<string, unknown> = isRemote
      ? { transport, url: server.url }
      : { transport: "stdio", command: server.command };
    if (isRemote && transport !== "http") entry.type = transport;
    if (!isRemote && server.args.length) entry.args = server.args;
    if (!isRemote && server.cwd) entry.cwd = server.cwd;
    if (!isRemote && server.env.length) entry.env = envToObject(server.env);
    if (isRemote && (server.headers ?? []).length)
      entry.headers = envToObject(server.headers ?? []);
    const oauth = normalizeOauth(server.oauth);
    if (isRemote && oauth) entry.oauth = oauth;
    if (!server.enabled) entry.disabled = true;
    mcpServers[server.name || server.id] = entry;
  }

  return `${JSON.stringify({ mcpServers }, null, 2)}\n`;
}

function deterministicId(name: string): string {
  return `mcp_${slug(name) || "server"}`;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function arrayOfStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function oauthFromUnknown(value: unknown): McpServerConfig["oauth"] {
  if (!isRecord(value)) return null;
  // Sinew: `oauth`. Cursor: `auth` (uppercase CLIENT_ID / CLIENT_SECRET /
  // scopes). Otherwise read client creds off the server object itself.
  const source = isRecord(value.oauth)
    ? value.oauth
    : isRecord(value.auth)
      ? value.auth
      : value;
  const scopeValue =
    stringValue(source.scope) ||
    (Array.isArray(source.scopes)
      ? source.scopes.filter((s): s is string => typeof s === "string").join(" ")
      : "");
  const oauth = {
    clientId:
      stringValue(source.clientId) ||
      stringValue(source.client_id) ||
      stringValue(source.CLIENT_ID) ||
      null,
    clientSecret:
      stringValue(source.clientSecret) ||
      stringValue(source.client_secret) ||
      stringValue(source.CLIENT_SECRET) ||
      null,
    scope: scopeValue || null,
    authorizationEndpoint:
      stringValue(source.authorizationEndpoint) ||
      stringValue(source.authorization_endpoint) ||
      null,
    tokenEndpoint:
      stringValue(source.tokenEndpoint) || stringValue(source.token_endpoint) || null,
    resource: stringValue(source.resource) || null,
    tokenEndpointAuthMethod:
      stringValue(source.tokenEndpointAuthMethod) ||
      stringValue(source.token_endpoint_auth_method) ||
      null,
  };
  return hasOauthValues(oauth) ? oauth : null;
}

function normalizeOauth(oauth: McpServerConfig["oauth"]): McpServerConfig["oauth"] {
  if (!oauth) return null;
  const normalized = {
    clientId: oauth.clientId?.trim() || null,
    clientSecret: oauth.clientSecret?.trim() || null,
    scope: oauth.scope?.trim() || null,
    authorizationEndpoint: oauth.authorizationEndpoint?.trim() || null,
    tokenEndpoint: oauth.tokenEndpoint?.trim() || null,
    resource: oauth.resource?.trim() || null,
    tokenEndpointAuthMethod: oauth.tokenEndpointAuthMethod?.trim() || null,
  };
  return hasOauthValues(normalized) ? normalized : null;
}

function hasOauthValues(oauth: NonNullable<McpServerConfig["oauth"]>): boolean {
  return Object.values(oauth).some((value) => typeof value === "string" && value.length > 0);
}

function envFromUnknown(value: unknown): McpEnvVar[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .filter(isRecord)
      .map((item) => ({ key: stringValue(item.key), value: stringValue(item.value) }))
      .filter((item) => item.key);
  }
  if (isRecord(value)) {
    return Object.entries(value).map(([key, item]) => ({
      key,
      value: typeof item === "string" ? item : JSON.stringify(item),
    }));
  }
  return [];
}

function envToObject(env: McpEnvVar[]): Record<string, string> {
  return Object.fromEntries(env.map((item) => [item.key, item.value]));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ApiKeyField({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(id);
  }, [copied]);

  const handleCopy = useCallback(async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // clipboard unavailable; ignore silently
    }
  }, [value]);

  return (
    <label className="settings-pane__tool-credential">
      <span className="settings-pane__tool-credential-label">{label}</span>
      <div className="settings-pane__tool-credential-field">
        <input
          type={revealed ? "text" : "password"}
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
        />
        <div className="settings-pane__tool-credential-actions">
          <button
            type="button"
            className="settings-pane__icon-btn"
            onClick={() => setRevealed((v) => !v)}
            title={revealed ? "Hide key" : "Show key"}
            aria-label={revealed ? "Hide key" : "Show key"}
            disabled={!value}
          >
            <Icon
              icon={revealed ? "solar:eye-closed-linear" : "solar:eye-linear"}
              width={13}
              height={13}
            />
          </button>
          <button
            type="button"
            className="settings-pane__icon-btn"
            onClick={handleCopy}
            title={copied ? "Copied" : "Copy key"}
            aria-label={copied ? "Copied" : "Copy key"}
            disabled={!value}
          >
            <Icon
              icon={
                copied
                  ? "solar:check-read-linear"
                  : "solar:copy-linear"
              }
              width={13}
              height={13}
            />
          </button>
        </div>
      </div>
    </label>
  );
}

function TerminalGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="1.5" y="2.5" width="11" height="9" rx="1.6" />
      <path d="M4 6l1.6 1.3L4 8.6" />
      <path d="M7.3 8.8h3" />
    </svg>
  );
}

function AsteriskGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M7 2.4v9.2" />
      <path d="M3 4.7l8 4.6" />
      <path d="M11 4.7 3 9.3" />
    </svg>
  );
}

function SwarmGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="5" cy="5" r="2" />
      <circle cx="12" cy="5" r="2" />
      <circle cx="19" cy="5" r="2" />
      <circle cx="12" cy="19" r="2" />
      <path d="M5 7 L5 12 L19 12 L19 7" />
      <path d="M12 7 L12 17" />
    </svg>
  );
}

function McpGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 180 180"
      fill="none"
      aria-hidden
    >
      <path
        d="M18 84.8528L85.8822 16.9706C95.2548 7.59798 110.451 7.59798 119.823 16.9706C129.196 26.3431 129.196 41.5391 119.823 50.9117L68.5581 102.177"
        stroke="currentColor"
        strokeWidth="12"
        strokeLinecap="round"
      />
      <path
        d="M69.2652 101.47L119.823 50.9117C129.196 41.5391 144.392 41.5391 153.765 50.9117L154.118 51.2652C163.491 60.6378 163.491 75.8338 154.118 85.2063L92.7248 146.6C89.6006 149.724 89.6006 154.789 92.7248 157.913L105.331 170.52"
        stroke="currentColor"
        strokeWidth="12"
        strokeLinecap="round"
      />
      <path
        d="M102.853 33.9411L52.6482 84.1457C43.2756 93.5183 43.2756 108.714 52.6482 118.087C62.0208 127.459 77.2167 127.459 86.5893 118.087L136.794 67.8822"
        stroke="currentColor"
        strokeWidth="12"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SkillGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 2.5v4.2c0 1.5 1.2 2.7 2.7 2.7H11" />
      <path d="M8.8 7.2 11 9.4l-2.2 2.2" />
    </svg>
  );
}

function BroomGlyph() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M11.5 2.5 L6.5 7.5" />
      <path d="M4.5 6.5 L7.5 9.5" />
      <path d="M3.8 7.6 L2 12" />
      <path d="M5 8.7 L4.2 12.4" />
      <path d="M6.2 9.8 L6.4 12.5" />
      <path d="M7.3 10.5 L8.6 12.2" />
    </svg>
  );
}

function ToolGlyph({ name }: { name: string }) {
  const canonicalName = canonicalToolName(name);
  if (canonicalName === "bash" || canonicalName === "bash_input") {
    return <TerminalGlyph />;
  }
  if (canonicalName === "glob" || canonicalName === "grep") {
    return <AsteriskGlyph />;
  }
  if (canonicalName === "team_run" || canonicalName === "team_status" || canonicalName === "team_stop") {
    return <SwarmGlyph />;
  }
  if (canonicalName === "load_mcp_tool") {
    return <McpGlyph />;
  }
  if (canonicalName === "skill") {
    return <SkillGlyph />;
  }
  if (canonicalName === "clean_context") {
    return <BroomGlyph />;
  }
  const icon = TOOL_ICON[canonicalName] ?? "solar:tuning-2-linear";
  return <Icon icon={icon} width={13} height={13} />;
}

const TOOL_LABEL: Record<string, string> = {
  bash: "Shell",
  bash_input: "Shell input",
  read: "Read",
  edit_file: "Edit file",
  write_file: "Write file",
  glob: "Glob",
  grep: "Grep",
  web_search: "Web search",
  web_fetch: "Web fetch",
  create_image: "Create image",
  question: "Question",
  todo_list: "To-do list",
  load_mcp_tool: "Load MCP tool",
  skill: "Load skill",
  team_run: "Team run",
  team_status: "Team status",
  team_stop: "Team stop",
  send_message: "Send message",
  clean_context: "Clean context",
  update_goal: "Update goal",
  context_compaction: "Compact context",
};

const TOOL_ICON: Record<string, string> = {
  read: "solar:document-text-linear",
  edit_file: "solar:pen-2-linear",
  write_file: "solar:file-text-linear",
  web_search: "solar:magnifer-linear",
  web_fetch: "solar:link-round-linear",
  create_image: "solar:gallery-wide-linear",
  question: "solar:question-circle-linear",
  todo_list: "solar:checklist-linear",
  send_message: "solar:chat-round-dots-linear",
  update_goal: "solar:flag-2-linear",
  context_compaction: "solar:archive-linear",
};

function labelForTool(tool: ToolConfig | string): string {
  if (typeof tool !== "string") {
    const displayName = tool.displayName?.trim();
    if (displayName) return displayName;
    return TOOL_LABEL[canonicalToolName(tool.name)] ?? humanizeToolName(tool.name);
  }
  const name = tool;
  return TOOL_LABEL[canonicalToolName(name)] ?? humanizeToolName(name);
}

function humanizeToolName(name: string): string {
  const spaced = name
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  if (!spaced) return name;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
}

const PERMISSION_LIST_LABELS = {
  allow: "Always allow",
  ask: "Always ask",
  deny: "Always deny",
} as const;

/// One of the global allow / ask / deny lists, edited as one rule per line.
function PermissionRuleList({
  list,
  rules,
  onChange,
}: {
  list: keyof PermissionRules;
  rules: string[];
  onChange: (rules: string[]) => void;
}) {
  const [draft, setDraft] = useState(rules.join("\n"));
  useEffect(() => {
    setDraft(rules.join("\n"));
  }, [rules]);
  return (
    <div className="settings-pane__tool-config">
      <p className="settings-pane__tool-config-help">{PERMISSION_LIST_LABELS[list]}</p>
      <textarea
        className="settings-pane__tool-config-desc"
        aria-label={PERMISSION_LIST_LABELS[list]}
        value={draft}
        rows={Math.max(2, rules.length + 1)}
        placeholder={list === "deny" ? "bash: docker system prune*" : "bash: npm run *"}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() =>
          onChange(
            draft
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean),
          )
        }
      />
    </div>
  );
}

const COMMAND_SOURCE_LABELS = {
  project: "Project",
  global: "Global",
  builtin: "Built-in",
} as const;

/// Slash commands: built-ins plus Markdown files from `.sinew/commands`,
/// `.claude/commands` (project) and the same folders in the home directory.
const LSP_STATE_LABELS: Record<LspServerStatus["state"], string> = {
  not_installed: "Not installed",
  idle: "Found · starts on the first edit",
  starting: "Starting…",
  indexing: "Indexing…",
  ready: "Running",
  failed: "Failed",
};

/// Settings → Tools → Diagnostics: master switch and per-language server state.
function DiagnosticsSettings({
  workspacePath,
  enabled,
  serverPaths,
  onEnabledChange,
  onServerPathsChange,
}: {
  workspacePath: string;
  enabled: boolean;
  serverPaths: Record<string, string>;
  onEnabledChange: (value: boolean) => void;
  onServerPathsChange: (value: Record<string, string>) => void;
}) {
  const [servers, setServers] = useState<LspServerStatus[] | null>(null);
  const [restarting, setRestarting] = useState(false);

  const load = useCallback(async () => {
    try {
      setServers(await api.lspStatus(workspacePath));
    } catch {
      setServers([]);
    }
  }, [workspacePath]);

  useEffect(() => {
    void load();
  }, [load]);

  const restart = async () => {
    setRestarting(true);
    try {
      await api.lspRestart(workspacePath);
      await load();
    } finally {
      setRestarting(false);
    }
  };

  return (
    <section className="settings-pane__tool-group">
      <div className="settings-pane__tool-group-head">
        <h2>Diagnostics</h2>
      </div>
      <div className="settings-pane__tool-provider-switch" role="group" aria-label="Diagnostics">
        <button
          type="button"
          data-active={enabled ? "true" : "false"}
          onClick={() => onEnabledChange(true)}
        >
          On
        </button>
        <button
          type="button"
          data-active={!enabled ? "true" : "false"}
          onClick={() => onEnabledChange(false)}
        >
          Off
        </button>
      </div>
      <p className="settings-pane__field-hint">
        {enabled
          ? "After each edit, the project's language server checks the file and its errors are added to the result, so the agent fixes them right away. The diagnostics tool lets it check other files. Servers that are not installed are skipped."
          : "Off. The agent only sees errors when it builds or runs the tests itself."}
      </p>
      {enabled && (
        <>
          <div className="settings-pane__lsp-list">
            {(servers ?? []).map((server) => (
              <div key={server.language} className="settings-pane__lsp-row">
                <span className="settings-pane__lsp-name">
                  {server.label}
                  {server.detected ? "" : " · not used by this project"}
                </span>
                <span className="settings-pane__lsp-state" data-state={server.state}>
                  {LSP_STATE_LABELS[server.state]}
                </span>
                <span className="settings-pane__lsp-detail">
                  {server.state === "not_installed" ? (
                    <>
                      Install {server.server}
                      {server.wsl ? " inside WSL" : ""}: <code>{server.installHint}</code>
                    </>
                  ) : server.state === "failed" ? (
                    server.detail
                  ) : (
                    <code>{server.command ?? server.server}</code>
                  )}
                </span>
                <input
                  className="addmcp__input settings-pane__lsp-path"
                  value={serverPaths[server.language] ?? ""}
                  placeholder={"Custom " + server.server + " path (optional)"}
                  spellCheck={false}
                  onChange={(event) => {
                    const next = { ...serverPaths };
                    if (event.target.value.trim()) next[server.language] = event.target.value;
                    else delete next[server.language];
                    onServerPathsChange(next);
                  }}
                />
              </div>
            ))}
          </div>
          <div>
            <button type="button" className="settings-pane__btn" onClick={() => void load()}>
              Refresh
            </button>{" "}
            <button
              type="button"
              className="settings-pane__btn"
              disabled={restarting}
              onClick={() => void restart()}
            >
              {restarting ? "Restarting…" : "Restart servers"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/// Settings → Memory: what the agent remembers, editable entry by entry.
function MemorySection({ workspacePath }: { workspacePath: string }) {
  const [listing, setListing] = useState<MemoryListing | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setListing(await api.memoryList(workspacePath));
    } catch (error) {
      setStatus(String(error));
    }
  }, [workspacePath]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (work: () => Promise<unknown>) => {
    setStatus(null);
    try {
      await work();
      await load();
    } catch (error) {
      setStatus(String(error));
    }
  };

  const openFile = (file: "user" | "project" | "instructions") =>
    run(async () => {
      const path = await api.memoryFilePath(workspacePath, file);
      await api.openPathWithDefaultApp(path);
    });

  const count = listing ? listing.user.entries.length + listing.project.entries.length : null;

  return (
    <>
      <header className="settings-pane__header">
        <div className="settings-pane__header-text">
          <h1 className="settings-pane__title">Memory</h1>
          <p className="settings-pane__subtitle">
            {count === null ? "Loading…" : `${count} ${count === 1 ? "entry" : "entries"} the agent reads every turn`}
          </p>
        </div>
        <div className="settings-pane__actions">
          {status && <span className="settings-pane__status">{status}</span>}
          <button type="button" className="settings-pane__btn" onClick={() => void load()}>
            <Icon icon="solar:refresh-linear" width={13} height={13} />
            <span>Refresh</span>
          </button>
        </div>
      </header>
      <div className="settings-pane__body settings-pane__body--tools">
        {(["user", "project"] as const).map((scope) => (
          <MemoryScopeList
            key={scope}
            scope={scope}
            entries={listing?.[scope].entries ?? []}
            onAdd={(text) => run(() => api.memoryApply(workspacePath, scope, "add", undefined, text))}
            onUpdate={(id, text) => run(() => api.memoryApply(workspacePath, scope, "update", id, text))}
            onRemove={(id) => run(() => api.memoryApply(workspacePath, scope, "remove", id))}
            onOpenFile={() => void openFile(scope)}
          />
        ))}
        <section className="settings-pane__tool-group">
          <div className="settings-pane__tool-group-head">
            <h2>Your instructions</h2>
          </div>
          <p className="settings-pane__field-hint">
            <code>~/.sinew/AGENTS.md</code> is loaded in every project, before the project's own{" "}
            <code>AGENTS.md</code> (or its <code>CLAUDE.md</code> when it has no{" "}
            <code>AGENTS.md</code>). Write there the rules you want everywhere.
          </p>
          <div>
            <button type="button" className="settings-pane__btn" onClick={() => void openFile("instructions")}>
              Open ~/.sinew/AGENTS.md
            </button>
          </div>
        </section>
      </div>
    </>
  );
}

function MemoryScopeList({
  scope,
  entries,
  onAdd,
  onUpdate,
  onRemove,
  onOpenFile,
}: {
  scope: MemoryScope;
  entries: MemoryEntry[];
  onAdd: (text: string) => Promise<void>;
  onUpdate: (id: string, text: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onOpenFile: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  return (
    <section className="settings-pane__tool-group">
      <div className="settings-pane__tool-group-head">
        <h2>{scope === "user" ? "About you · all projects" : "This project"}</h2>
      </div>
      {entries.length === 0 ? (
        <p className="settings-pane__field-hint">Nothing yet.</p>
      ) : (
        <ul className="settings-pane__memory-list">
          {entries.map((entry) => (
            <li key={entry.id} className="settings-pane__memory-row">
              {editing?.id === entry.id ? (
                <form
                  className="settings-pane__memory-edit"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void onUpdate(entry.id, editing.text).then(() => setEditing(null));
                  }}
                >
                  <input
                    className="settings-pane__tool-config-desc"
                    value={editing.text}
                    autoFocus
                    onChange={(event) => setEditing({ id: entry.id, text: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setEditing(null);
                    }}
                  />
                  <button type="submit" className="settings-pane__btn" data-primary="true">
                    Save
                  </button>
                </form>
              ) : (
                <>
                  <span className="settings-pane__memory-text">{entry.text}</span>
                  <button
                    type="button"
                    className="settings-pane__icon-btn"
                    title="Edit"
                    onClick={() => setEditing({ id: entry.id, text: entry.text })}
                  >
                    <Icon icon="solar:pen-linear" width={13} height={13} />
                  </button>
                  <button
                    type="button"
                    className="settings-pane__icon-btn"
                    title="Delete"
                    onClick={() => void onRemove(entry.id)}
                  >
                    <Icon icon="solar:trash-bin-minimalistic-linear" width={13} height={13} />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        className="settings-pane__memory-edit"
        onSubmit={(event) => {
          event.preventDefault();
          if (!draft.trim()) return;
          void onAdd(draft).then(() => setDraft(""));
        }}
      >
        <input
          className="settings-pane__tool-config-desc"
          placeholder={scope === "user" ? "e.g. Answer in French" : "e.g. Releases are cut by pushing a vX.Y.Z tag"}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" className="settings-pane__btn">
          Add
        </button>
        <button type="button" className="settings-pane__btn" onClick={onOpenFile}>
          Open file
        </button>
      </form>
    </section>
  );
}

function CommandsSection({ workspacePath }: { workspacePath: string }) {
  const [commands, setCommands] = useState<SlashCommand[] | null>(null);
  const [newName, setNewName] = useState("");
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setCommands(await api.listSlashCommands(workspacePath));
    } catch (err) {
      setStatus(String(err));
      setCommands([]);
    }
  }, [workspacePath]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    const name = newName.trim().replace(/^\//, "");
    if (!name) return;
    try {
      const path = await api.createSlashCommand(workspacePath, name);
      setNewName("");
      setStatus(`Created ${path}`);
      await load();
      void api.openPathWithDefaultApp(path).catch(() => undefined);
    } catch (err) {
      setStatus(String(err));
    }
  };

  return (
    <>
      <header className="settings-pane__header">
        <div className="settings-pane__header-text">
          <h1 className="settings-pane__title">Commands</h1>
          <p className="settings-pane__subtitle">
            {commands === null ? "Loading…" : `${commands.length} available — type / in the chat`}
          </p>
        </div>
        <div className="settings-pane__actions">
          {status && <span className="settings-pane__status">{status}</span>}
          <button type="button" className="settings-pane__btn" onClick={() => void load()}>
            <Icon icon="solar:refresh-linear" width={13} height={13} />
            <span>Refresh</span>
          </button>
        </div>
      </header>
      <div className="settings-pane__body settings-pane__body--tools">
        <section className="settings-pane__tool-group">
          <div className="settings-pane__tool-group-head">
            <h2>New command</h2>
          </div>
          <form
            className="settings-pane__command-new"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <input
              className="settings-pane__tool-config-desc"
              placeholder="deploy"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
            />
            <button type="submit" className="settings-pane__btn" data-primary="true">
              Create in .sinew/commands
            </button>
          </form>
          <p className="settings-pane__field-hint">
            A command is a Markdown prompt: <code>/deploy staging</code> sends its text with{" "}
            <code>$ARGUMENTS</code> = <code>staging</code> (<code>$1</code>, <code>$2</code>… for
            single words). Optional frontmatter: <code>description:</code>,{" "}
            <code>argument-hint:</code>. Files in <code>.claude/commands</code> work too, and a file
            named like a built-in replaces it.
          </p>
        </section>
        <section className="settings-pane__tool-group">
          <div className="settings-pane__tool-group-head">
            <h2>Available</h2>
          </div>
          <div className="settings-pane__command-list">
            {(commands ?? []).map((command) => (
              <div className="settings-pane__command-row" key={command.name}>
                <span className="settings-pane__command-name">
                  /{command.name}
                  {command.argumentHint ? ` ${command.argumentHint}` : ""}
                </span>
                <span className="settings-pane__command-desc">{command.description}</span>
                <span className="settings-pane__command-source">
                  {COMMAND_SOURCE_LABELS[command.source]}
                </span>
                {command.path && (
                  <button
                    type="button"
                    className="settings-pane__btn"
                    onClick={() => void api.openPathWithDefaultApp(command.path!)}
                  >
                    Open
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
