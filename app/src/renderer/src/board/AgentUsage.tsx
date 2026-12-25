import type { operations } from "#api";
import type { AgentProvider } from "#schema";
import { useEffect, useState } from "react";
import type { z } from "zod";

import { api } from "../api";
import styles from "../App.module.css";
import { providerLabels } from "./task-display";

export type Usage = z.infer<(typeof operations)["agents.usage"]["output"]>;
const cachedUsage = new Map<AgentProvider, Usage>();
const pendingUsage = new Map<AgentProvider, Promise<Usage>>();
const dayMs = 24 * 60 * 60 * 1000;
const onDemandProviders = new Set<AgentProvider>(["antigravity"]);
const openHint = "Click for usage details";

export const usageLevel = (usedPercent: number): "high" | "warning" | "normal" =>
  usedPercent >= 90 ? "high" : usedPercent >= 70 ? "warning" : "normal";
const levelStyles = {
  high: styles.usageHigh,
  warning: styles.usageWarning,
  normal: styles.usageNormal,
};

export function loadUsage(provider: AgentProvider): Promise<Usage> {
  const pending = pendingUsage.get(provider);
  if (pending) return pending;
  const request = api
    .call("agents.usage", { provider })
    .then((usage) => {
      cachedUsage.set(provider, usage);
      return usage;
    })
    .finally(() => {
      pendingUsage.delete(provider);
    });
  pendingUsage.set(provider, request);
  return request;
}

function resetText(resetsAt: number, weekly: boolean) {
  const date = new Date(resetsAt);
  // Monthly allowances use this window, so a later reset shows its date.
  if (!weekly && date.getTime() - Date.now() > dayMs) {
    return date.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return weekly
    ? date.toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })
    : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function UsageDisplay({ usage }: { usage: Usage }) {
  const windows = [
    { value: usage.primary, label: "used" },
    { value: usage.weekly, label: "weekly" },
  ];
  const observed =
    usage.observedAt === null ? "" : `\nRecorded ${new Date(usage.observedAt).toLocaleString()}`;
  return (
    <span className={styles.usageWindows}>
      {windows.map(
        ({ value, label }) =>
          value && (
            <span
              key={label}
              className={styles.agentUsage}
              title={`${providerLabels[usage.provider]}: ${value.usedPercent}% ${label}\nResets ${new Date(value.resetsAt).toLocaleString()}\n${usage.detail}${observed}\n${openHint}`}
            >
              <span className={levelStyles[usageLevel(value.usedPercent)]}>
                {Math.round(value.usedPercent)}%
              </span>{" "}
              <span className={styles.usageReset}>
                {resetText(value.resetsAt, label === "weekly")}
              </span>
            </span>
          ),
      )}
      {!usage.primary && !usage.weekly && (
        <span className={styles.agentUsage} title={`${usage.detail}\n${openHint}`}>
          Usage unavailable
        </span>
      )}
    </span>
  );
}

/** The selected agent's account quota. A click refreshes it and opens the usage window. */
export function AgentUsage({ provider, onOpen }: { provider: AgentProvider; onOpen: () => void }) {
  const [usage, setUsage] = useState(() => cachedUsage.get(provider));
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      setLoading(true);
      try {
        const next = await loadUsage(provider);
        if (!cancelled) {
          setUsage(next);
          setFailed(false);
        }
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        pending = false;
        if (!cancelled) setLoading(false);
      }
    }
    void refresh();
    // Antigravity is read only when selected or refreshed, never in the background.
    if (onDemandProviders.has(provider))
      return () => {
        cancelled = true;
      };
    const interval = window.setInterval(() => void refresh(), 60_000);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [provider, revision]);
  const current = usage?.provider === provider ? usage : null;
  return (
    <button
      type="button"
      className={styles.agentUsageButton}
      aria-haspopup="dialog"
      aria-description={`Open usage details. ${providerLabels[provider]} account usage is shown.`}
      title={openHint}
      onClick={() => {
        if (!loading) setRevision((value) => value + 1);
        onOpen();
      }}
    >
      {current ? (
        <UsageDisplay usage={current} />
      ) : (
        <span
          className={styles.agentUsage}
          role="status"
          title={failed ? `Could not read agent usage.\n${openHint}` : undefined}
        >
          {loading ? "Checking usage…" : "Usage unavailable"}
        </span>
      )}
    </button>
  );
}
