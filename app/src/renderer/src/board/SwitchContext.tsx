import type { SwitchContext } from "#api";
import type { AgentProvider } from "#schema";
import { useEffect, useId, useState } from "react";

import {
  readSwitchPreference,
  switchPreferenceKey,
  type SwitchChoice,
  type SwitchOptions,
  type SwitchOptionsRequest,
  type SwitchPreference,
} from "../../../shared/agent-switch";
import styles from "../App.module.css";
import { api } from "../api";
import { providerLabels } from "./task-display";

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 2 });
const dollars = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });

/** What each way of carrying the context over would take, reread as the task changes. */
export function useSwitchOptions(
  target: SwitchOptionsRequest | null,
  updatedAt: number,
): SwitchOptions | null {
  const key = target ? JSON.stringify([target, updatedAt]) : null;
  const [result, setResult] = useState<{ key: string; options: SwitchOptions | null } | null>(null);
  useEffect(() => {
    if (!key) return;
    let latest = 0;
    const [request] = JSON.parse(key) as [SwitchOptionsRequest, number];
    const refresh = () => {
      const current = ++latest;
      void window.bottleneck.switchOptions(request).then(
        (options) => {
          if (latest === current) setResult({ key, options });
        },
        () => {
          if (latest === current) setResult(null);
        },
      );
    };
    refresh();
    // Caches expire while the window is in the background.
    window.addEventListener("focus", refresh);
    return () => {
      latest++;
      window.removeEventListener("focus", refresh);
    };
  }, [key]);
  return result?.key === key ? result.options : null;
}

export function costText({ uncachedTokens, cachedTokens, costUsd }: SwitchChoice): string {
  const size =
    uncachedTokens === null
      ? "Size unknown"
      : `${compact.format(uncachedTokens)} tokens${cachedTokens ? ` + ${compact.format(cachedTokens)} cached` : ""}`;
  if (costUsd === null) return size;
  return `${size} · ${costUsd < 0.01 ? "<$0.01" : dollars.format(costUsd)}`;
}

export function choiceText(
  { context }: SwitchChoice,
  options: SwitchOptions,
  from: AgentProvider,
  to: AgentProvider,
): { label: string; detail: string } {
  if (context === "full")
    return options.earlierSession
      ? {
          label: `Continue ${providerLabels[to]}’s earlier session`,
          detail: "It keeps everything it had and gets the messages it missed.",
        }
      : {
          label: "Keep everything",
          detail:
            "The new model rereads the whole session. It may not see earlier hidden reasoning.",
        };
  if (context === "summary")
    return {
      label: "Summarize first",
      detail: `${providerLabels[from]} writes a handoff note. Tool output and smaller details are left out.`,
    };
  return {
    label: "Recent messages",
    detail: "No extra model call. Tool output and older messages are left out.",
  };
}

interface ChoiceProps {
  options: SwitchOptions | null;
  value: SwitchContext | null;
  from: AgentProvider;
  to: AgentProvider;
  disabled?: boolean;
  onChange: (context: SwitchContext) => void;
}

/** Asks how much context to carry over, in the agent dialog. */
export function SwitchContextFields({ options, value, from, to, disabled, onChange }: ChoiceProps) {
  const name = useId();
  if (!options)
    return (
      <p className={styles.help} role="status">
        Estimating what the switch would cost…
      </p>
    );
  return (
    <fieldset className={styles.switchChoices} disabled={disabled}>
      <legend>Context to carry over</legend>
      {options.choices.map((choice) => {
        const { label, detail } = choiceText(choice, options, from, to);
        return (
          <label key={choice.context}>
            <input
              type="radio"
              name={name}
              value={choice.context}
              checked={choice.context === value}
              onChange={() => onChange(choice.context)}
            />
            <span>
              <span className={styles.switchChoiceTitle}>
                <span>{label}</span>
                <small>{costText(choice)}</small>
              </span>
              <small>{detail}</small>
            </span>
          </label>
        );
      })}
      <p className={styles.help}>
        One-time estimates at API prices. A new session also sends its own instructions and tools.
      </p>
    </fieldset>
  );
}

/** The same choice in one line, above the reply that will make the switch. */
export function SwitchContextLine({
  options,
  value,
  from,
  to,
  model,
  disabled,
  onChange,
}: ChoiceProps & { model: string }) {
  const id = useId();
  const choice = options?.choices.find(({ context }) => context === value);
  return (
    <div className={styles.switchLine}>
      <label htmlFor={id} className={styles.help}>
        Your next message moves this task to {model}.
      </label>
      {options && choice && (
        <>
          <select
            id={id}
            aria-label="Context to carry over"
            disabled={disabled}
            value={choice.context}
            title={choiceText(choice, options, from, to).detail}
            onChange={(event) => {
              const next = options.choices.find(({ context }) => context === event.target.value);
              if (next) onChange(next.context);
            }}
          >
            {options.choices.map((option) => (
              <option key={option.context} value={option.context}>
                {choiceText(option, options, from, to).label}
              </option>
            ))}
          </select>
          <span className={styles.help}>{costText(choice)}</span>
        </>
      )}
    </div>
  );
}

const preferenceSetting = { scope: "app", projectId: null, key: switchPreferenceKey } as const;

/** Chooses which way of carrying context is picked when a task changes model or agent. */
export function SwitchContextSetting({ onError }: { onError: (reason: unknown) => void }) {
  const [value, setValue] = useState<SwitchPreference | null>(null);
  useEffect(() => {
    let cancelled = false;
    void api.call("settings.get", preferenceSetting).then(
      ({ setting }) => {
        if (!cancelled) setValue(readSwitchPreference(setting?.value));
      },
      () => {
        if (!cancelled) setValue("balanced");
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <div className={styles.agentSettingsCard}>
      <label className={styles.limitField}>
        <span className={styles.agentModeText}>
          <span>Switching a started task</span>
          <small>
            What’s picked when a task changes model or agent. You can change it each time. Balanced
            keeps everything while that’s cheap, and asks for a summary while the old cache still
            works. After that, the same agent keeps everything and a new one gets recent messages.
          </small>
        </span>
        <select
          className={styles.agentSearchSelect}
          aria-label="Switching a started task"
          disabled={value === null}
          value={value ?? "balanced"}
          onChange={(event) => {
            const next = readSwitchPreference(event.target.value);
            setValue(next);
            void api
              .call("settings.update", { ...preferenceSetting, value: next })
              .catch((reason) => {
                setValue(value);
                onError(reason);
              });
          }}
        >
          <option value="balanced">Balanced</option>
          <option value="most">Keep the most context</option>
          <option value="least">Spend the fewest tokens</option>
        </select>
      </label>
    </div>
  );
}
