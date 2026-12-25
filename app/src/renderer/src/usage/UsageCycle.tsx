import type { AgentProvider } from "#schema";

import { providerLabels } from "../board/task-display";
import {
  formatDay,
  formatHour,
  formatUsage,
  metricValue,
  usageCurve,
  type PeriodUsage,
  type UsageMetric,
} from "./usage-data";
import {
  dayMs,
  formatDuration,
  formatMoment,
  projectedPercent,
  usageLevel,
  windowLabels,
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
  periods,
  metric,
  now,
  chosen,
  onChoose,
}: {
  provider: AgentProvider;
  window: LimitWindow | null;
  startsAt: number;
  /** Use on this device, oldest first: by hour for a five-hour limit, else by local day. */
  periods: PeriodUsage[];
  metric: UsageMetric;
  now: number;
  /** The start of the chosen period. */
  chosen: number | null;
  onChoose: (start: number) => void;
}) {
  const hourly = window?.kind === "session";
  const formatPeriod = hourly ? formatHour : formatDay;
  const end = window?.resetsAt ?? now;
  const used = window?.usedPercent ?? 100;
  // Unpriced models can still show when they were used.
  const shape = periods.some((period) => metricValue(period, metric) > 0) ? metric : "tokens";
  const curve = usageCurve(
    periods.map((period) => ({ start: period.start, value: metricValue(period, shape) })),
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
  // Without logs there is nothing to show for a period.
  const segments = (curve ? periods : []).flatMap((period, index) => {
    const from = Math.max(period.start, startsAt);
    const to = Math.min(periods[index + 1]?.start ?? now, now);
    return to > from ? [{ period, from, to }] : [];
  });

  return (
    <div className={styles.cycle}>
      {window && (
        <p className={styles.cycleTitle}>
          <strong>{windowLabels[window.kind]}</strong>
          <b data-level={usageLevel(used)}>{Math.round(100 - used)}% left</b>
          <span>resets {formatMoment(window.resetsAt, now)}</span>
        </p>
      )}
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
        <div
          role="group"
          aria-label={`${providerLabels[provider]}: show one ${hourly ? "hour" : "day"}`}
        >
          {segments.map(({ period, from, to }) => {
            const reached = curve?.find((point) => point.at === to)?.percent;
            const facts = [
              formatUsage(period, metric),
              ...(window && reached !== undefined
                ? [`${Math.round(100 - reached)}% left ${to === now ? "now" : "at the end"}`]
                : []),
            ];
            return (
              <button
                key={period.start}
                type="button"
                className={styles.periodButton}
                style={{ left: percent(x(from)), width: percent(x(to) - x(from)) }}
                aria-pressed={period.start === chosen}
                aria-label={`${formatPeriod(period.start)}: ${facts.join(", ")}`}
                onClick={() => onChoose(period.start)}
              >
                <span
                  className={styles.tooltip}
                  // A five-hour chart is at the left edge, so there is only room to its right.
                  data-side={!hourly && x(to) > 0.7 ? "left" : "right"}
                >
                  <span className={styles.dim}>{formatPeriod(period.start)}</span>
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
        {axisTicks(startsAt, end).map(({ at, label }) => (
          <span key={at} style={{ left: percent(x(at)) }}>
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Local times to label: every second hour of a session, each day of a week, or each week of a month. */
function axisTicks(start: number, end: number): { at: number; label: string }[] {
  const length = end - start;
  const hourly = length < dayMs;
  const weekly = length > 8 * dayMs;
  const tick = new Date(start);
  if (hourly) tick.setMinutes(0, 0, 0);
  else tick.setHours(0, 0, 0, 0);
  const advance = (count: number) =>
    hourly ? tick.setHours(tick.getHours() + count) : tick.setDate(tick.getDate() + count);
  if (tick.getTime() < start) advance(1);
  const ticks: { at: number; label: string }[] = [];
  // A label at the very end would run past the chart.
  while (tick.getTime() < end - length * 0.03) {
    ticks.push({
      at: tick.getTime(),
      label: hourly
        ? tick.toLocaleTimeString([], { hour: "numeric" })
        : tick.toLocaleDateString(
            [],
            weekly ? { month: "short", day: "numeric" } : { weekday: "short" },
          ),
    });
    advance(hourly ? 2 : weekly ? 7 : 1);
  }
  return ticks;
}
