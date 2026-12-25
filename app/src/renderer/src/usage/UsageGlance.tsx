import { agentProviders, type AgentProvider } from "#schema";
import { useState } from "react";

import appStyles from "../App.module.css";
import { providerVisible, useAgentVisibility } from "../board/agent-visibility";
import { ProviderMark } from "../board/icons";
import { providerLabels } from "../board/task-display";
import {
  formatCost,
  formatDay,
  formatTokens,
  formatUsage,
  groupBy,
  metricValue,
  sumUsage,
} from "./usage-data";
import { agentLimits, describeWindow, usageLevel, type AgentLimits } from "./usage-limits";
import { useLimitReports, useUsageReport, type LimitReports } from "./use-usage";
import styles from "./Usage.module.css";

/** What each agent has left and today's use, shown under the title bar's usage button. */
export function UsageGlance({ onOpenDetails }: { onOpenDetails: () => void }) {
  const visibility = useAgentVisibility();
  const [now] = useState(Date.now);
  const providers = agentProviders.filter(
    (provider) => provider !== "custom" && providerVisible(visibility, provider),
  );
  const reports = useLimitReports(providers);
  const limits = providers.flatMap((provider) => {
    const usage = reports[provider];
    const limit = usage && usage !== "failed" ? agentLimits(usage, now) : null;
    return limit ? [limit] : [];
  });
  return (
    <>
      <section className={styles.glanceLimits}>
        <h3 className={styles.heading}>What&rsquo;s left</h3>
        {limits.map((limit) => (
          <GlanceLimit key={limit.provider} limit={limit} now={now} />
        ))}
        <MissingLimits
          reports={reports}
          providers={providers.filter((item) => !limits.some(({ provider }) => provider === item))}
        />
        {limits.length > 0 && (
          <p className={styles.faint}>Bar: used. Line: how much of the time has passed.</p>
        )}
      </section>
      <GlanceToday />
      <button type="button" onClick={onOpenDetails}>
        See full usage
      </button>
    </>
  );
}

function GlanceLimit({
  limit: { provider, main, session },
  now,
}: {
  limit: AgentLimits;
  now: number;
}) {
  const passed = ((now - main.startsAt) / (main.resetsAt - main.startsAt)) * 100;
  return (
    <div className={styles.glanceAgent}>
      <span className={styles.provider}>
        <ProviderMark provider={provider} />
        <strong>{providerLabels[provider]}</strong>
      </span>
      <span>{Math.round(100 - main.usedPercent)}% left</span>
      <div
        className={styles.meter}
        data-level={usageLevel(main.usedPercent)}
        role="meter"
        aria-label={`${providerLabels[provider]} ${main.kind} limit used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={main.usedPercent}
        title={`${Math.round(main.usedPercent)}% used, ${Math.round(passed)}% of the ${main.kind} passed`}
      >
        <span style={{ width: `${main.usedPercent}%` }} />
        <i style={{ left: `${Math.min(100, Math.max(0, passed))}%` }} />
      </div>
      <span className={styles.dim}>{describeWindow(main, now)}</span>
      {session && (
        <span className={styles.dim}>
          Session: {Math.round(100 - session.usedPercent)}% left. {describeWindow(session, now)}
        </span>
      )}
    </div>
  );
}

/** Why an agent has no current limit. */
export const limitDetail = (report: LimitReports[AgentProvider]): string | undefined =>
  report === "failed" ? "Could not read this agent's limits." : report?.detail;

/** Names the agents without a current limit, so none is silently left out. */
export function MissingLimits({
  reports,
  providers,
}: {
  reports: LimitReports;
  providers: AgentProvider[];
}) {
  const checking = providers.filter((provider) => !reports[provider]);
  const missing = providers.filter((provider) => reports[provider]);
  const names = (items: typeof providers) => items.map((item) => providerLabels[item]).join(", ");
  return (
    <>
      {checking.length > 0 && (
        <p role="status" className={styles.dim}>
          Checking {names(checking)}…
        </p>
      )}
      {missing.length > 0 && (
        <p
          className={styles.dim}
          title={missing
            .map((provider) => `${providerLabels[provider]}: ${limitDetail(reports[provider])}`)
            .join("\n")}
        >
          No current limit from {names(missing)}
        </p>
      )}
    </>
  );
}

function GlanceToday() {
  const { report, error } = useUsageReport("7d");
  if (!report)
    return (
      <p role={error ? "alert" : "status"} className={error ? appStyles.error : styles.dim}>
        {error ?? "Reading session logs…"}
      </p>
    );
  const rows = groupBy(report.usage, (row) => row.period);
  const days = report.periods.map((day) => ({ day, ...sumUsage(rows.get(day) ?? []) }));
  const today = days.at(-1)!;
  // Without any known price, the bars can still compare tokens.
  const metric = days.some((day) => day.cost) ? "cost" : "tokens";
  const top = Math.max(...days.map((day) => metricValue(day, metric))) || 1;
  return (
    <section className={styles.today}>
      <div>
        <span className={styles.dim}>Today</span>
        <strong>
          {metric === "cost" ? formatCost(today.cost ?? 0) : formatTokens(today.tokenCount)}
        </strong>
        <span className={styles.dim}>
          {metric === "cost" ? (
            <>
              {formatTokens(today.tokenCount)} tokens
              <br />
              API estimate
            </>
          ) : (
            "tokens"
          )}
        </span>
      </div>
      <ul aria-label="The past 7 days">
        {days.map((usage) => (
          <li key={usage.day} title={`${formatDay(usage.day)}: ${formatUsage(usage, metric)}`}>
            <span className={styles.todayBar}>
              <i style={{ height: `${(metricValue(usage, metric) / top) * 100}%` }} />
            </span>
            {new Date(usage.day).toLocaleDateString([], { weekday: "narrow" })}
          </li>
        ))}
      </ul>
    </section>
  );
}
