import { agentProviders, type AgentProvider, type Project, type Task } from "#schema";
import { useState } from "react";

import appStyles from "../App.module.css";
import { providerVisible, useAgentVisibility } from "../board/agent-visibility";
import { RefreshIcon } from "../board/icons";
import { Modal } from "../board/Modal";
import { providerLabels } from "../board/task-display";
import {
  formatTokens,
  rangeNames,
  sumUsage,
  type UsageMetric,
  type UsageRange,
  type UsageReport,
} from "./usage-data";
import { useLimitReports, useUsageReport } from "./use-usage";
import styles from "./Usage.module.css";
import { UsageCost } from "./UsageCost";
import { UsageLimits } from "./UsageLimits";
import { UsageWork } from "./UsageWork";

type View = "limits" | "cost" | "work";
const views: { value: View; label: string }[] = [
  { value: "limits", label: "Limits" },
  { value: "cost", label: "Cost" },
  { value: "work", label: "Work" },
];
const metrics: { value: UsageMetric; label: string }[] = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
];
const ranges: { value: UsageRange; label: string }[] = [
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "90d", label: "90d" },
  { value: "1y", label: "Year" },
];

/** Buttons that choose one of a few values. */
function Choices<T extends string>({
  label,
  showLabel = false,
  options,
  value,
  onChange,
}: {
  label: string;
  /** For choices that could be mistaken for tabs. */
  showLabel?: boolean;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className={styles.choices} role="group" aria-label={label}>
      {showLabel && <span aria-hidden="true">{label}</span>}
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** How long each agent's limit lasts, what use would cost, and which tasks it went on. */
export function UsageDialog({
  selected,
  tasks,
  projects,
  onOpenTask,
  onClose,
}: {
  /** The agent new tasks use, which is listed first. */
  selected: AgentProvider;
  tasks: Task[];
  projects: Project[];
  onOpenTask: (id: string) => void;
  onClose: () => void;
}) {
  const visibility = useAgentVisibility();
  const [view, setView] = useState<View>("limits");
  const [metric, setMetric] = useState<UsageMetric>("cost");
  const [chosenRange, setChosenRange] = useState<UsageRange>("30d");
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(Date.now);
  // Long enough to cover the current cycle of a weekly or monthly limit.
  const range = view === "limits" ? "30d" : chosenRange;
  const { report, loading, error } = useUsageReport(range, revision);
  // Hours, for the five-hour limits.
  const { report: hours } = useUsageReport("24h", revision);
  const limitReports = useLimitReports(
    agentProviders.filter(
      (provider) => provider !== "custom" && providerVisible(visibility, provider),
    ),
    revision,
  );

  return (
    <Modal
      title="Usage"
      busy={false}
      onClose={onClose}
      className={styles.dialog}
      actions={
        <>
          <Choices label="View" options={views} value={view} onChange={setView} />
          <span className={styles.headerSpace} />
          {view === "work" && (
            <Choices
              label="Rank by"
              showLabel
              options={metrics}
              value={metric}
              onChange={setMetric}
            />
          )}
          {view !== "limits" && (
            <Choices
              label="Time range"
              options={ranges}
              value={chosenRange}
              onChange={setChosenRange}
            />
          )}
          <button
            type="button"
            className={appStyles.iconButton}
            aria-label="Refresh usage"
            title="Refresh usage"
            disabled={loading}
            onClick={() => {
              setNow(Date.now());
              setRevision((value) => value + 1);
            }}
          >
            <RefreshIcon className={loading ? appStyles.spinning : undefined} />
          </button>
        </>
      }
    >
      <div className={styles.body}>
        {error && (
          <p role="alert" className={appStyles.error}>
            {error}
          </p>
        )}
        {report && report.unreadable.length > 0 && (
          <p role="alert" className={styles.dim}>
            Could not read {report.unreadable.map((item) => providerLabels[item]).join(" or ")}{" "}
            session logs, so that usage is missing.
          </p>
        )}
        {view === "limits" ? (
          <UsageLimits
            selected={selected}
            report={report?.range === "30d" ? report : null}
            hours={hours}
            limitReports={limitReports}
            now={now}
          />
        ) : (
          report && (
            // The last report stays while another loads, so nothing jumps.
            <div className={styles.report} aria-busy={report.range !== range}>
              {view === "cost" ? (
                <UsageCost report={report} />
              ) : (
                <UsageWork
                  report={report}
                  tasks={tasks}
                  projects={projects}
                  metric={metric}
                  onOpenTask={onOpenTask}
                />
              )}
            </div>
          )
        )}
        {!report && !error && (
          <p role="status" className={styles.dim}>
            Reading session logs…
          </p>
        )}
        {report && <UsageNote report={report} limits={view === "limits"} />}
      </div>
    </Modal>
  );
}

/** Where the figures come from and what they leave out. */
function UsageNote({ report, limits }: { report: UsageReport; limits: boolean }) {
  if (limits)
    return (
      <p className={styles.note}>
        Lines end at what each agent reports is left. Their shape and each model&rsquo;s share come
        from estimated cost in the Claude Code, Codex, and OpenCode session logs on this device, and
        forecasts assume the average pace so far.
      </p>
    );
  const { unpricedTokens } = sumUsage(report.usage);
  const updated = new Date(report.prices.updatedAt).toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return (
    <p className={styles.note}>
      Usage comes from the Claude Code, Codex, and OpenCode session logs on this device.{" "}
      {report.range === "1y" &&
        "Bottleneck saves the totals, so they stay after an agent deletes its logs. Usage from logs deleted before it could save them is missing. "}
      Costs are estimates at public API prices from{" "}
      {report.prices.source === "models.dev" ? "models.dev" : "Bottleneck's built-in list"} (
      {updated}), not a bill.
      {unpricedTokens > 0 &&
        ` In the past ${rangeNames[report.range]}, ${formatTokens(unpricedTokens)} tokens had no known price and are left out of the cost.`}
    </p>
  );
}
