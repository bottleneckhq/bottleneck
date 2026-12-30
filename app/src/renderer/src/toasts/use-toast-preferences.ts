import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "../api";
import { errorMessage } from "../board/task-display";
import type { ToastKind } from "./task-toasts";

/** Stores what is turned off, so a new kind of toast starts on. */
const identity = { scope: "app", projectId: null, key: "ui.disabledToasts" } as const;

export function useToastPreferences() {
  const [disabled, setDisabled] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Toasts can be published by callbacks made before the last change.
  const latest = useRef(disabled);

  const apply = useCallback((next: string[]) => {
    latest.current = next;
    setDisabled(next);
  }, []);

  useEffect(() => {
    let active = true;
    void api
      .call("settings.get", identity)
      .then(({ setting }) => {
        const value = setting?.value;
        if (active && Array.isArray(value))
          apply(value.filter((item): item is string => typeof item === "string"));
      })
      .catch((reason) => {
        if (active) setError(errorMessage(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apply]);

  const shows = useCallback((kind: ToastKind) => !latest.current.includes(kind), []);

  function toggle(kind: ToastKind, shown: boolean) {
    const others = latest.current.filter((item) => item !== kind);
    apply(shown ? others : [...others, kind]);
  }

  async function setShown(kind: ToastKind, shown: boolean) {
    toggle(kind, shown);
    setError(null);
    try {
      await api.call("settings.update", { ...identity, value: latest.current });
    } catch (reason) {
      // Undo only this switch, keeping any others changed since.
      toggle(kind, !shown);
      setError(errorMessage(reason));
    }
  }

  return { disabled, loading, error, shows, setShown };
}

export type ToastPreferencesState = ReturnType<typeof useToastPreferences>;
