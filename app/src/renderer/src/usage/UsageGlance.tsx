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
import {
  agentLimits,
  formatForecast,
  formatMoment,
  usageLevel,
  selectedFirst,
  windowLabels,
  type AgentLimits,
} from "./usage-limits";
import { useLimitReports, useUsageReport, type LimitReports } from "./use-usage";
import styles from "./Usage.module.css";

/** What each agent has left and today's use, shown under the title bar's usage button. */
export function UsageGlance({
  selected,
  onOpenDetails,
}: {
  selected: AgentProvider;
  onOpenDetails: () => void;
}) {
  const visibility = useAgentVisibility();
  const [now] = useState(Date.now);
  const providers = selectedFirst(agentProviders, selected).filter(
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
        {/* At the top, so the button stays put while each agent's limits load. */}
        <div className={appStyles.agentMenuHeader}>
          <h3 className={styles.heading}>What&rsquo;s left</h3>
          <button
            type="button"
            className={styles.glanceDetails}
            aria-keyshortcuts="Meta+U Control+U"
            onClick={onOpenDetails}
          >
            Details <kbd>⌘U</kbd>
          </button>
        </div>
        {limits.map((limit) => (
          <GlanceLimit key={limit.provider} limit={limit} now={now} />
        ))}
        <MissingLimits
          reports={reports}
          providers={providers.filter((item) => !limits.some(({ provider }) => provider === item))}
        />
      </section>
      <GlanceToday />
    </>
  );
}

/** One line for each of an agent's limits. Bars show what is left, as the figures do. */
export function GlanceLimit({
  limit: { provider, main, session },
  now,
}: {
  limit: AgentLimits;
  now: number;
}) {
  const windows = session ? [session, main] : [main];
  // A limit that is already used up shows 0% and its reset, which says enough.
  const [next] = windows
    .flatMap(({ kind, runsOutAt }) =>
      runsOutAt !== null && runsOutAt > now ? [{ kind, runsOutAt }] : [],
    )
    .sort((a, b) => a.runsOutAt - b.runsOutAt);
  return (
    <div className={styles.glanceAgent}>
      <span className={styles.provider}>
        <ProviderMark provider={provider} />
        <strong>{providerLabels[provider]}</strong>
      </span>
      {windows.map(({ kind, usedPercent, resetsAt }) => {
        const left = Math.round(100 - usedPercent);
        return (
          <div key={kind} className={styles.glanceWindow}>
            <span>{windowLabels[kind]}</span>
            <div
              className={styles.meter}
              data-level={usageLevel(usedPercent)}
              role="meter"
              aria-label={`${providerLabels[provider]} ${windowLabels[kind]} limit left`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={left}
            >
              <span style={{ width: `${left}%` }} />
            </div>
            <strong>{left}% left</strong>
            <span>resets {formatMoment(resetsAt, now)}</span>
          </div>
        );
      })}
      {next && (
        <span className={styles.glanceForecast}>
          {windowLabels[next.kind]} runs out {formatForecast(next.runsOutAt, now)} at this pace
        </span>
      )}
    </div>
  );
}

/** Why an agent has no current limit. */
const limitDetail = (report: LimitReports[AgentProvider]): string | undefined =>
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
