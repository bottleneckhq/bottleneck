import type { ModPage } from "../../../contract/mod/index";
import type { PaneContent } from "./layout";

type PaneOption = {
  key: string;
  title: string;
  /** The SVG from a mod's manifest. */
  icon?: string | undefined;
  content: Exclude<PaneContent, { kind: "task" }> | { kind: "task" };
};

export function paneOptions(
  pages: readonly ModPage[],
  query = "",
  /** The pane's current mod, offered even when new panes don't list it. */
  currentModId?: string | null,
): PaneOption[] {
  const options: PaneOption[] = [
    ...pages
      .filter((page) => page.enabled && (page.inNewPanes || page.manifest.id === currentModId))
      .map(({ manifest }) => ({
        key: `mod:${manifest.id}`,
        title: manifest.page.title,
        icon: manifest.icon,
        content: { kind: "mod" as const, id: manifest.id },
      })),
    { key: "files", title: "Files", content: { kind: "files" } },
    { key: "browser", title: "Browser", content: { kind: "browser" } },
    { key: "task-list", title: "Task List", content: { kind: "task-list" } },
    { key: "task", title: "Task Detail…", content: { kind: "task" } },
  ];
  const term = query.trim().toLowerCase();
  if (!term) return options;

  // Prefer a title that starts with the typed letters, while still matching partial titles.
  const startsWithTerm = ({ title }: PaneOption) => Number(title.toLowerCase().startsWith(term));
  return options
    .filter(({ title }) => title.toLowerCase().includes(term))
    .sort((a, b) => startsWithTerm(b) - startsWithTerm(a));
}
