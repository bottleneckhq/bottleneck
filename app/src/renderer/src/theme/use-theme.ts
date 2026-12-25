import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "../api";
import { applyTheme, defaultThemeId, findTheme, readThemeId, themeKey } from "./themes";

const identity = { scope: "app", projectId: null, key: themeKey } as const;

/** Loads the saved theme, applies it to the document, and saves changes as an app setting. */
export function useTheme() {
  const [themeId, setThemeId] = useState(defaultThemeId);
  const saved = useRef<unknown>(null);
  const changed = useRef(false);

  useEffect(() => {
    let mounted = true;
    void api
      .call("settings.get", identity)
      .then(({ setting }) => {
        saved.current = setting?.value ?? null;
        // A choice made while loading wins over the stored one.
        if (mounted && !changed.current) setThemeId(readThemeId(saved.current));
      })
      .catch(() => {
        // Keep the default theme; the board reports API failures.
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => applyTheme(findTheme(themeId)), [themeId]);

  const chooseTheme = useCallback(async (id: string) => {
    changed.current = true;
    setThemeId(id);
    // Preserve fields written by newer clients when changing just the theme.
    const previous = saved.current;
    const extra =
      previous !== null && typeof previous === "object" && !Array.isArray(previous) ? previous : {};
    const { setting } = await api.call("settings.update", {
      ...identity,
      value: { ...extra, id },
    });
    saved.current = setting.value;
  }, []);

  return { themeId, chooseTheme };
}
export type ThemeState = ReturnType<typeof useTheme>;
