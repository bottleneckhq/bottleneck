import { useCallback, useEffect, useRef, useState } from "react";

import {
  shellPaneKinds,
  sortPaneEntries,
  type ModCatalog,
  type ModSettingsRequest,
  type PaneEntry,
} from "../../../contract/mod/index";
import type { ModPackage } from "../../../contract/mod/package";

const emptyCatalog: ModCatalog = {
  pages: [],
  shellPanes: shellPaneKinds.map((kind) => ({ kind, inNewPanes: true })),
  order: [],
  sdk: "",
  errors: [],
};

export function useMods() {
  const [catalog, setCatalog] = useState(emptyCatalog);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const writing = useRef(false);
  const refresh = useCallback(async () => {
    const current = ++request.current;
    try {
      if (typeof window.bottleneck.listMods !== "function")
        throw new Error("Rebuild with Cmd/Ctrl+Shift+B after tasks finish to enable mods.");
      const next = await window.bottleneck.listMods();
      if (current === request.current)
        setCatalog((previous) => ({
          // The interface hot-reloads before the main process, which may not send every field yet.
          ...emptyCatalog,
          ...next,
          pages: next.pages.map((page) => {
            const old = previous.pages.find((item) => item.manifest.id === page.manifest.id);
            return old && JSON.stringify(old) === JSON.stringify(page) ? old : page;
          }),
        }));
    } catch (error) {
      if (current === request.current)
        setCatalog((previous) => ({
          ...previous,
          errors: [error instanceof Error ? error.message : "Could not load mods"],
        }));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const unsubscribe = window.bottleneck.onModsChanged?.(() => {
      void refresh();
    });
    return () => {
      request.current++;
      unsubscribe?.();
    };
  }, [refresh]);

  function configure(request: ModSettingsRequest) {
    if (typeof window.bottleneck.configureMods !== "function")
      throw new Error("Rebuild with Cmd/Ctrl+Shift+B after tasks finish to configure mods.");
    return window.bottleneck.configureMods(request);
  }
  async function setEnabled(id: string, enabled: boolean, terminal: boolean) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    try {
      await configure({ action: "enable", modId: id, enabled, terminal });
    } finally {
      await refresh();
      writing.current = false;
      setBusy(false);
    }
  }
  async function setInNewPanes(id: string, shown: boolean) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    try {
      await configure({ action: "newPanes", modId: id, shown });
    } finally {
      await refresh();
      writing.current = false;
      setBusy(false);
    }
  }
  /** Saves the order of mods and built-in panes in settings and the Workspace pane menu. */
  async function reorder(ids: string[]) {
    setCatalog((previous) => ({
      ...previous,
      pages: sortPaneEntries(previous.pages, ids),
      order: ids,
    }));
    try {
      await configure({ action: "reorder", ids });
    } finally {
      await refresh();
    }
  }
  async function save(mod: ModPackage, replace: boolean) {
    if (writing.current) throw new Error("Wait for the current mod change to finish.");
    writing.current = true;
    setBusy(true);
    try {
      if (typeof window.bottleneck.saveMod !== "function")
        throw new Error(
          "Rebuild with Cmd/Ctrl+Shift+B after tasks finish to install and edit mods.",
        );
      await window.bottleneck.saveMod(mod, replace);
      await refresh();
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  async function deleteMod(id: string) {
    if (writing.current) throw new Error("Wait for the current mod change to finish.");
    writing.current = true;
    setBusy(true);
    try {
      if (typeof window.bottleneck.deleteMod !== "function")
        throw new Error("Rebuild with Cmd/Ctrl+Shift+B after tasks finish to delete mods.");
      await window.bottleneck.deleteMod(id);
    } finally {
      await refresh();
      writing.current = false;
      setBusy(false);
    }
  }
  return {
    ...catalog,
    /** Every mod and built-in pane, in the user's order. */
    paneEntries: sortPaneEntries<PaneEntry>(
      [...catalog.pages, ...catalog.shellPanes],
      catalog.order,
    ),
    loading,
    busy,
    refresh,
    setEnabled,
    setInNewPanes,
    reorder,
    save,
    delete: deleteMod,
  };
}
export type ModsState = ReturnType<typeof useMods>;
