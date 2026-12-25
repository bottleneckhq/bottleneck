import { agentProviders, type AgentProvider } from "#schema";
import { useState, type ReactNode } from "react";

import { providerVisible, useAgentVisibility } from "../board/agent-visibility";
import { ProviderMark } from "../board/icons";
import { providerLabels } from "../board/task-display";
import {
  formatCost,
  formatDay,
  formatHour,
  formatShare,
  formatTokens,
  formatUsage,
  pastDays,
  sumUsage,
  usageByModel,
  usageByPeriod,
  type UsageMetric,
  type UsageReport,
} from "./usage-data";
import {
  agentLimits,
  formatForecast,
  formatMoment,
  selectedFirst,
  windowLabels,
  type LimitWindow,
} from "./usage-limits";
import type { LimitReports } from "./use-usage";
import styles from "./Usage.module.css";
import { UsageCycle } from "./UsageCycle";
import { limitDetail, MissingLimits } from "./UsageGlance";

/** Days shown for an agent without a limit, and in the list of models. */
const recentCount = 7;

/** What is left of each agent's limit through its current cycle, and the models that used it. */
export function UsageTimeline({
  selected,
  report,
  hours,
  limitReports,
  metric,
  now,
}: {
  /** Listed first. */
  selected: AgentProvider;
  /** The past 30 days, or null while they load. */
  report: UsageReport | null;
  /** The past 24 hours, or null while they load. */
  hours: UsageReport | null;
  limitReports: LimitReports;
  metric: UsageMetric;
  now: number;
}) {
  const visibility = useAgentVisibility();
  const [choice, setChoice] = useState<{ start: number; hourly: boolean } | null>(null);
  const usage = report?.usage ?? [];
  const recentDays = pastDays(recentCount, now);
  const recentUsage = usage.filter((row) => recentDays.includes(row.period));
  const rows = selectedFirst(agentProviders, selected).flatMap((provider) => {
    const limitReport = limitReports[provider];
    const limits = limitReport && limitReport !== "failed" ? agentLimits(limitReport, now) : null;
    const recent = recentUsage.filter((row) => row.provider === provider);
    if (!limits && recent.length === 0) return [];
    const windows = limits ? [limits.session, limits.main].filter((window) => window !== null) : [];
    return [{ provider, windows, recent, days: usageByPeriod(report, provider) }];
  });
  const source = choice?.hourly ? hours : report;
  // A refresh can drop the chosen hour or day.
  const chosen = choice && source?.periods.includes(choice.start) ? choice : null;
  const shownUsage = chosen
    ? source!.usage.filter((row) => row.period === chosen.start)
    : recentUsage;
  const choose = (hourly: boolean) => (start: number) =>
    setChoice(chosen?.start === start && chosen.hourly === hourly ? null : { start, hourly });
  const chosenIn = (hourly: boolean) => (chosen?.hourly === hourly ? chosen.start : null);
  const total = sumUsage(shownUsage);

  return (
    <>
      {rows.length > 0 && (
        <div className={styles.lanes}>
          {rows.map(({ provider, windows, recent, days }) => (
            <div key={provider} className={styles.lane}>
              <LaneLabel provider={provider} windows={windows} now={now}>
                {windows.length === 0 ? (
                  <span className={styles.faint} title={limitDetail(limitReports[provider])}>
                    {formatUsage(sumUsage(recent), metric)} in {recentCount} days.{" "}
                    {limitReports[provider] ? "No current limit" : "Checking limit…"}
                  </span>
                ) : (
                  report &&
                  days.every((day) => day.tokenCount === 0) && (
                    <span className={styles.faint}>No logs here, so the line is an average</span>
                  )
                )}
              </LaneLabel>
              <div className={styles.cycles}>
                {windows.map((window) => {
                  const hourly = window.kind === "session";
                  return (
                    <UsageCycle
                      key={window.kind}
                      provider={provider}
                      window={window}
                      startsAt={window.startsAt}
                      periods={hourly ? usageByPeriod(hours, provider) : days}
                      metric={metric}
                      now={now}
                      chosen={chosenIn(hourly)}
                      onChoose={choose(hourly)}
                    />
                  );
                })}
                {windows.length === 0 && (
                  <UsageCycle
                    provider={provider}
                    window={null}
                    startsAt={recentDays[0]!}
                    periods={days}
                    metric={metric}
                    now={now}
                    chosen={chosenIn(false)}
                    onChoose={choose(false)}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <MissingLimits
        reports={limitReports}
        providers={agentProviders.filter(
          (provider) =>
            provider !== "custom" &&
            providerVisible(visibility, provider) &&
            !rows.some((row) => row.provider === provider),
        )}
      />

      {report && (
        <section className={styles.dayDetail} aria-live="polite">
          <div>
            <h3 className={styles.heading}>
              {!chosen
                ? `Past ${recentCount} days`
                : (chosen.hourly ? formatHour : formatDay)(chosen.start)}
            </h3>
            {total.tokenCount > 0 && (
              <p className={styles.dim}>
                {formatCost(total.cost)} · {formatTokens(total.tokenCount)} tokens
              </p>
            )}
            {chosen ? (
              <button type="button" onClick={() => setChoice(null)}>
                Show all {recentCount} days
              </button>
            ) : (
              recentUsage.length > 0 && (
                <p className={styles.faint}>Click an hour or day to see it alone</p>
              )
            )}
          </div>
          {total.tokenCount === 0 ? (
            <p className={styles.dim}>No usage recorded on this device in this time.</p>
          ) : (
            <ul className={styles.modelLines}>
              {usageByModel(shownUsage, metric).map((item) => (
                <li key={item.key}>
                  <span className={styles.provider}>
                    <ProviderMark provider={item.provider} />
                    <span className={styles.cut}>{item.model}</span>
                  </span>
                  <span className={styles.dim}>
                    {formatShare(item.cachedTokens, item.tokenCount)} cached
                  </span>
                  <span className={styles.dim}>{formatTokens(item.tokenCount)}</span>
                  <span title={item.cost === null ? "No known price" : undefined}>
                    {formatCost(item.cost)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

/** An agent's name, when any of its limits run out, and a note. */
function LaneLabel({
  provider,
  windows,
  now,
  children,
}: {
  provider: AgentProvider;
  windows: LimitWindow[];
  now: number;
  children: ReactNode;
}) {
  return (
    <div className={styles.laneLabel}>
      <span className={styles.provider}>
        <ProviderMark provider={provider} />
        <strong>{providerLabels[provider]}</strong>
      </span>
      {windows.map(
        ({ kind, runsOutAt, resetsAt }) =>
          runsOutAt !== null && (
            <span key={kind} className={styles.glanceForecast}>
              {windowLabels[kind]}{" "}
              {runsOutAt <= now
                ? `out until ${formatMoment(resetsAt, now)}`
                : `runs out ${formatForecast(runsOutAt, now)}`}
            </span>
          ),
      )}
      {children}
    </div>
  );
}
