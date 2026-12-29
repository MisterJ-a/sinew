/// Release notes shown in Welcome's "What's new" card, newest first. Add
/// an entry when a release ships something users will notice; an entry
/// newer than the running app stays hidden until that version is
/// installed, so notes can be written before the release.

export type ChangelogItem = {
  icon: string;
  title: string;
  body: string;
};

export type ChangelogEntry = {
  version: string;
  /// ISO date of the release.
  date: string;
  items: ChangelogItem[];
};

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: "0.2.63",
    date: "2026-12-29",
    items: [
      {
        icon: "solar:global-bold-duotone",
        title: "Localhost links in Helium",
        body: "Settings → Tools → Localhost links opens the links to your dev server in Helium. Every other link keeps your default browser.",
      },
    ],
  },
  {
    version: "0.2.62",
    date: "2026-12-22",
    items: [
      {
        icon: "solar:stars-bold-duotone",
        title: "Claude Opus 5.6, Sonnet 5.6 and Fable 5.2",
        body: "The new Claude models come first in the model picker, and the 5.5 versions move to the earlier ones. If they are missing, run claude update and restart Sinew.",
      },
      {
        icon: "solar:laptop-bold-duotone",
        title: "Back on macOS",
        body: "0.2.60 and 0.2.61 were never built for Mac. This version brings their changes too, and Mac builds now have a backup.",
      },
    ],
  },
  {
    version: "0.2.61",
    date: "2026-12-07",
    items: [
      {
        icon: "solar:smartphone-bold-duotone",
        title: "Free Remote relay on Cloudflare",
        body: "The phone relay now runs on Cloudflare Workers' free plan, with no trial that expires. Deploy it once with npx wrangler@4 deploy from the remote folder, then save its wss://…/ws address in Remote.",
      },
      {
        icon: "solar:pen-bold-duotone",
        title: "Edit a sent message from the phone",
        body: "Tap Edit under one of your messages to change it and resend; the conversation restarts from there, like on the PC. Stop is easier to spot, and the phone's Back gesture returns to the conversation list.",
      },
      {
        icon: "solar:plug-circle-bold-duotone",
        title: "Steadier Remote connection",
        body: "Sinew pings the relay and reconnects when the link goes silent. If a second Sinew window takes over Remote, the first one stops instead of fighting for the connection, and the Remote panel says so.",
      },
    ],
  },
  {
    version: "0.2.60",
    date: "2026-12-02",
    items: [
      {
        icon: "solar:share-bold-duotone",
        title: "Share your dev server",
        body: "On a localhost page, the browser panel's Share button opens a public link through a free Cloudflare tunnel, no account needed. It closes when the dev server stops or you quit Sinew.",
      },
    ],
  },
  {
    version: "0.2.59",
    date: "2026-11-29",
    items: [
      {
        icon: "solar:question-square-bold-duotone",
        title: "Plan mode questions with Unharnessed",
        body: "In Plan mode, Unharnessed asks with the question card, each question with options to pick from, and continues with your answers. Only a real plan is saved as the plan file.",
      },
    ],
  },
  {
    version: "0.2.58",
    date: "2026-11-29",
    items: [
      {
        icon: "solar:plug-circle-bold-duotone",
        title: "Signed-in MCP servers work with Unharnessed",
        body: "MCP servers you signed in to with OAuth (Pushrank, Clerk, Cloudflare…) now reach Unharnessed with a current token, renewed as it expires, instead of the expired one.",
      },
    ],
  },
  {
    version: "0.2.57",
    date: "2026-11-28",
    items: [
      {
        icon: "solar:infinity-bold",
        title: "Unharnessed found after Windows starts",
        body: "When Sinew opens before WSL is ready, it keeps looking for Unharnessed instead of leaving its models out until the next launch.",
      },
      {
        icon: "solar:pie-chart-2-bold-duotone",
        title: "Plan limits for Unharnessed models",
        body: "Unharnessed models on Claude, ChatGPT or OpenCode Go show the plan limit ring, like the same models run by Sinew.",
      },
    ],
  },
  {
    version: "0.2.56",
    date: "2026-11-28",
    items: [
      {
        icon: "solar:infinity-bold",
        title: "Unharnessed in Sinew",
        body: "If Unharnessed is installed (on Windows or in WSL), its models appear in the model picker under their own tabs and run with its own harness, sign-ins and updates. Your MCP servers are passed along. Settings → Providers → Unharnessed can hide every other provider.",
      },
      {
        icon: "simple-icons:python",
        title: "Python tool calls",
        body: "Code an agent runs in its Python console shows as a Python card with the code itself.",
      },
    ],
  },
  {
    version: "0.2.55",
    date: "2026-11-12",
    items: [
      {
        icon: "solar:restart-bold-duotone",
        title: "Plan mode with Claude fixed",
        body: "\"Send and stop questions\" now ends the questions and Claude writes the plan, instead of asking again; the plan is saved and opens for review.",
      },
    ],
  },
  {
    version: "0.2.54",
    date: "2026-11-11",
    items: [
      {
        icon: "solar:checklist-minimalistic-bold-duotone",
        title: "Plans you can implement from scratch",
        body: "Plans now carry their decisions, checkable steps with how to verify each, and implementation notes, so \"implement and clear context\" knows what to do. Steps fill the todo list and get checked off in the plan file.",
      },
      {
        icon: "solar:document-text-bold-duotone",
        title: "Review the plan before implementing",
        body: "A ready plan opens in the editor; edit it and the implementation follows your version.",
      },
      {
        icon: "solar:global-bold-duotone",
        title: "Use your own Chrome",
        body: "OpenCode Browse comes preconfigured: the browser buttons walk you through setting it up, so the agent can use your logins and tabs.",
      },
    ],
  },
  {
    version: "0.2.53",
    date: "2026-11-11",
    items: [
      {
        icon: "solar:square-top-down-bold-duotone",
        title: "Open in my browser",
        body: "A button in the browser panel opens the page in your own browser, for logins and verifications the built-in one cannot pass.",
      },
      {
        icon: "solar:shield-warning-bold-duotone",
        title: "Cloudflare checks hand back to you",
        body: "When a page shows an anti-bot verification, the agent stops and asks you to do that step instead of retrying.",
      },
    ],
  },
  {
    version: "0.2.52",
    date: "2026-11-07",
    items: [
      {
        icon: "solar:global-bold-duotone",
        title: "A browser inside Sinew",
        body: "Watch the agent browse live in a Browser tab next to the chat, no separate Chrome window. Click, type, scroll and change the address yourself.",
      },
      {
        icon: "solar:cursor-square-bold-duotone",
        title: "Point at an element",
        body: "Pick highlights what is under the pointer; a click sends it to the chat with its selector, the page and a picture of it.",
      },
    ],
  },
  {
    version: "0.2.51",
    date: "2026-11-07",
    items: [
      {
        icon: "solar:gallery-add-bold-duotone",
        title: "Claude can create images",
        body: "Claude models now get Sinew's image tool, with your ChatGPT subscription, an OpenAI key or Nano Banana, instead of asking for an API key.",
      },
    ],
  },
  {
    version: "0.2.50",
    date: "2026-11-06",
    items: [
      {
        icon: "solar:bolt-bold-duotone",
        title: "Full access mode",
        body: "A permission mode that never asks. Machine-wiping commands and your deny rules still block.",
      },
      {
        icon: "solar:trash-bin-minimalistic-bold-duotone",
        title: "Temp files without asking",
        body: "In Auto, deleting inside a temporary folder (/tmp, %TEMP%…) no longer asks for approval.",
      },
    ],
  },
  {
    version: "0.2.49",
    date: "2026-11-06",
    items: [
      {
        icon: "solar:speedometer-middle-bold-duotone",
        title: "The 5-hour limit comes first",
        body: "The plan pill shows the 5-hour window, unless a longer one is nearly used up.",
      },
      {
        icon: "solar:users-group-rounded-bold-duotone",
        title: "Claude's subagents, readable",
        body: "When Claude delegates to a subagent, you get a card with its task and report instead of an empty chat.",
      },
      {
        icon: "solar:play-circle-bold-duotone",
        title: "No more promises to report back",
        body: "Claude runs commands in the foreground and waits for them. A dev server that never ends now stops at Claude Code's time limit: start it in the terminal and ask Claude to check the page.",
      },
    ],
  },
  {
    version: "0.2.48",
    date: "2026-11-06",
    items: [
      {
        icon: "solar:shield-check-bold-duotone",
        title: "Long sessions no longer get stuck",
        body: "A tool call left without a result (\"tool_calls must be followed by tool messages\") is now repaired before every request. Send a message in a blocked conversation to continue it.",
      },
    ],
  },
  {
    version: "0.2.47",
    date: "2026-11-03",
    items: [
      {
        icon: "solar:user-id-bold-duotone",
        title: "Changed your GitHub username?",
        body: "A button in the Git panel finds the remotes still on your old name, across recent projects and any folder you scan, and updates the ones you pick. It also opens from a folder that is not a repository, and searches that folder.",
      },
    ],
  },
  {
    version: "0.2.46",
    date: "2026-11-01",
    items: [
      {
        icon: "solar:server-bold-duotone",
        title: "MCP servers stay connected",
        body: "Expired sign-ins renew on their own, even mid-turn, Cloudflare can sign in again, and your MCP servers work with Claude models.",
      },
      {
        icon: "solar:trash-bin-minimalistic-bold-duotone",
        title: "Delete an MCP server",
        body: "A trash button on each server removes it and its sign-in.",
      },
      {
        icon: "solar:sort-from-top-to-bottom-bold-duotone",
        title: "A tidier model picker",
        body: "Most powerful first, OpenCode models grouped by family. Older versions are hidden; turn them back on in Settings > Providers.",
      },
    ],
  },
  {
    version: "0.2.45",
    date: "2026-10-31",
    items: [
      {
        icon: "solar:shield-check-bold-duotone",
        title: "Claude through your own Claude Code",
        body: "Claude models now run through the official claude command, signed in with your own account. Sinew no longer handles Claude credentials, and you stay signed in.",
      },
      {
        icon: "solar:check-square-bold-duotone",
        title: "Same chat, Claude Code's tools",
        body: "Edits, commands and searches show as usual cards with diffs; approvals, questions and the browser go through Sinew.",
      },
    ],
  },
  {
    version: "0.2.44",
    date: "2026-10-29",
    items: [
      {
        icon: "solar:global-bold-duotone",
        title: "A much better browser agent",
        body: "The agent reads pages as an accessibility tree and acts on element references instead of guessing CSS selectors, clicks with the real mouse, and waits for the page to settle.",
      },
      {
        icon: "solar:bug-bold-duotone",
        title: "Debug your app in the browser",
        body: "Console errors with stack traces pointing at your files, failed network requests with their bodies, and Web Vitals (LCP, CLS, INP).",
      },
      {
        icon: "solar:shield-check-bold-duotone",
        title: "Safer browsing",
        body: "Running JavaScript in pages and uploading files are off by default (Settings → Tools → Browser).",
      },
    ],
  },
  {
    version: "0.2.43",
    date: "2026-10-29",
    items: [
      {
        icon: "solar:widget-bold-duotone",
        title: "Snaps like any Windows app",
        body: "Windows + arrow now docks Sinew to half the screen.",
      },
      {
        icon: "solar:settings-bold-duotone",
        title: "Settings inside the app",
        body: "Settings open as a window within Sinew instead of a separate one.",
      },
      {
        icon: "solar:speedometer-middle-bold-duotone",
        title: "OpenCode Go limits",
        body: "Rolling, weekly and monthly usage of your OpenCode Go plan, next to Claude and ChatGPT.",
      },
    ],
  },
  {
    version: "0.2.42",
    date: "2026-10-28",
    items: [
      {
        icon: "solar:wallet-money-bold-duotone",
        title: "Usage and plan limits",
        body: "Tokens and cost per conversation, live Claude and ChatGPT limits in a pill next to the composer, and Settings → Usage.",
      },
      {
        icon: "solar:branching-paths-up-bold-duotone",
        title: "Fork a conversation",
        body: "Hover one of your messages to continue from there in a new conversation; the original stays intact.",
      },
      {
        icon: "solar:notebook-bold-duotone",
        title: "Persistent memory",
        body: "The agent remembers your preferences and project decisions across conversations. Edit your rules for every project from this screen.",
      },
      {
        icon: "solar:shield-warning-bold-duotone",
        title: "Permissions",
        body: "Machine-wiping commands are blocked, and the agent can ask before risky ones.",
      },
      {
        icon: "solar:command-bold-duotone",
        title: "Slash commands and diagnostics",
        body: "Type / for commands, @ for MCP servers; language-server errors are checked after every edit.",
      },
    ],
  },
  {
    version: "0.2.41",
    date: "2026-10-27",
    items: [
      {
        icon: "solar:cpu-bolt-bold-duotone",
        title: "Your models, discovered",
        body: "Each connected account lists the models it can use, so new ones show up without an update.",
      },
    ],
  },
  {
    version: "0.2.39",
    date: "2026-09-22",
    items: [
      {
        icon: "solar:stars-bold-duotone",
        title: "Claude Opus 5.5, GPT-6 Sol and Luna",
        body: "The latest Claude and OpenAI models.",
      },
    ],
  },
  {
    version: "0.2.34",
    date: "2026-09-16",
    items: [
      {
        icon: "solar:server-bold-duotone",
        title: "Windows MCP servers in WSL",
        body: "Native Windows .exe MCP servers run as is in WSL workspaces.",
      },
    ],
  },
  {
    version: "0.2.31",
    date: "2026-09-12",
    items: [
      {
        icon: "solar:gallery-add-bold-duotone",
        title: "Paste images into files",
        body: "Ctrl+V an image in the editor saves it next to the file and inserts the link.",
      },
    ],
  },
];

/// `0.2.43` < `0.2.44`.
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/// The entries up to the running version, newest first.
export function releasedEntries(appVersion: string | null): ChangelogEntry[] {
  if (!appVersion) return CHANGELOG;
  return CHANGELOG.filter((entry) => compareVersions(entry.version, appVersion) <= 0);
}

/// "Oct 28".
export function releaseDate(iso: string): string {
  const date = new Date(`${iso}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}
