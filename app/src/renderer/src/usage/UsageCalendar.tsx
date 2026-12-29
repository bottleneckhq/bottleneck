import { usageLevels, type PeriodUsage } from "./usage-data";
import styles from "./Usage.module.css";
import { PeriodTooltip, periodLabel, useRovingFocus } from "./period-button";
import type { PeriodChartProps } from "./UsageColumns";

const formatYearDay = (day: number) =>
  new Date(day).toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });

/** A square for each day, in a column for each week from Sunday to Saturday. */
export function UsageCalendar({ periods, metric, chosen, onChoose }: PeriodChartProps) {
  const focus = useRovingFocus(periods.length, {
    ArrowUp: -1,
    ArrowDown: 1,
    ArrowLeft: -7,
    ArrowRight: 7,
  });
  const levels = usageLevels(periods, metric);
  const offset = new Date(periods[0]!.start).getDay();
  const weekOf = (index: number) => Math.floor((offset + index) / 7);
  const weeks = weekOf(periods.length - 1) + 1;
  return (
    <div className={styles.calendar}>
      <div
        className={styles.calendarGrid}
        style={{ gridTemplateColumns: `auto repeat(${weeks}, minmax(0, 1fr))` }}
        role="group"
        aria-label="Show one day"
        {...focus.group}
      >
        {monthLabels(periods, weekOf, weeks).map(({ start, week }) => (
          <span
            key={start}
            className={styles.calendarMonth}
            style={{ gridColumn: week + 2 }}
            aria-hidden="true"
          >
            {new Date(start).toLocaleDateString([], { month: "short" })}
          </span>
        ))}
        {[1, 3, 5].map((weekday) => (
          <span
            key={weekday}
            className={styles.calendarWeekday}
            style={{ gridRow: weekday + 2 }}
            aria-hidden="true"
          >
            {/* January 1, 2023 was a Sunday. */}
            {new Date(2023, 0, 1 + weekday).toLocaleDateString([], { weekday: "short" })}
          </span>
        ))}
        {periods.map((period, index) => (
          <button
            key={period.start}
            type="button"
            className={styles.calendarDay}
            style={{ gridRow: ((offset + index) % 7) + 2, gridColumn: weekOf(index) + 2 }}
            data-level={levels[index]}
            aria-pressed={period.start === chosen}
            aria-label={periodLabel(period, formatYearDay)}
            onClick={() => onChoose(period.start)}
            {...focus.item(index)}
          >
            <PeriodTooltip
              period={period}
              format={formatYearDay}
              side={weekOf(index) > weeks * 0.7 ? "left" : "right"}
            />
          </button>
        ))}
      </div>
      <p className={styles.calendarKey} aria-hidden="true">
        Less
        {[0, 1, 2, 3, 4].map((level) => (
          <i key={level} data-level={level} />
        ))}
        More
      </p>
    </div>
  );
}

/** The week each month starts in, without labels too close to the next one or to the edge. */
function monthLabels(
  periods: readonly PeriodUsage[],
  weekOf: (index: number) => number,
  weeks: number,
): { start: number; week: number }[] {
  const months = periods.flatMap(({ start }, index) =>
    index === 0 || new Date(start).getDate() === 1 ? [{ start, week: weekOf(index) }] : [],
  );
  return months.filter(({ week }, index) => (months[index + 1]?.week ?? weeks) - week >= 2);
}
