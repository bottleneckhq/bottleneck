import { useEffect, useState } from "react";

import { api } from "../api";
import { errorMessage } from "../board/task-display";

const identity = { scope: "app", projectId: null, key: "ui.toastDurationSeconds" } as const;
const defaultDuration = 5;
export const minToastDuration = 1;
export const maxToastDuration = 60;

export function validToastDuration(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= minToastDuration &&
    value <= maxToastDuration
  );
}

export function useToastDuration() {
  const [seconds, setSeconds] = useState(defaultDuration);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api
      .call("settings.get", identity)
      .then(({ setting }) => {
        if (active && validToastDuration(setting?.value)) setSeconds(setting.value);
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
  }, []);

  async function save(value: number) {
    if (loading || saving || !validToastDuration(value)) return;
    setSaving(true);
    setError(null);
    try {
      await api.call("settings.update", { ...identity, value });
      setSeconds(value);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  return { seconds, loading, saving, error, save };
}

export type ToastDurationState = ReturnType<typeof useToastDuration>;
