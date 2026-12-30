import {
  initialVisibility,
  providerVisible,
  modelVisible,
  type AgentVisibility,
} from "./agent-visibility";
import type { AgentProvider } from "#schema";

import { selectDefaultProvider, type AgentDefaults } from "./preferences";
import { effortAfterModelChange, selectedModel, type AgentCatalog } from "./agent-catalog";

/** Providers the A shortcut cycles through. */
export const cycledProviders: readonly AgentProvider[] = [
  "claude",
  "codex",
  "grok",
  "antigravity",
  "opencode",
];

function cycleIndex(index: number, length: number, step: -1 | 1): number {
  if (index === -1) return step === 1 ? 0 : length - 1;
  return (index + step + length) % length;
}

/** Restore the next agent's saved model and effort. */
export function nextProvider(
  defaults: AgentDefaults,
  visibility: AgentVisibility = initialVisibility,
  step: -1 | 1 = 1,
): AgentDefaults {
  let index = cycledProviders.indexOf(defaults.provider);
  for (let checked = 0; checked < cycledProviders.length; checked++) {
    index = cycleIndex(index, cycledProviders.length, step);
    const provider = cycledProviders[index]!;
    if (!providerVisible(visibility, provider)) continue;
    const next = selectDefaultProvider(defaults, provider);
    return next.model && !modelVisible(visibility, provider, next.model)
      ? { ...next, model: null, effortLevel: null }
      : next;
  }
  return defaults;
}

/** True for Cmd (macOS) or Ctrl (elsewhere) without Alt. */
export function hasCommand(event: KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey;
}

/** True for a key pressed with no Cmd, Ctrl, or Alt. Shift is allowed so "?" works. */
export function isPlain(event: KeyboardEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.altKey;
}

/** -1 or 1 for Cmd+Shift+[ or ], by physical key so Shift's "{" and "}" and other layouts work. */
export function pageStep(event: KeyboardEvent): -1 | 1 | null {
  return event.shiftKey ? bracketStep(event) : null;
}

/** -1 or 1 for Cmd+[ or ], by physical key so other layouts work. */
export function paneStep(event: KeyboardEvent): -1 | 1 | null {
  return event.shiftKey ? null : bracketStep(event);
}

function bracketStep(event: KeyboardEvent): -1 | 1 | null {
  if (!hasCommand(event)) return null;
  if (event.code === "BracketLeft") return -1;
  if (event.code === "BracketRight") return 1;
  return null;
}

/** 1 through 9 for Cmd/Ctrl+1 to 9, by physical key so layouts that shift digits work. */
export function pageNumber(event: KeyboardEvent): number | null {
  if (!hasCommand(event) || event.shiftKey) return null;
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
  return digit ? Number(digit) : null;
}

/** The page for Cmd/Ctrl+number in navbar order. Like browser tabs, 9 is always the last. */
export function numberedPage(pages: readonly string[], number: number): string | undefined {
  return number === 9 ? pages.at(-1) : pages[number - 1];
}

/** The page or pane beside the current one in order, wrapping at either end. */
export function adjacentPage(pages: readonly string[], current: string, step: -1 | 1): string {
  const index = pages.indexOf(current);
  return pages[(index + step + pages.length) % pages.length] ?? current;
}

export function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest("input, textarea, select") !== null)
  );
}

/** True for I outside text fields, which moves focus to the task's prompt or reply. */
export function isFocusInput(event: KeyboardEvent): boolean {
  return (
    event.key.toLowerCase() === "i" &&
    isPlain(event) &&
    !event.shiftKey &&
    !isEditable(event.target)
  );
}

export function dialogOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}

export interface ShortcutSection {
  title: string;
  /** Listed only while the experimental journal is on. */
  journal?: true;
  shortcuts: { keys: string[]; description: string; journal?: true }[];
}

export const shortcutSections: ShortcutSection[] = [
  {
    title: "Global",
    shortcuts: [
      { keys: ["A"], description: "Cycle the default agent" },
      { keys: ["⇧", "A"], description: "Cycle the default agent backward" },
      { keys: ["M"], description: "Cycle the default model for the current agent" },
      { keys: ["⇧", "M"], description: "Cycle the default model backward" },
      { keys: ["E"], description: "Cycle the default effort for the current agent" },
      { keys: ["⇧", "E"], description: "Cycle the default effort backward" },
      { keys: ["⌘", "J"], description: "Add a note to your journal", journal: true },
      { keys: ["⌘", "K"], description: "Search tasks" },
      { keys: ["⌘", "N"], description: "Create a new task" },
      { keys: ["⌘", "P"], description: "Create a new project" },
      { keys: ["⌘", "T"], description: "Open a new workspace" },
      { keys: ["⌘", "U"], description: "Show usage details" },
      { keys: ["⌘", "1"], description: "Show the board" },
      { keys: ["⌘", "2–8"], description: "Show that workspace, counting from the board" },
      { keys: ["⌘", "9"], description: "Show the last workspace" },
      { keys: ["⌘", "⇧", "["], description: "Show the previous tab" },
      { keys: ["⌘", "⇧", "]"], description: "Show the next tab" },
      {
        keys: ["⌘", "W"],
        description: "Close the focused workspace, detail, or pane",
      },
      { keys: ["⌘", ","], description: "Open settings" },
      { keys: ["⌘", "B"], description: "Open or close Bot" },
      { keys: ["⌘", "⇧", "B"], description: "Rebuild and restart while idle (development)" },
      { keys: ["Esc"], description: "Close task or project detail" },
      { keys: ["?"], description: "Show keybinds" },
    ],
  },
  {
    title: "Board",
    shortcuts: [
      { keys: ["P"], description: "Filter by project" },
      { keys: ["Backspace"], description: "Highlight All projects when project search is empty" },
      { keys: ["Esc"], description: "Dismiss the project picker" },
    ],
  },
  {
    title: "Workspace",
    shortcuts: [
      { keys: ["⌘", "["], description: "Focus the previous pane" },
      { keys: ["⌘", "]"], description: "Focus the next pane" },
      { keys: ["⌘", "D"], description: "Split the focused pane to the right" },
      { keys: ["⌘", "⇧", "D"], description: "Split the focused pane down" },
      {
        keys: ["⌘", "W"],
        description: "Close the focused pane, or the workspace with its last pane",
      },
    ],
  },
  {
    title: "Task entry",
    shortcuts: [
      { keys: ["⇧", "Tab"], description: "Cycle native permission modes in the focused prompt" },
      { keys: ["@"], description: "Choose a project from the prompt" },
      { keys: ["#"], description: "Choose an agent, model, or effort from the prompt" },
      { keys: ["/worktree"], description: "Toggle the worktree in the New task prompt" },
      { keys: ["⌘", "↵"], description: "Queue the task" },
      { keys: ["⌘", "S"], description: "Save the task as a draft" },
      { keys: ["Esc"], description: "Close the new task dialog" },
    ],
  },
  {
    title: "Task detail",
    shortcuts: [
      { keys: ["I"], description: "Focus the task's prompt or reply" },
      { keys: ["⇧", "Tab"], description: "Cycle the task's native permission modes" },
      {
        keys: ["⌘", "↵"],
        description: "Queue a draft, send a reply, or retry a task that needs input",
      },
      { keys: ["⌘", "S"], description: "Save changes and leave the task workspace" },
      { keys: ["/compact"], description: "Compact the agent's context from the reply" },
      { keys: ["/delegate"], description: "Split the work into draft tasks from the reply" },
      { keys: ["⌘", "⇧", "↵"], description: "Press the task's main button, such as Merge or Done" },
      { keys: ["Esc"], description: "Leave the task workspace" },
    ],
  },
  {
    title: "Journal note",
    journal: true,
    shortcuts: [
      { keys: ["⌘", "↵"], description: "Save the note" },
      { keys: ["↵"], description: "Add a line" },
      { keys: ["Esc"], description: "Discard the note" },
      { keys: ["⌘", "J"], description: "Open the journal until you leave it or press Esc" },
    ],
  },
  {
    title: "Search",
    shortcuts: [
      { keys: ["↓"], description: "Highlight the next matching task" },
      { keys: ["↑"], description: "Highlight the previous matching task" },
      { keys: ["↵"], description: "Open the highlighted task" },
      { keys: ["⌘", "↵"], description: "Open the highlighted task in a new tab" },
      { keys: ["Esc"], description: "Close search" },
    ],
  },
];

/** The keybinds to list, without the journal's unless it is on. */
export function listedShortcuts(journal: boolean): ShortcutSection[] {
  if (journal) return shortcutSections;
  return shortcutSections
    .filter((section) => !section.journal)
    .map((section) => ({
      ...section,
      shortcuts: section.shortcuts.filter((shortcut) => !shortcut.journal),
    }));
}

/** Cycle visible catalog models without changing the selected provider. */
export function nextCatalogModel(
  defaults: AgentDefaults,
  catalog: AgentCatalog | undefined,
  visibility: AgentVisibility = initialVisibility,
  step: -1 | 1 = 1,
): AgentDefaults | null {
  const options = catalog?.models.filter((model) =>
    modelVisible(visibility, defaults.provider, model.id),
  );
  if (!options?.length) return null;
  const current = selectedModel(catalog, defaults.model);
  const index = options.findIndex((model) => model.id === current?.id);
  const model = options[cycleIndex(index, options.length, step)]!.id;
  return {
    ...defaults,
    model,
    effortLevel: effortAfterModelChange(catalog, model, defaults.effortLevel ?? "") || null,
  };
}

/** Cycle only capabilities returned by the agent, preserving their advertised order. */
export function nextCatalogEffort(
  defaults: AgentDefaults,
  model: { supportedEfforts: string[]; defaultEffort: string | null } | undefined,
  step: -1 | 1 = 1,
): AgentDefaults | null {
  const options = model?.supportedEfforts ?? [];
  if (!options.length) return null;
  const index = options.indexOf(defaults.effortLevel ?? model?.defaultEffort ?? "");
  return { ...defaults, effortLevel: options[cycleIndex(index, options.length, step)] ?? null };
}
