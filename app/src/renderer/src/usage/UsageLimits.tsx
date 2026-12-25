import type { AgentProvider } from "#schema";
import { useEffect, useState } from "react";

import { loadUsage, usageLevel, type Usage } from "../board/AgentUsage";
import { ProviderMark } from "../board/icons";
import { providerLabels } from "../board/task-display";
import styles from "./Usage.module.css";

/** Each agent's account quota, read when shown or when `revision` changes. */
export function UsageLimits({
  providers,
  revision,
}: {
  providers: AgentProvider[];
  revision: number;
}) {
  return (
    <ul className={styles.limits}>
      {providers.map((provider) => (
        <ProviderLimits key={provider} provider={provider} revision={revision} />
      ))}
    </ul>
  );
}

function ProviderLimits({ provider, revision }: { provider: AgentProvider; revision: number }) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    loadUsage(provider).then(
      (next) => {
        if (cancelled) return;
        setUsage(next);
        setFailed(false);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [provider, revision]);
  const windows = usage
    ? [
        // Grok's allowance can be monthly; the others report a five-hour session.
        { label: provider === "grok" ? "Month" : "Session", value: usage.primary },
        { label: "Week", value: usage.weekly },
      ].flatMap(({ label, value }) => (value ? [{ label, ...value }] : []))
    : [];
  return (
    <li>
      <span className={styles.provider}>
        <ProviderMark provider={provider} />
        <strong>{providerLabels[provider]}</strong>
      </span>
      {windows.map(({ label, usedPercent, resetsAt }) => (
        <div key={label} className={styles.limit}>
          <span>{label}</span>
          <div
            className={styles.meter}
            data-level={usageLevel(usedPercent)}
            role="meter"
            aria-label={`${providerLabels[provider]} ${label.toLowerCase()} limit used`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={usedPercent}
          >
            <span style={{ width: `${usedPercent}%` }} />
          </div>
          <strong>{Math.round(usedPercent)}%</strong>
          <span className={styles.dim}>
            Resets{" "}
            {new Date(resetsAt).toLocaleString([], {
              weekday: "short",
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })}
          </span>
        </div>
      ))}
      <p className={styles.dim}>
        {failed ? "Could not read this agent's limits." : (usage?.detail ?? "Checking limits…")}
      </p>
    </li>
  );
}
