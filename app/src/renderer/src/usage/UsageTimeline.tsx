import { agentProviders, type AgentProvider } from "#schema";
import { useState, type CSSProperties } from "react";

import { providerVisible, useAgentVisibility } from "../board/agent-visibility";
import { ProviderMark } from "../board/icons";
import { providerLabels } from "../board/task-display";
import {
  formatCost,
  formatDay,
  formatShare,
  formatTokens,
  formatUsage,
  metricValue,
  pastDays,
  sumUsage,
  usageByModel,
  type UsageMetric,
  type UsageReport,
} from "./usage-data";
import {
  agentLimits,
  dayMs,
  describeWindow,
  formatDuration,
  formatForecast,
  formatMoment,
  limitsVerdict,
  usageLevel,
  type AgentLimits,
} from "./usage-limits";
import type { LimitReports } from "./use-usage";
import styles from "./Usage.module.css";
import { limitDetail, MissingLimits } from "./UsageGlance";

const pastCount = 14;
const futureCount = 7;
const nowShare = pastCount / (pastCount + futureCount);
const percent = (share: number) => `${share * 100}%`;

/** Past use and what is left of each agent's limit, on one axis that meets at this moment. */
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
  const days = pastDays(pastCount, now);
  const usage = (report?.usage ?? []).filter((row) => days.includes(row.period));
  const rows = agentProviders.flatMap((provider) => {
    const limitReport = limitReports[provider];
    const limits = limitReport && limitReport !== "failed" ? agentLimits(limitReport, now) : null;
    const own = usage.filter((row) => row.provider === provider);
    if (!limits && own.length === 0) return [];
    return [
      {
        provider,
        limits,
        days: days.map((day) => sumUsage(own.filter((row) => row.period === day))),
      },
    ];
  });
  const top = Math.max(
    0,
    ...rows.flatMap((row) => row.days.map((day) => metricValue(day, metric))),
  );
  const allLimits = rows.flatMap(({ limits }) => limits ?? []);
  const verdict = limitsVerdict(allLimits, now);
  const day = chosenDay !== null && days.includes(chosenDay) ? chosenDay : null;
  const shownUsage = day === null ? usage : usage.filter((row) => row.period === day);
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
          <div className={styles.axis} aria-hidden="true">
            {[0, 4, 8].map((index) => (
              <span
                key={index}
                style={{ left: percent((index + 0.5) / (pastCount + futureCount)) }}
              >
                {new Date(days[index]!).toLocaleDateString([], { month: "short", day: "numeric" })}
              </span>
            ))}
            <strong style={{ left: percent(nowShare) }}>now</strong>
            {[2, 4, 6].map((ahead) => {
              const midnight = new Date(days.at(-1)!);
              midnight.setDate(midnight.getDate() + ahead);
              return (
                <span key={ahead} style={{ left: percent(position(midnight.getTime(), now)) }}>
                  {midnight.toLocaleDateString([], { weekday: "short" })}
                </span>
              );
            })}
          </div>
          {rows.map((row) => (
            <div key={row.provider} className={styles.lane}>
              <LaneLabel provider={row.provider} limits={row.limits} now={now} />
              <div className={styles.track}>
                <div className={styles.past} aria-hidden="true">
                  {row.days.map((value, index) => (
                    <i
                      key={days[index]}
                      data-chosen={days[index] === day ? "" : undefined}
                      style={{ height: top > 0 ? percent(metricValue(value, metric) / top) : 0 }}
                    />
                  ))}
                </div>
                {report && row.days.every((value) => value.tokenCount === 0) && (
                  <span className={styles.laneNote}>No use in the logs on this device</span>
                )}
                {row.limits ? (
                  <Forecast limits={row.limits} now={now} />
                ) : (
                  <span
                    className={styles.laneNote}
                    style={{ left: `calc(${percent(nowShare)} + 8px)` }}
                    title={limitDetail(limitReports[row.provider])}
                  >
                    {limitReports[row.provider] ? "No current limit" : "Checking limit…"}
                  </span>
                )}
              </div>
            </div>
          ))}
          <i className={styles.now} aria-hidden="true" />
          {usage.length > 0 && (
            <div className={styles.dayButtons} role="group" aria-label="Show one day">
              {days.map((item, index) => {
                const values = rows.flatMap(({ provider, days: own }) =>
                  own[index]!.tokenCount > 0 ? [{ provider, value: own[index]! }] : [],
                );
                return (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={item === day}
                    aria-label={`${formatDay(item)}: ${values.map(({ provider, value }) => `${providerLabels[provider]} ${formatUsage(value, metric)}`).join(", ") || "no use"}`}
                    onClick={() => setChosenDay(item === day ? null : item)}
                  >
                    <span className={styles.tooltip} data-side={index > 9 ? "left" : "right"}>
                      <span className={styles.dim}>{formatDay(item)}</span>
                      {values.map(({ provider, value }) => (
                        <span key={provider} className={styles.provider}>
                          <ProviderMark provider={provider} />
                          <strong>{formatUsage(value, metric)}</strong>
                        </span>
                      ))}
                      {values.length === 0 && <span>No use</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {report && (
        <section className={styles.dayDetail} aria-live="polite">
          <div>
            <h3 className={styles.heading}>
              {day === null ? `Past ${pastCount} days` : formatDay(day)}
            </h3>
            {total.tokenCount > 0 && (
              <p className={styles.dim}>
                {formatCost(total.cost)} · {formatTokens(total.tokenCount)} tokens
              </p>
            )}
            {day !== null ? (
              <button type="button" onClick={() => setChosenDay(null)}>
                Show all {pastCount} days
              </button>
            ) : (
              usage.length > 0 && <p className={styles.faint}>Click a day to see it alone</p>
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

/** Where a time from now on falls in the track, from 0 to 1. */
const position = (time: number, now: number) =>
  nowShare + (1 - nowShare) * Math.min(1, Math.max(0, time - now) / (futureCount * dayMs));

function LaneLabel({
  provider,
  limits,
  now,
}: {
  provider: AgentProvider;
  limits: AgentLimits | null;
  now: number;
}) {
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
                <b data-level={usageLevel(window.usedPercent)}>{Math.round(window.usedPercent)}%</b>{" "}
                of {window.kind}
                {window.kind === "session" ? `, to ${formatMoment(window.resetsAt, now)}` : " used"}
              </span>
            ),
        )}
    </div>
  );
}

/** How long the main limit lasts, any time without it, and its next window. */
function Forecast({ limits: { main }, now }: { limits: AgentLimits; now: number }) {
  const end = now + futureCount * dayMs;
  const span = (from: number, to: number): CSSProperties => ({
    left: percent(position(from, now)),
    width: percent(position(to, now) - position(from, now)),
  });
  const out = main.runsOutAt;
  const resets = formatMoment(main.resetsAt, now);
  return (
    <>
      <span className={styles.room} style={span(now, out ?? main.resetsAt)}>
        <span>{Math.round(100 - main.usedPercent)}% left</span>
      </span>
      {out !== null && out < end && (
        <span
          className={styles.out}
          style={span(out, main.resetsAt)}
          title={`Out for ${formatDuration(main.resetsAt - out)}`}
        >
          <span>Out</span>
        </span>
      )}
      {main.resetsAt < end && (
        <span
          className={styles.room}
          data-next=""
          style={span(main.resetsAt, end)}
          title={`A new ${main.kind === "session" ? "session" : main.kind} starts ${resets}`}
        />
      )}
      <span className={styles.forecastText} style={{ left: percent(nowShare) }}>
        {out === null
          ? `resets ${resets}`
          : out <= now
            ? `out until ${resets}`
            : `out ${formatForecast(out, now)}, resets ${resets}`}
      </span>
    </>
  );
}
