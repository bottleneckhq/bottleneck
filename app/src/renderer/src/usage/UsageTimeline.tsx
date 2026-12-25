import { agentProviders, type AgentProvider } from "#schema";
import { useState } from "react";

import { providerVisible, useAgentVisibility } from "../board/agent-visibility";
import { ProviderMark } from "../board/icons";
import { providerLabels } from "../board/task-display";
import {
  formatCost,
  formatDay,
  formatShare,
  formatTokens,
  formatUsage,
  groupBy,
  pastDays,
  sumUsage,
  usageByModel,
  type UsageMetric,
  type UsageReport,
} from "./usage-data";
import {
  agentLimits,
  describeWindow,
  formatForecast,
  formatMoment,
  limitsVerdict,
  usageLevel,
  type AgentLimits,
} from "./usage-limits";
import type { LimitReports } from "./use-usage";
import styles from "./Usage.module.css";
import { UsageCycle } from "./UsageCycle";
import { limitDetail, MissingLimits } from "./UsageGlance";

/** Days shown for an agent without a limit, and in the list of models. */
const recentCount = 7;

/** What is left of each agent's limit through its current cycle, and the models that used it. */
export function UsageTimeline({
  report,
  limitReports,
  metric,
  now,
}: {
  /** The past 30 days, or null while they load. */
  report: UsageReport | null;
  limitReports: LimitReports;
  metric: UsageMetric;
  now: number;
}) {
  const visibility = useAgentVisibility();
  const [chosenDay, setChosenDay] = useState<number | null>(null);
  const usage = report?.usage ?? [];
  const recentDays = pastDays(recentCount, now);
  const recentUsage = usage.filter((row) => recentDays.includes(row.period));
  const rows = agentProviders.flatMap((provider) => {
    const limitReport = limitReports[provider];
    const limits = limitReport && limitReport !== "failed" ? agentLimits(limitReport, now) : null;
    if (!limits && !recentUsage.some((row) => row.provider === provider)) return [];
    const own = groupBy(
      usage.filter((row) => row.provider === provider),
      (row) => row.period,
    );
    const days = (report?.periods ?? []).map((day) => ({ day, ...sumUsage(own.get(day) ?? []) }));
    return [{ provider, limits, days }];
  });
  const allLimits = rows.flatMap(({ limits }) => limits ?? []);
  const verdict = limitsVerdict(allLimits, now);
  const day = chosenDay !== null && report?.periods.includes(chosenDay) ? chosenDay : null;
  const shownUsage = day === null ? recentUsage : usage.filter((row) => row.period === day);
  const total = sumUsage(shownUsage);

  return (
    <>
      {verdict && (
        <div className={styles.verdict}>
          <h3>{verdict.title}</h3>
          <p>{verdict.detail}</p>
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

      {rows.length > 0 && (
        <div className={styles.lanes}>
          {rows.map(({ provider, limits, days }) => (
            <div key={provider} className={styles.lane}>
              <LaneLabel
                provider={provider}
                limits={limits}
                now={now}
                note={
                  !limits
                    ? `${formatUsage(
                        sumUsage(recentUsage.filter((row) => row.provider === provider)),
                        metric,
                      )} in ${recentCount} days. ${limitReports[provider] ? "No current limit" : "Checking limit…"}`
                    : report && days.every((item) => item.tokenCount === 0)
                      ? "No logs here, so the line is an average"
                      : null
                }
                noteDetail={limits ? undefined : limitDetail(limitReports[provider])}
              />
              <UsageCycle
                provider={provider}
                window={limits?.main ?? null}
                startsAt={limits?.main.startsAt ?? recentDays[0]!}
                days={days}
                metric={metric}
                now={now}
                chosenDay={day}
                onChooseDay={(item) => setChosenDay(item === day ? null : item)}
              />
            </div>
          ))}
        </div>
      )}

      {report && (
        <section className={styles.dayDetail} aria-live="polite">
          <div>
            <h3 className={styles.heading}>
              {day === null ? `Past ${recentCount} days` : formatDay(day)}
            </h3>
            {total.tokenCount > 0 && (
              <p className={styles.dim}>
                {formatCost(total.cost)} · {formatTokens(total.tokenCount)} tokens
              </p>
            )}
            {day !== null ? (
              <button type="button" onClick={() => setChosenDay(null)}>
                Show all {recentCount} days
              </button>
            ) : (
              recentUsage.length > 0 && <p className={styles.faint}>Click a day to see it alone</p>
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

function LaneLabel({
  provider,
  limits,
  now,
  note,
  noteDetail,
}: {
  provider: AgentProvider;
  limits: AgentLimits | null;
  now: number;
  note: string | null;
  noteDetail: string | undefined;
}) {
  const out = limits?.main.runsOutAt ?? null;
  return (
    <div className={styles.laneLabel}>
      <span className={styles.provider}>
        <ProviderMark provider={provider} />
        <strong>{providerLabels[provider]}</strong>
      </span>
      {limits &&
        [limits.main, limits.session].map(
          (window) =>
            window && (
              <span key={window.kind} className={styles.dim} title={describeWindow(window, now)}>
                <b data-level={usageLevel(window.usedPercent)}>
                  {Math.round(100 - window.usedPercent)}%
                </b>{" "}
                of {window.kind === "session" ? "5h" : window.kind} left
              </span>
            ),
        )}
      {limits && out !== null && (
        <span className={styles.glanceForecast}>
          {out <= now
            ? `Out until ${formatMoment(limits.main.resetsAt, now)}`
            : `Runs out ${formatForecast(out, now)}`}
        </span>
      )}
      {note && (
        <span className={styles.laneNote} title={noteDetail}>
          {note}
        </span>
      )}
    </div>
  );
}
