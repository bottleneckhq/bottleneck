import { useEffect, useRef, useState } from "react";

import styles from "../App.module.css";
import { api } from "../api";
import {
  defaultExecutionLimits,
  executionLimitsKey,
  maxExecutionLimit,
  readExecutionLimits,
  validExecutionLimit,
  type ExecutionLimits,
} from "../../../shared/execution";
import { ConversationSettings } from "./ConversationSettings";
import { LinkSettings } from "./LinkSettings";
import { errorMessage } from "./task-display";
import { TerminalFolderSettings } from "./TerminalFolderSettings";
import { TerminalTrackingSettings } from "./TerminalTrackingSettings";
import type { BoardState } from "./use-board";

const identity = { scope: "app", projectId: null, key: executionLimitsKey } as const;

const fields: { key: keyof ExecutionLimits; label: string; description: string }[] = [
  {
    key: "global",
    label: "Running agents",
    description: "The most agents that run at once across all projects. Leave blank for no limit.",
  },
  {
    key: "perProject",
    label: "Agents per project",
    description: "The most agents that run at once in one project.",
  },
];

export function GeneralSettings({ board }: { board: BoardState }) {
  const [limits, setLimits] = useState<ExecutionLimits>(defaultExecutionLimits);
  /** Text being typed, kept separately so clearing a field doesn't snap it back. */
  const [drafts, setDrafts] = useState<Partial<Record<keyof ExecutionLimits, string>>>({});
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useRef<unknown>(null);
  /** Saves run one at a time so quick edits land in order. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    void api
      .call("settings.get", identity)
      .then(({ setting }) => {
        saved.current = setting?.value ?? null;
        if (mounted.current) setLimits(readExecutionLimits(saved.current));
      })
      .catch((reason) => {
        if (mounted.current) setError(errorMessage(reason));
      })
      .finally(() => {
        if (mounted.current) setLoaded(true);
      });
    return () => {
      mounted.current = false;
    };
  }, []);

  function save(key: keyof ExecutionLimits, value: number | null) {
    setError(null);
    setLimits((current) => ({ ...current, [key]: value }));
    queue.current = queue.current.then(async () => {
      // Preserve fields written by newer clients when changing one limit.
      const previous = saved.current;
      const extra =
        previous !== null && typeof previous === "object" && !Array.isArray(previous)
          ? previous
          : {};
      try {
        const { setting } = await api.call("settings.update", {
          ...identity,
          value: { ...extra, ...readExecutionLimits(previous), [key]: value },
        });
        saved.current = setting.value;
      } catch (reason) {
        if (!mounted.current) return;
        setError(errorMessage(reason));
        setLimits(readExecutionLimits(saved.current));
      }
    });
  }

  return (
    <div className={styles.form}>
      <p className={styles.help}>
        Agents beyond these limits wait in Queued until a slot frees up. Changes apply to the next
        agent that starts; running agents keep going.
      </p>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.agentSettingsCard}>
        {fields.map(({ key, label, description }) => (
          <label key={key} className={styles.limitField}>
            <span className={styles.agentModeText}>
              <span>{label}</span>
              <small>{description}</small>
            </span>
            <input
              type="number"
              min={1}
              max={maxExecutionLimit}
              step={1}
              disabled={!loaded}
              placeholder={key === "global" ? "No limit" : undefined}
              value={drafts[key] ?? limits[key] ?? ""}
              onChange={(event) => {
                const text = event.target.value;
                setDrafts((current) => ({ ...current, [key]: text }));
                // Text that isn't a number also reads as blank.
                if (!text && !event.target.validity.badInput) {
                  if (key === "global" && limits.global !== null) save(key, null);
                  return;
                }
                const value = Number(text);
                if (text && validExecutionLimit(value) && value !== limits[key]) save(key, value);
              }}
              onBlur={() =>
                setDrafts((current) => {
                  const next = { ...current };
                  delete next[key];
                  return next;
                })
              }
            />
          </label>
        ))}
      </div>
      <p className={styles.help}>
        Each agent is a separate CLI process, and agents running at once share your subscription’s
        rate limits.
      </p>
      <ConversationSettings board={board} />
      <TerminalTrackingSettings />
      <TerminalFolderSettings />
      <LinkSettings board={board} />
    </div>
  );
}
