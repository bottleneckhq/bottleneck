import { agentProviders, type AgentProvider, type Project } from "#schema";
import { effortAfterModelChange, selectedModel, type AgentCatalog } from "./agent-catalog";
import type { ComposerDraft } from "./composer-draft";
import type { AgentDefaults } from "./preferences";
import {
  initialVisibility,
  providerVisible,
  modelVisible,
  type AgentVisibility,
} from "./agent-visibility";
import { providerLabels } from "./task-display";

export interface PromptQuery {
  trigger: "@" | "#" | "/";
  start: number;
  end: number;
  query: string;
}

interface PromptChoice {
  id: string;
  label: string;
  detail: string;
  value: string;
  disabledReason?: string | undefined;
}

type SettingOption = PromptChoice & {
  kind: "project" | "agent" | "model" | "effort";
  provider?: AgentProvider;
};

export interface PromptCommand {
  name: string;
  detail: string;
  apply: (draft: ComposerDraft) => ComposerDraft;
  /** Where to leave the cursor, when the command changes the text. */
  caret?: number;
  /** Opens a control after the command leaves the prompt. */
  open?: () => void;
}

export function toggleWorktreeCommand(enabled: boolean): PromptCommand {
  return {
    name: "worktree",
    detail: enabled ? "Turn off worktree" : "Turn on worktree",
    apply: (draft) => ({
      ...draft,
      worktree: { projectId: draft.projectId, enabled: !enabled },
    }),
  };
}

/** Opens the epic picker, which returns focus to the prompt when it closes. */
export function epicCommand(open: () => void): PromptCommand {
  return { name: "epic", detail: "Choose or create an epic", apply: (draft) => draft, open };
}

/** Compacts the task's agent session; the caller supplies the action. */
export const compactCommand: PromptCommand = {
  name: "compact",
  detail: "Compact the agent's context",
  apply: (draft) => draft,
};

/** Splits the task's work into draft tasks; the caller supplies the action. */
export const delegateCommand: PromptCommand = {
  name: "delegate",
  detail: "Split the work into draft tasks",
  apply: (draft) => draft,
};

/** Starts a side question with whatever is already typed. Sending it opens the side panel. */
export const sideQuestionCommand: PromptCommand = {
  name: "btw",
  detail: "Ask a side question",
  apply: (draft) => ({ ...draft, body: `/btw ${draft.body.trimStart()}` }),
  caret: "/btw ".length,
};

export type PromptOption =
  SettingOption | (PromptChoice & { kind: "command"; command: PromptCommand });

export type PromptCatalogs = Partial<Record<AgentProvider, AgentCatalog>>;

export interface PromptRules {
  projectLocked?: string | undefined;
  /** Only the current agent's models can be picked. */
  agentLocked?: string | undefined;
  /** The agents a started task can use. Any agent can start one. */
  movableTo?: readonly AgentProvider[] | undefined;
  modelLocked?: string | undefined;
  effortLocked?: string | undefined;
  inheritDefaults?: boolean;
  commands?: readonly PromptCommand[];
}

export function promptQuery(
  body: string,
  start: number,
  end = start,
  allowCommands = false,
): PromptQuery | null {
  if (start !== end) return null;
  const before = body.slice(0, start);
  if (allowCommands) {
    // A slash command is a standalone word, so slashes inside paths and URLs stay text.
    const slash = /(?:^|\s)\/([a-z\d-]*)$/i.exec(before);
    if (slash) {
      const rest = /^[a-z\d-]*(?=\s|$)/i.exec(body.slice(start));
      if (rest) {
        const query = slash[1]!;
        return {
          trigger: "/",
          start: start - query.length - 1,
          end: start + rest[0].length,
          query: query + rest[0],
        };
      }
    }
  }
  // No space is needed before @ or #.
  const match = /(@([^@#\n]*)|#([^\s@#]*))$/.exec(before);
  if (!match) return null;
  const token = match[1]!;
  return {
    trigger: token[0] as PromptQuery["trigger"],
    start: start - token.length,
    end: start,
    query: token.slice(1),
  };
}

export function promptOptions(
  query: PromptQuery,
  projects: Project[],
  draft: ComposerDraft,
  defaults: AgentDefaults,
  catalogs: PromptCatalogs,
  rules: PromptRules = {},
  visibility: AgentVisibility = initialVisibility,
): PromptOption[] {
  const search = query.query.trim().toLowerCase();
  if (query.trigger === "/") {
    return (rules.commands ?? [])
      .filter((command) => command.name.startsWith(search))
      .map((command) => ({
        id: `command:${command.name}`,
        kind: "command",
        label: `/${command.name}`,
        detail: command.detail,
        value: command.name,
        command,
      }));
  }
  if (query.trigger === "@") {
    return projects
      .filter((project) => project.name.toLowerCase().includes(search))
      .map((project) => ({
        id: `project:${project.id}`,
        kind: "project",
        label: project.name,
        detail: "Project",
        value: project.id,
        disabledReason: rules.projectLocked,
      }));
  }
  const provider = (draft.provider || defaults.provider) as AgentProvider;
  const cannotMove = (agent: AgentProvider) =>
    rules.movableTo && !rules.movableTo.includes(agent)
      ? `${providerLabels[agent]} can only run new tasks.`
      : undefined;
  const options: SettingOption[] = agentProviders
    .filter((agent) => providerVisible(visibility, agent))
    .map((agent) => ({
      id: `agent:${agent}`,
      kind: "agent",
      label: providerLabels[agent],
      detail: "Agent",
      value: agent,
      provider: agent,
      disabledReason: rules.agentLocked ?? rules.modelLocked ?? cannotMove(agent),
    }));
  for (const agent of agentProviders) {
    for (const model of catalogs[agent]?.models ?? []) {
      if (!modelVisible(visibility, agent, model.id)) continue;
      options.push({
        id: `model:${agent}:${model.id}`,
        kind: "model",
        label: model.label,
        detail: `Model · ${providerLabels[agent]}`,
        value: model.id,
        provider: agent,
        disabledReason:
          (agent === provider ? undefined : rules.agentLocked) ??
          rules.modelLocked ??
          cannotMove(agent),
      });
    }
  }
  const inheritedModel =
    rules.inheritDefaults !== false && provider === defaults.provider ? defaults.model : null;
  const model = selectedModel(catalogs[provider], draft.model || inheritedModel);
  for (const effort of model?.supportedEfforts ?? []) {
    options.push({
      id: `effort:${effort}`,
      kind: "effort",
      label: effort,
      detail: "Effort",
      value: effort,
      disabledReason: rules.effortLocked,
    });
  }
  if (["agent", "model", "effort"].includes(search)) {
    return options.filter(
      (option) => option.kind === search && (search !== "model" || option.provider === provider),
    );
  }
  // Rank exact, then prefix, then substring matches so #high picks high over xhigh.
  const rank = (option: PromptOption) => {
    const texts = [option.label, option.value, option.kind].map((text) => text.toLowerCase());
    if (texts.includes(search)) return 0;
    if (texts.some((text) => text.startsWith(search))) return 1;
    return texts.some((text) => text.includes(search)) ? 2 : -1;
  };
  return options
    .map((option) => ({ option, rank: rank(option) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(({ option }) => option);
}

/** Apply text and settings together so draft recovery always saves a consistent selection. */
export function applyPromptOption(
  draft: ComposerDraft,
  query: PromptQuery,
  option: PromptOption,
  defaults: AgentDefaults,
  catalogs: PromptCatalogs,
): ComposerDraft {
  if (option.disabledReason) return draft;
  const next = { ...draft, body: draft.body.slice(0, query.start) + draft.body.slice(query.end) };
  if (option.kind === "command") return option.command.apply(next);
  if (option.kind === "project") return { ...next, projectId: option.value };
  if (option.kind === "effort") return { ...next, effortLevel: option.value };
  const provider = option.provider!;
  const changedProvider = provider !== (draft.provider || defaults.provider);
  if (option.kind === "agent") {
    return {
      ...next,
      provider,
      model: changedProvider ? "" : draft.model,
      effortLevel: changedProvider ? "" : draft.effortLevel,
    };
  }
  return {
    ...next,
    provider,
    model: option.value,
    effortLevel: effortAfterModelChange(
      catalogs[provider],
      option.value,
      changedProvider ? "" : draft.effortLevel,
    ),
  };
}
