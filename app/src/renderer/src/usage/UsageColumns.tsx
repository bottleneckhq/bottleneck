import {
  formatDay,
  formatHour,
  formatTokens,
  metricValue,
  scaleTop,
  type PeriodUsage,
  type UsageMetric,
} from "./usage-data";
import styles from "./Usage.module.css";
import { PeriodTooltip, periodLabel, useRovingFocus } from "./period-button";

/** Any chart of a report's hours or days, which are buttons that choose one. */
export interface PeriodChartProps {
  /** Oldest first. */
  periods: PeriodUsage[];
  metric: UsageMetric;
  hourly: boolean;
  chosen: number | null;
  onChoose: (start: number) => void;
}

/** A column for each hour or day. */
export function UsageColumns({ periods, metric, hourly, chosen, onChoose }: PeriodChartProps) {
  const focus = useRovingFocus(periods.length, { ArrowLeft: -1, ArrowRight: 1 });
  const top = scaleTop(Math.max(...periods.map((period) => metricValue(period, metric))));
  const format = hourly ? formatHour : formatDay;
  // Counted back from now, so the newest column always has a label.
  const step = hourly ? 4 : periods.length > 60 ? 14 : periods.length > 7 ? 5 : 1;
  return (
    <div className={styles.columnChart}>
      <div className={styles.columnPlot}>
        {[1, 0.5, 0].map((share) => (
          <span key={share} className={styles.gridline} style={{ bottom: `${share * 100}%` }}>
            <span>{formatTick(top * share, metric)}</span>
          </span>
        ))}
        <div role="group" aria-label={hourly ? "Show one hour" : "Show one day"} {...focus.group}>
          {periods.map((period, index) => (
            <button
              key={period.start}
              type="button"
              className={styles.column}
              aria-pressed={period.start === chosen}
              aria-label={periodLabel(period, format)}
              onClick={() => onChoose(period.start)}
              {...focus.item(index)}
            >
              <i style={{ height: `${(metricValue(period, metric) / top) * 100}%` }} />
              <PeriodTooltip
                period={period}
                format={format}
                side={index > periods.length * 0.7 ? "left" : "right"}
              />
            </button>
          ))}
        </div>
      </div>
      <div className={styles.columnAxis} aria-hidden="true">
        {periods.map(({ start }, index) => (
          <span key={start}>
            {(periods.length - 1 - index) % step === 0 && (
              <span>{formatAxis(start, hourly, periods.length)}</span>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}

const formatTick = (value: number, metric: UsageMetric) =>
  metric === "tokens"
    ? formatTokens(value)
    : `$${value.toLocaleString("en-US", { maximumSignificantDigits: 3 })}`;

function formatAxis(start: number, hourly: boolean, count: number): string {
  const date = new Date(start);
  if (hourly) return date.toLocaleTimeString([], { hour: "numeric" });
  return date.toLocaleDateString(
    [],
    count > 7 ? { month: "short", day: "numeric" } : { weekday: "short" },
  );
}
