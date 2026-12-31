import {
  paneEntryId,
  shellPaneId,
  type PaneEntry,
  type ShellPaneKind,
} from "../../../contract/mod/index";
import type { PaneContent } from "./layout";

type PaneOption = {
  /** The mod's or built-in pane's ID. */
  key: string;
  title: string;
  /** The SVG from a mod's manifest. */
  icon?: string | undefined;
  content: Exclude<PaneContent, { kind: "task" }> | { kind: "task" };
};

export const shellPaneTitles: Record<ShellPaneKind, string> = {
  files: "Files",
  browser: "Browser",
  "task-list": "Task List",
  task: "Task Detail",
};

/** The key of the option that shows this content. An epic has none. */
export function paneOptionKey(content: PaneContent | null): string | null {
  if (!content || content.kind === "epic") return null;
  return content.kind === "mod" ? content.id : shellPaneId(content.kind);
}

export function paneOptions(
  entries: readonly PaneEntry[],
  query = "",
  /** The option for the pane's current content, offered even when new panes don't list it. */
  currentKey?: string | null,
): PaneOption[] {
  const options = entries
    .filter(
      (entry) =>
        (!("manifest" in entry) || entry.enabled) &&
        (entry.inNewPanes || paneEntryId(entry) === currentKey),
    )
    .map((entry): PaneOption => {
      const key = paneEntryId(entry);
      if ("manifest" in entry) {
        const { id, icon, page } = entry.manifest;
        return { key, title: page.title, icon, content: { kind: "mod", id } };
      }
      const { kind } = entry;
      // Choosing Task Detail asks for a task first.
      const title = shellPaneTitles[kind] + (kind === "task" ? "…" : "");
      return { key, title, content: { kind } };
    });
  const term = query.trim().toLowerCase();
  if (!term) return options;

  // Prefer a title that starts with the typed letters, while still matching partial titles.
  const startsWithTerm = ({ title }: PaneOption) => Number(title.toLowerCase().startsWith(term));
  return options
    .filter(({ title }) => title.toLowerCase().includes(term))
    .sort((a, b) => startsWithTerm(b) - startsWithTerm(a));
}
