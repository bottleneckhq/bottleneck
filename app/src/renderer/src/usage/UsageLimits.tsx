import { agentProviders, type AgentProvider } from "#schema";
import { useState } from "react";

import { providerVisible, useAgentVisibility } from "../board/agent-visibility";
import { ProviderMark } from "../board/icons";
import { providerLabels } from "../board/task-display";
import {
  formatDay,
  formatHour,
  formatShare,
  metricValue,
  pricedMetric,
  sumUsage,
  usageByModel,
  usageByPeriod,
  type UsageReport,
  type UsageRow,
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
import { MissingLimits } from "./UsageGlance";

/** An hour or day chosen in one agent's charts. */
interface Choice {
  provider: AgentProvider;
  hourly: boolean;
  start: number;
}
const windowNames: Record<LimitWindow["kind"], string> = {
  session: "in these 5 hours",
  week: "this week",
  month: "this month",
};
/** More models than this would make a lane taller than its chart. */
const maxModels = 4;

/** What is left of each agent's limit through its current cycle, and the models that used it. */
export function UsageLimits({
  selected,
  report,
  hours,
  limitReports,
  now,
}: {
  /** Listed first. */
  selected: AgentProvider;
  /** The past 30 days, or null while they load. */
  report: UsageReport | null;
  /** The past 24 hours, or null while they load. */
  hours: UsageReport | null;
  limitReports: LimitReports;
  now: number;
}) {
  const visibility = useAgentVisibility();
  const [choice, setChoice] = useState<Choice | null>(null);
  const lanes = selectedFirst(agentProviders, selected).flatMap((provider) => {
    const limitReport = limitReports[provider];
    const limits = limitReport && limitReport !== "failed" ? agentLimits(limitReport, now) : null;
    if (!limits) return [];
    return [{ provider, main: limits.main, session: limits.session }];
  });

  return (
    <>
      {lanes.length > 0 && (
        <div className={styles.lanes}>
          {lanes.map(({ provider, main, session }) => {
            const windows = session ? [session, main] : [main];
            const sourceOf = (hourly: boolean) => (hourly ? hours : report);
            // A refresh can drop the chosen hour or day.
            const chosen =
              choice?.provider === provider &&
              sourceOf(choice.hourly)?.periods.includes(choice.start)
                ? choice
                : null;
            const source = sourceOf(chosen ? chosen.hourly : main.kind === "session");
            const rows = source?.usage.filter(
              (row) =>
                row.provider === provider &&
                (chosen
                  ? row.period === chosen.start
                  : inWindow(source.periods, row.period, main.startsAt)),
            );
            return (
              <div key={provider} className={styles.lane}>
                <div className={styles.laneLabel}>
                  <span className={styles.provider}>
                    <ProviderMark provider={provider} />
                    <strong>{providerLabels[provider]}</strong>
                  </span>
                  <Forecasts windows={windows} now={now} />
                  {rows && (
                    <UsedBy
                      rows={rows}
                      title={
                        chosen
                          ? (chosen.hourly ? formatHour : formatDay)(chosen.start)
                          : `Used ${windowNames[main.kind]} by`
                      }
                      onClear={chosen ? () => setChoice(null) : null}
                    />
                  )}
                </div>
                <div className={styles.cycles}>
                  {windows.map((window) => {
                    const hourly = window.kind === "session";
                    const start = chosen?.hourly === hourly ? chosen.start : null;
                    return (
                      <UsageCycle
                        key={window.kind}
                        provider={provider}
                        window={window}
                        periods={usageByPeriod(sourceOf(hourly), provider)}
                        now={now}
                        chosen={start}
                        onChoose={(next) =>
                          setChoice(next === start ? null : { provider, hourly, start: next })
                        }
                      />
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <MissingLimits
        reports={limitReports}
        providers={agentProviders.filter(
          (provider) =>
            provider !== "custom" &&
            providerVisible(visibility, provider) &&
            !lanes.some((lane) => lane.provider === provider),
        )}
      />
    </>
  );
}

/** Whether any of a period falls after a limit's cycle began. */
const inWindow = (periods: readonly number[], period: number, startsAt: number) =>
  (periods[periods.indexOf(period) + 1] ?? Infinity) > startsAt;

/** When any of an agent's limits run out. */
function Forecasts({ windows, now }: { windows: LimitWindow[]; now: number }) {
  return windows.map(
    ({ kind, runsOutAt, resetsAt }) =>
      runsOutAt !== null && (
        <span key={kind} className={styles.glanceForecast}>
          {windowLabels[kind]}{" "}
          {runsOutAt <= now
            ? `out until ${formatMoment(resetsAt, now)}`
            : `runs out ${formatForecast(runsOutAt, now)}`}
        </span>
      ),
  );
}

/** Each model's share of an agent's use. */
function UsedBy({
  rows,
  title,
  onClear,
}: {
  rows: UsageRow[];
  title: string;
  /** Goes back to the whole cycle, when only part of it is shown. */
  onClear: (() => void) | null;
}) {
  const total = sumUsage(rows);
  if (total.tokenCount === 0 && !onClear)
    return <span className={styles.faint}>No logs here, so the line is an average</span>;
  const metric = pricedMetric([total]);
  const whole = metricValue(total, metric);
  const models = usageByModel(rows, metric);
  // One more fits in the line that would say how many are left out.
  const shown = models.length > maxModels + 1 ? models.slice(0, maxModels) : models;
  const rest = models.slice(shown.length);
  return (
    <div className={styles.usedBy} aria-live="polite">
      <span>{title}</span>
      {total.tokenCount === 0 && <span className={styles.faint}>Nothing on this device</span>}
      <ul>
        {shown.map((item) => (
          <li key={item.key}>
            <span className={styles.cut} title={item.model}>
              {item.model}
            </span>
            <span>{formatShare(metricValue(item, metric), whole)}</span>
          </li>
        ))}
        {rest.length > 0 && (
          <li title={rest.map(({ model }) => model).join("\n")}>
            <span>{rest.length} more</span>
            <span>
              {formatShare(
                rest.reduce((sum, item) => sum + metricValue(item, metric), 0),
                whole,
              )}
            </span>
          </li>
        )}
      </ul>
      {onClear && (
        <button type="button" className={styles.link} onClick={onClear}>
          Show all
        </button>
      )}
    </div>
  );
}
