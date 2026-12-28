import { useState, type KeyboardEvent } from "react";

import { formatCost, formatTokens, type PeriodUsage } from "./usage-data";
import styles from "./Usage.module.css";

const facts = (period: PeriodUsage): string[] =>
  period.tokenCount > 0
    ? [formatCost(period.cost), `${formatTokens(period.tokenCount)} tokens`]
    : ["No usage"];

export const periodLabel = (period: PeriodUsage, format: (start: number) => string): string =>
  `${format(period.start)}: ${facts(period).join(", ")}`;

/** An hour's or day's figures, shown while its button is hovered or focused. */
export function PeriodTooltip({
  period,
  format,
  side,
}: {
  period: PeriodUsage;
  format: (start: number) => string;
  side: "left" | "right";
}) {
  return (
    <span className={styles.tooltip} data-side={side}>
      <span className={styles.dim}>{format(period.start)}</span>
      {facts(period).map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
    </span>
  );
}

/**
 * Makes a chart's buttons one Tab stop, since a year has hundreds. `steps` says how far each
 * arrow key moves. Starts at the last button, the newest.
 */
export function useRovingFocus(count: number, steps: Record<string, number>) {
  const [last, setLast] = useState<number | null>(null);
  // Another range can have fewer.
  const current = last !== null && last < count ? last : count - 1;
  return {
    group: {
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        const step = steps[event.key];
        if (!step || event.metaKey || event.ctrlKey || event.altKey) return;
        event.preventDefault();
        event.currentTarget.querySelectorAll("button")[current + step]?.focus();
      },
    },
    item: (index: number) => ({
      tabIndex: index === current ? 0 : -1,
      onFocus: () => setLast(index),
    }),
  };
}
