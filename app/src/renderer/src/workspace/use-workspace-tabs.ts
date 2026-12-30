import { useEffect, useState } from "react";
import { z } from "zod";

import { api } from "../api";
import { errorMessage } from "../board/task-display";
import {
  positionPanes,
  readLayout,
  tabLayoutSetting,
  taskLayoutSetting,
  taskTabLayout,
  type Layout,
} from "./layout";

const tabsSetting = { scope: "app", projectId: null, key: "ui.workspaceTabs" } as const;
/** The single Workspace page's layout, from before the navbar had workspace tabs. */
const pageLayoutSetting = { scope: "app", projectId: null, key: "ui.workspaceLayout" } as const;

/** `number` names the tab until it is renamed. It stays the same when other tabs close. */
const tabSchema = z.object({
  id: z.string().min(1),
  number: z.number().int().positive(),
  name: z.exactOptional(z.string()),
});
export type WorkspaceTab = z.infer<typeof tabSchema>;
const tabsSchema = z.object({ tabs: z.array(tabSchema) });

/** Add a tab at the end, numbered after the others so the numbers rise from left to right. */
export function addTab(tabs: readonly WorkspaceTab[], id: string): WorkspaceTab[] {
  return [...tabs, { id, number: (tabs.at(-1)?.number ?? 0) + 1 }];
}

export function tabName({ name, number }: Pick<WorkspaceTab, "name" | "number">): string {
  return name || `Workspace ${number}`;
}

/** Name a tab. A blank name, or the tab's numbered one, goes back to the numbered name. */
export function renameTab(
  tabs: readonly WorkspaceTab[],
  id: string,
  value: string,
): WorkspaceTab[] {
  const name = value.trim();
  return tabs.map((tab) => {
    if (tab.id !== id) return tab;
    const numbered = { id, number: tab.number };
    return !name || name === tabName(numbered) ? numbered : { ...numbered, name };
  });
}

/** The saved tabs. The first time, an arranged Workspace page becomes the first tab. */
export async function loadTabs(): Promise<WorkspaceTab[]> {
  const { setting: saved } = await api.call("settings.get", tabsSetting);
  if (saved) return tabsSchema.safeParse(saved.value).data?.tabs ?? [];
  const { setting: page } = await api.call("settings.get", pageLayoutSetting);
  const layout = readLayout(page?.value);
  if (!layout || !positionPanes(layout).some(({ content }) => content)) return [];
  // A fixed ID, so repeating an interrupted move doesn't add a second tab.
  const tabs = addTab([], "first");
  await api.call("settings.update", { ...tabLayoutSetting("first"), value: layout });
  await api.call("settings.update", { ...tabsSetting, value: { tabs } });
  return tabs;
}

/** What a new tab opened on a task shows: the task's workspace as saved. */
export async function loadTaskTabLayout(taskId: string): Promise<Layout> {
  const { setting } = await api.call("settings.get", taskLayoutSetting(taskId));
  return taskTabLayout(readLayout(setting?.value), taskId, window.crypto.randomUUID());
}

/** The navbar's workspace tabs, or null until they load. */
export function useWorkspaceTabs(onError: (message: string) => void) {
  const [tabs, setTabs] = useState<WorkspaceTab[] | null>(null);
  const report = (reason: unknown) => onError(errorMessage(reason));

  useEffect(() => {
    let current = true;
    loadTabs().then(
      (loaded) => {
        if (current) setTabs(loaded);
      },
      (reason: unknown) => {
        if (current) report(reason);
      },
    );
    return () => {
      current = false;
    };
  }, []);

  function save(next: WorkspaceTab[]) {
    setTabs(next);
    void api.call("settings.update", { ...tabsSetting, value: { tabs: next } }).catch(report);
  }

  return {
    tabs,
    /** Add a blank workspace and return its ID, or null while the saved tabs are loading. */
    add(): string | null {
      if (!tabs) return null;
      const id = window.crypto.randomUUID();
      save(addTab(tabs, id));
      return id;
    },
    async addWithLayout(name: string, layout: Layout): Promise<string | null> {
      if (!tabs) return null;
      const id = window.crypto.randomUUID();
      // Save before revealing the tab so its first read sees the requested pane.
      await api.call("settings.update", { ...tabLayoutSetting(id), value: layout });
      save(renameTab(addTab(tabs, id), id, name));
      return id;
    },
    rename(id: string, name: string) {
      if (tabs) save(renameTab(tabs, id, name));
    },
    remove(id: string) {
      if (!tabs) return;
      save(tabs.filter((tab) => tab.id !== id));
      void api.call("settings.update", { ...tabLayoutSetting(id), value: null }).catch(report);
    },
  };
}
