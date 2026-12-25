import type { AgentProvider } from "#schema";
import { useState, type KeyboardEvent, type PointerEvent } from "react";

import { providerLabels } from "../board/task-display";
import styles from "./Usage.module.css";
import {
  axisTicks,
  formatMetric,
  formatPeriod,
  smoothPath,
  type ProviderUsage,
  type UsageMetric,
  type UsageRange,
} from "./usage-data";

const providerColors: Partial<Record<AgentProvider, string | undefined>> = {
  claude: styles.claude,
  codex: styles.codex,
  opencode: styles.opencode,
};
/** Sets `--series`, the agent's color, which stays the same whatever is filtered. */
export const seriesColor = (provider: AgentProvider): string => providerColors[provider] ?? "";

// The plot stretches to the space it has; lines keep their thickness.
const width = 1000;
const height = 200;

/** A line for each agent across the report's periods. Hover or use the arrow keys for values. */
export function UsageChart({
  title,
  range,
  metric,
  periods,
  providers,
}: {
  title: string;
  range: UsageRange;
  metric: UsageMetric;
  periods: number[];
  providers: ProviderUsage[];
}) {
  const [active, setActive] = useState<number | null>(null);
  const last = periods.length - 1;
  const index = active === null ? null : Math.min(active, last);
  const ticks = axisTicks(Math.max(0, ...providers.flatMap((item) => item.series)));
  const top = ticks.at(-1) || 1;
  const left = (position: number) => (last > 0 ? position / last : 0);
  const labels = [...new Set([0, Math.floor(last / 2), last])];

  function follow(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const position = Math.round(((event.clientX - box.left) / box.width) * last);
    setActive(Math.max(0, Math.min(last, position)));
  }
  function step(event: KeyboardEvent) {
    const next = {
      ArrowLeft: Math.max(0, (index ?? last + 1) - 1),
      ArrowRight: Math.min(last, (index ?? last - 1) + 1),
      Home: 0,
      End: last,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
  }

  return (
    <figure className={styles.chart}>
      <figcaption className={styles.heading}>{title}</figcaption>
      <div className={styles.plotArea}>
        {ticks.map((tick) => (
          <div key={tick} className={styles.tick} style={{ bottom: `${(tick / top) * 100}%` }}>
            <span>{tick === 0 ? "0" : formatMetric(tick, metric)}</span>
          </div>
        ))}
        <div
          className={styles.plot}
          tabIndex={0}
          role="group"
          aria-label={`${title}. Use the arrow keys to read each ${range === "24h" ? "hour" : "day"}.`}
          onPointerMove={follow}
          onPointerLeave={() => setActive(null)}
          onBlur={() => setActive(null)}
          onKeyDown={step}
        >
          <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
            {providers.map(({ provider, series }) => {
              const line = smoothPath(
                series.map((value, position) => [
                  left(position) * width,
                  height - (value / top) * height,
                ]),
              );
              return (
                <g key={provider} className={seriesColor(provider)}>
                  <path className={styles.area} d={`${line}V${height}H0Z`} />
                  <path className={styles.line} d={line} />
                </g>
              );
            })}
          </svg>
          {index !== null && (
            <>
              <div className={styles.crosshair} style={{ left: `${left(index) * 100}%` }} />
              {providers.map(({ provider, series }) => (
                <div
                  key={provider}
                  className={`${styles.point} ${seriesColor(provider)}`}
                  style={{
                    left: `${left(index) * 100}%`,
                    bottom: `${((series[index] ?? 0) / top) * 100}%`,
                  }}
                />
              ))}
              <div
                className={styles.tooltip}
                role="status"
                data-side={left(index) > 0.5 ? "left" : "right"}
                style={{ left: `${left(index) * 100}%` }}
              >
                <span className={styles.dim}>{formatPeriod(periods[index]!, range, true)}</span>
                {providers.map(({ provider, series }) => (
                  <span key={provider} className={`${styles.tooltipRow} ${seriesColor(provider)}`}>
                    <i className={styles.lineKey} />
                    <strong>{formatMetric(series[index] ?? 0, metric)}</strong>
                    <span className={styles.dim}>{providerLabels[provider]}</span>
                  </span>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div className={styles.periodLabels} aria-hidden="true">
        {labels.map((position) => (
          <span key={position} style={{ left: `${left(position) * 100}%` }}>
            {formatPeriod(periods[position]!, range)}
          </span>
        ))}
      </div>
    </figure>
  );
}
