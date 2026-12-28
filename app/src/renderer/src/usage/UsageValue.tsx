import { useState } from "react";

import { ModelLines } from "./ModelLines";
import {
  formatCost,
  formatDay,
  formatHour,
  formatTokens,
  pricedMetric,
  rangeNames,
  sumUsage,
  usageByModel,
  usageByPeriod,
  type UsageReport,
  type UsageRow,
} from "./usage-data";
import styles from "./Usage.module.css";
import { UsageCalendar } from "./UsageCalendar";
import { UsageColumns } from "./UsageColumns";

/** What use would cost at API prices, when it happened, and what it went on. */
export function UsageValue({ report }: { report: UsageReport }) {
  const [choice, setChoice] = useState<number | null>(null);
  const total = sumUsage(report.usage);
  if (total.tokenCount === 0)
    return <p className={styles.dim}>No usage recorded on this device in this time.</p>;

  const hourly = report.range === "24h";
  const periods = usageByPeriod(report);
  const metric = pricedMetric(periods);
  // Another range can lack the chosen hour or day.
  const chosen = choice !== null && report.periods.includes(choice) ? choice : null;
  const rows = chosen === null ? report.usage : report.usage.filter((row) => row.period === chosen);
  // Days without use can be days whose logs were gone before their totals were saved, so they don't count toward the average.
  const active = periods.filter(({ tokenCount }) => tokenCount > 0).length;
  const Chart = report.range === "1y" ? UsageCalendar : UsageColumns;

  return (
    <>
      <div className={styles.headline}>
        <div>
          <strong>
            {metric === "cost" ? formatCost(total.cost) : formatTokens(total.tokenCount)}
          </strong>
          <span className={styles.dim}>
            {metric === "cost" ? "at API prices" : "tokens"}, past {rangeNames[report.range]}
          </span>
        </div>
        <dl>
          {metric === "cost" && (
            <>
              <div>
                <dt>{hourly ? "Average active hour" : "Average active day"}</dt>
                <dd>{formatCost((total.cost ?? 0) / active)}</dd>
              </div>
              <div>
                <dt>Tokens</dt>
                <dd>{formatTokens(total.tokenCount)}</dd>
              </div>
            </>
          )}
          <div>
            <dt>Saved by caching</dt>
            <dd>{formatCost(costParts(report.usage).cacheSavings)}</dd>
          </div>
        </dl>
      </div>
      <Chart
        periods={periods}
        metric={metric}
        hourly={hourly}
        chosen={chosen}
        onChoose={(start) => setChoice(start === chosen ? null : start)}
      />
      <CostDetail
        rows={rows}
        title={chosen === null ? null : (hourly ? formatHour : formatDay)(chosen)}
        hint={`Click ${hourly ? "an hour" : "a day"} to see it alone`}
        onClear={() => setChoice(null)}
      />
    </>
  );
}

const costParts = (rows: readonly UsageRow[]) => {
  const parts = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cacheSavings: 0 };
  for (const { cost } of rows)
    if (cost)
      for (const part of Object.keys(parts) as (keyof typeof parts)[]) parts[part] += cost[part];
  return parts;
};
const partLabels = [
  ["output", "Output"],
  ["cacheRead", "Cached input"],
  ["cacheWrite", "Cache writes"],
  ["input", "New input"],
] as const;

/** The models and kinds of token behind a cost. */
function CostDetail({
  rows,
  title,
  hint,
  onClear,
}: {
  rows: UsageRow[];
  /** The chosen hour or day, or null for the whole range. */
  title: string | null;
  hint: string;
  onClear: () => void;
}) {
  const parts = costParts(rows);
  const { cost } = sumUsage(rows);
  return (
    <section className={styles.costDetail} aria-live="polite">
      <p>
        {title === null ? (
          <span className={styles.faint}>{hint}</span>
        ) : (
          <>
            <strong>{title}</strong>
            <span className={styles.dim}>{rows.length > 0 ? formatCost(cost) : "No usage"}</span>
            <button type="button" className={styles.link} onClick={onClear}>
              Show all
            </button>
          </>
        )}
      </p>
      {rows.length > 0 && (
        <div>
          <h3 className={styles.heading}>By model</h3>
          <ModelLines models={usageByModel(rows, "cost")} />
        </div>
      )}
      {cost !== null && (
        <div>
          <h3 className={styles.heading}>By kind of token</h3>
          <ul className={styles.costParts}>
            {partLabels.map(([part, label]) => (
              <li key={part}>
                <span>{label}</span>
                <span>
                  <i style={{ width: `${(parts[part] / (cost || 1)) * 100}%` }} />
                </span>
                <span>{formatCost(parts[part])}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
