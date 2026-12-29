import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api } from "../api";
import {
  applyTheme,
  findColorScheme,
  findInterfaceStyle,
  readAppearance,
  resolveTheme,
  themeKey,
} from "./themes";

const identity = { scope: "app", projectId: null, key: themeKey } as const;
type Appearance = ReturnType<typeof readAppearance>;

/** Load and save the two appearance choices together in the existing app setting. */
export function useTheme() {
  const [appearance, setAppearance] = useState(() => readAppearance(null));
  const [ready, setReady] = useState(false);
  const current = useRef(appearance);
  const saved = useRef<unknown>(null);
  const writes = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let mounted = true;
    void api
      .call("settings.get", identity)
      .then(({ setting }) => {
        if (!mounted) return;
        saved.current = setting?.value ?? null;
        current.current = readAppearance(saved.current);
        setAppearance(current.current);
      })
      .catch(() => {
        // Keep the default appearance if settings cannot be loaded.
      })
      .finally(() => {
        if (mounted) setReady(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const { id, styleId } = appearance;
  const interfaceStyle = findInterfaceStyle(styleId);
  const resolved = useMemo(
    () => resolveTheme(findColorScheme(id), interfaceStyle),
    [id, interfaceStyle],
  );
  useEffect(() => applyTheme(resolved, id), [resolved, id]);

  const chooseAppearance = useCallback((change: Partial<Appearance>) => {
    const next = { ...current.current, ...change };
    current.current = next;
    setAppearance(next);

    // Serialize full snapshots so rapid changes to either control preserve both selections.
    const write = writes.current.then(async () => {
      const previous = saved.current;
      const extra =
        previous !== null && typeof previous === "object" && !Array.isArray(previous)
          ? previous
          : {};
      const { setting } = await api.call("settings.update", {
        ...identity,
        value: { ...extra, ...next },
      });
      saved.current = setting.value;
    });
    writes.current = write.catch(() => {});
    return write.catch((error: unknown) => {
      if (current.current === next) throw error;
    });
  }, []);

  return { appearance, interfaceStyle, resolved, ready, chooseAppearance };
}
export type ThemeState = ReturnType<typeof useTheme>;
