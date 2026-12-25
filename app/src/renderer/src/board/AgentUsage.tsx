import type { AgentProvider } from "#schema";
import { useEffect, useId, useRef, useState } from "react";

import styles from "../App.module.css";
import { dayMs, lastUsage, loadUsage, usageLevel, type Usage } from "../usage/usage-limits";
import usageStyles from "../usage/Usage.module.css";
import { UsageGlance } from "../usage/UsageGlance";
import { providerLabels } from "./task-display";
import { useCloseOnFrameFocus } from "./use-close-on-frame-focus";

const onDemandProviders = new Set<AgentProvider>(["antigravity"]);
const openHint = "Click for usage details";
const levelStyles = {
  high: styles.usageHigh,
  warning: styles.usageWarning,
  normal: styles.usageNormal,
};

function resetText(resetsAt: number, weekly: boolean) {
  // Reports often end a window one second before the hour.
  const date = new Date(Math.round(resetsAt / 60_000) * 60_000);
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

/** The selected agent's account quota. A click refreshes it and shows what every agent has left. */
export function AgentUsage({
  provider,
  onOpenDetails,
}: {
  provider: AgentProvider;
  onOpenDetails: () => void;
}) {
  const [open, setOpen] = useState(false);
  const popover = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  useCloseOnFrameFocus(popover, open);
  const [usage, setUsage] = useState(() => lastUsage(provider));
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
    <div
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open || event.nativeEvent.isComposing) return;
        // Only the popover closes, not the page under it.
        event.preventDefault();
        popover.current?.hidePopover();
      }}
    >
      <button
        type="button"
        className={styles.agentUsageButton}
        popoverTarget={popoverId}
        aria-haspopup="dialog"
        aria-description={`Show what each agent has left. ${providerLabels[provider]} account usage is shown.`}
        title={openHint}
        onClick={() => {
          if (!open && !loading) setRevision((value) => value + 1);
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
      <div
        ref={popover}
        id={popoverId}
        popover="auto"
        role="dialog"
        aria-label="Usage"
        // Focusable so Escape still reaches it after a click on its background.
        tabIndex={-1}
        className={`${styles.agentMenu} ${usageStyles.glance}`}
        // Before the toggle, so the content is there when the popover first shows.
        onBeforeToggle={(event) => setOpen(event.newState === "open")}
      >
        {open && (
          <UsageGlance
            selected={provider}
            onOpenDetails={() => {
              popover.current?.hidePopover();
              onOpenDetails();
            }}
          />
        )}
      </div>
    </div>
  );
}
