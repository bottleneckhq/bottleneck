import type { AgentProvider } from "#schema";
import { useEffect, useState } from "react";

import { api } from "../api";
import { errorMessage } from "../board/task-display";
import type { UsageRange, UsageReport } from "./usage-data";
import { lastUsage, loadUsage, type Usage } from "./usage-limits";

const lastReports = new Map<UsageRange, UsageReport>();

/** The usage report for a range. The last one stays while another loads, so nothing jumps. */
export function useUsageReport(range: UsageRange, revision = 0) {
  const [report, setReport] = useState(() => lastReports.get(range) ?? null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const last = lastReports.get(range);
    if (last) setReport(last);
    setLoading(true);
    api
      .call("usage.report", { range })
      .then((next) => {
        lastReports.set(range, next);
        if (cancelled) return;
        setReport(next);
        setError(null);
      })
      .catch((reason) => {
        if (!cancelled) setError(errorMessage(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range, revision]);
  return { report, loading, error };
}

export type LimitReports = Partial<Record<AgentProvider, Usage | "failed">>;

/** Each agent's account quota, read when first shown and when `revision` changes. */
export function useLimitReports(providers: readonly AgentProvider[], revision = 0): LimitReports {
  const [reports, setReports] = useState<LimitReports>(() =>
    Object.fromEntries(providers.map((provider) => [provider, lastUsage(provider)])),
  );
  const key = providers.join();
  useEffect(() => {
    let cancelled = false;
    for (const provider of key.split(",").filter(Boolean) as AgentProvider[])
      loadUsage(provider).then(
        (usage) => {
          if (!cancelled) setReports((current) => ({ ...current, [provider]: usage }));
        },
        () => {
          // Keep an earlier reading over none.
          if (!cancelled)
            setReports((current) => ({ ...current, [provider]: current[provider] ?? "failed" }));
        },
      );
    return () => {
      cancelled = true;
    };
  }, [key, revision]);
  return reports;
}
