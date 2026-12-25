import type { AgentProvider } from "#schema";
import type { ExecutionState } from "#api";

type Mode = ExecutionState["modes"][number];
/** Bottleneck's one cross-provider mode: no sandbox and no permission prompts. */
export const fullAccessMode = "fullAccess";
export const openCodeMode = "openCodeNative";
export const modeSandboxed = (mode: string) => mode !== fullAccessMode && mode !== openCodeMode;
type Definition = readonly [id: string, label: string, description: string];
const planMode: Definition = ["plan", "Plan mode", "Explore and plan with source writes blocked."];
/** Native modes by provider. Custom has none because Bottleneck cannot run it. */
const providerModes: Record<AgentProvider, { url: string; modes: readonly Definition[] }> = {
  claude: {
    url: "https://code.claude.com/docs/en/permissions",
    modes: [
      ["manual", "Manual", "Ask for actions requiring permission under Claude's native rules."],
      [
        "acceptEdits",
        "Accept edits",
        "Approve file edits; other actions follow Claude's permission rules.",
      ],
      planMode,
      [
        "auto",
        "Auto",
        "Claude reviews eligible actions. Account and organization policy may restrict availability.",
      ],
      [
        "bypassPermissions",
        "Bypass permissions",
        "Skip ordinary tool prompts. Bottleneck keeps the sandbox enabled.",
      ],
    ],
  },
  codex: {
    url: "https://developers.openai.com/codex/security",
    modes: [
      [
        "default",
        "Default mode",
        "Work in the workspace sandbox; ask for eligible boundary requests.",
      ],
      ["plan", "Plan mode", "Use Codex planning behavior with a read-only sandbox."],
      [
        "auto_review",
        "Approve for me",
        "Route eligible approvals to Codex's native automatic reviewer.",
      ],
    ],
  },
  grok: {
    url: "https://docs.x.ai/build/features/permissions",
    modes: [
      ["default", "Ask", "Ask for actions not already allowed by Grok's native rules."],
      planMode,
      ["auto", "Auto", "Grok reviews eligible actions. Requires native Auto availability."],
      [
        "bypassPermissions",
        "Always approve",
        "Approve ordinary tools automatically inside the sandbox.",
      ],
    ],
  },
  // agy's Auto creates files outside the project without asking, so it is not offered.
  antigravity: {
    url: "https://antigravity.google/docs/permissions?tab=cli",
    modes: [
      [
        "default",
        "Ask",
        "Ask for edits and commands. Sandboxed commands cannot write to the project or use the network.",
      ],
      [
        "accept-edits",
        "Accept edits",
        "Approve project file edits; ask for commands. Sandboxed commands cannot write to the project or use the network.",
      ],
      ["plan", "Plan mode", "Explore and plan. Bottleneck refuses file edits."],
    ],
  },
  opencode: {
    url: "https://opencode.ai/docs/cli/acp/",
    modes: [
      [
        openCodeMode,
        "OpenCode · No sandbox",
        "Runs as you. OpenCode rules may allow file changes, commands and network access without asking. Bottleneck shows requests OpenCode sends.",
      ],
    ],
  },
  custom: { url: "https://developers.openai.com/codex/security", modes: [] },
};
/** Native identifiers, plus Full Access where supported. */
export function permissionModes(provider: AgentProvider): Mode[] {
  const { url, modes } = providerModes[provider];
  const definitions = [...modes];
  if (definitions.length && provider !== "opencode")
    definitions.push([
      fullAccessMode,
      "Full Access",
      "No sandbox or permission prompts. Can change any file, use the network, and use saved credentials on this computer.",
    ]);
  return definitions.map(([id, label, description]) => ({
    id,
    label,
    description,
    documentationUrl: url,
    available: true,
    unavailableReason: null,
  }));
}
/** App setting mapping each provider to the mode last chosen for one of its tasks. */
export const lastPermissionModesKey = "agent.lastPermissionModes";
/** The provider's last chosen mode from that setting, if it is still a known mode. */
export function lastPermissionMode(value: unknown, provider: AgentProvider): string | null {
  if (provider === "opencode") return null;
  const mode =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)[provider]
      : null;
  return typeof mode === "string" && permissionModes(provider).some((item) => item.id === mode)
    ? mode
    : null;
}
/** The provider's default mode, or its first mode not hidden in Settings → Models. */
export function defaultPermissionMode(provider: AgentProvider, hidden: readonly string[] = []) {
  if (provider === "opencode") return null;
  const preferred = provider === "claude" ? "manual" : "default";
  if (!hidden.includes(preferred)) return preferred;
  return permissionModes(provider).find((mode) => !hidden.includes(mode.id))?.id ?? preferred;
}

export function isModeShortcut(event: {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  repeat: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
}) {
  return (
    event.key === "Tab" &&
    event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.repeat &&
    !event.isComposing &&
    !event.defaultPrevented
  );
}
export function nextPermissionMode(modes: Mode[], current: string | null) {
  const enabled = modes.filter((mode) => mode.available);
  return enabled.length
    ? enabled[(enabled.findIndex((mode) => mode.id === current) + 1) % enabled.length]!.id
    : null;
}
