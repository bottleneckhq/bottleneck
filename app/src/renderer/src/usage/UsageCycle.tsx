import type { AgentProvider } from "#schema";

import { providerLabels } from "../board/task-display";
import {
  formatDay,
  formatUsage,
  metricValue,
  usageCurve,
  type DayUsage,
  type UsageMetric,
} from "./usage-data";
import {
  dayMs,
  formatDuration,
  formatMoment,
  projectedPercent,
  type LimitWindow,
} from "./usage-limits";
import styles from "./Usage.module.css";

const percent = (share: number) => `${share * 100}%`;

/**
 * What is left of an agent's limit, from full at the start of its cycle to the reset.
 * Without a limit nothing runs down, so its use since `startsAt` adds up instead.
 */
export function UsageCycle({
  provider,
  window,
  startsAt,
  days,
  metric,
  now,
  chosenDay,
  onChooseDay,
}: {
  provider: AgentProvider;
  window: LimitWindow | null;
  startsAt: number;
  /** Use on this device by local day, oldest first and ending with today. */
  days: DayUsage[];
  metric: UsageMetric;
  now: number;
  chosenDay: number | null;
  onChooseDay: (day: number) => void;
}) {
  const end = window?.resetsAt ?? now;
  const used = window?.usedPercent ?? 100;
  // A session is shorter than the days its use is counted in.
  const counted = window?.kind === "session" ? [] : days;
  // Unpriced models can still show when they were used.
  const shape = counted.some((day) => metricValue(day, metric) > 0) ? metric : "tokens";
  const curve = usageCurve(
    counted.map((day) => ({ start: day.day, value: metricValue(day, shape) })),
    startsAt,
    now,
    used,
  );
  const points = curve ?? [
    { at: startsAt, percent: 0 },
    { at: now, percent: used },
  ];
  const x = (at: number) => Math.min(1, Math.max(0, (at - startsAt) / (end - startsAt)));
  // SVG counts down from the top, as a limit does, so the share used is the distance from it.
  const y = (share: number) => (window ? share : 100 - share);
  const path = points
    .map((point, index) => `${index ? "L" : "M"}${x(point.at) * 1000},${y(point.percent)}`)
    .join("");
  const projected = window && projectedPercent(window, now);
  const out = window?.runsOutAt ?? null;
  // Without logs there is nothing to show for a day.
  const segments = (curve ? counted : []).flatMap((day, index) => {
    const from = Math.max(day.day, startsAt);
    const to = Math.min(counted[index + 1]?.day ?? now, now);
    return to > from ? [{ day, from, to }] : [];
  });

  return (
    <div className={styles.cycle}>
      <div className={styles.plot}>
        {window && (
          <>
            <span className={styles.gridline} style={{ bottom: "100%" }}>
              <span>100%</span>
            </span>
            <span className={styles.gridline} style={{ bottom: "50%" }}>
              <span>50%</span>
            </span>
          </>
        )}
        <span className={styles.gridline} style={{ bottom: 0 }}>
          {window && <span>0%</span>}
        </span>
        {window && out !== null && (
          <span
            className={styles.out}
            style={{ left: percent(x(out)), right: 0 }}
            title={`Out for ${formatDuration(window.resetsAt - out)}`}
          >
            <span>Out</span>
          </span>
        )}
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
          <path className={styles.area} d={`${path}V100H0Z`} />
          <path className={styles.line} data-average={curve ? undefined : ""} d={path} />
          {projected !== null && (
            <path
              className={styles.projection}
              d={`M${x(now) * 1000},${y(used)}L${x(out ?? end) * 1000},${y(projected)}`}
            />
          )}
        </svg>
        {window && (
          <>
            <i className={styles.now} style={{ left: percent(x(now)) }} aria-hidden="true">
              <span>now</span>
            </i>
            <i
              className={styles.point}
              style={{ left: percent(x(now)), bottom: `${100 - used}%` }}
              aria-hidden="true"
            />
          </>
        )}
        <div role="group" aria-label={`${providerLabels[provider]}: show one day`}>
          {segments.map(({ day, from, to }) => {
            const reached = curve?.find((point) => point.at === to)?.percent;
            const today = to === now;
            const facts = [
              formatUsage(day, metric),
              ...(window && reached !== undefined
                ? [`${Math.round(100 - reached)}% left ${today ? "now" : "at the end"}`]
                : []),
            ];
            return (
              <button
                key={day.day}
                type="button"
                className={styles.dayButton}
                style={{ left: percent(x(from)), width: percent(x(to) - x(from)) }}
                aria-pressed={day.day === chosenDay}
                aria-label={`${formatDay(day.day)}: ${facts.join(", ")}`}
                onClick={() => onChooseDay(day.day)}
              >
                <span className={styles.tooltip} data-side={x(to) > 0.7 ? "left" : "right"}>
                  <span className={styles.dim}>{formatDay(day.day)}</span>
                  {facts.map((fact) => (
                    <span key={fact}>{fact}</span>
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className={styles.axis} aria-hidden="true">
        {axisTicks(startsAt, end).map((tick) => (
          <span key={tick} style={{ left: percent(x(tick)) }}>
            {end - startsAt > 8 * dayMs
              ? new Date(tick).toLocaleDateString([], { month: "short", day: "numeric" })
              : new Date(tick).toLocaleDateString([], { weekday: "short" })}
          </span>
        ))}
        <span data-end="">{window ? `resets ${formatMoment(window.resetsAt, now)}` : "now"}</span>
      </div>
    </div>
  );
}

/** Local midnights to label: each day of a week, or each week of a month. */
function axisTicks(start: number, end: number): number[] {
  const step = end - start > 8 * dayMs ? 7 : 1;
  const ticks: number[] = [];
  const day = new Date(start);
  day.setHours(0, 0, 0, 0);
  if (day.getTime() < start) day.setDate(day.getDate() + 1);
  // The end of the axis is kept clear for the reset time.
  while (day.getTime() < end - (end - start) * 0.18) {
    ticks.push(day.getTime());
    day.setDate(day.getDate() + step);
  }
  return ticks;
}
