import { agentProviders, type AgentProvider } from "#schema";
import { useEffect, useId, useMemo, useState } from "react";

import { api } from "../api";
import appStyles from "../App.module.css";
import { providerVisible, useAgentVisibility } from "../board/agent-visibility";
import { ProviderMark, RefreshIcon } from "../board/icons";
import { Modal } from "../board/Modal";
import { errorMessage, providerLabels } from "../board/task-display";
import {
  formatCost,
  formatMetric,
  formatPeriod,
  formatShare,
  formatTokens,
  metricValue,
  summarizeUsage,
  usageTypes,
  type UsageMetric,
  type UsageRange,
  type UsageReport,
  type UsageType,
} from "./usage-data";
import styles from "./Usage.module.css";
import { seriesColor, UsageChart } from "./UsageChart";
import { UsageLimits } from "./UsageLimits";

const ranges: { value: UsageRange; label: string }[] = [
  { value: "24h", label: "Past 24h" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
];
const views: { value: UsageMetric | "limits"; label: string }[] = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
  { value: "limits", label: "Limits" },
];
/** Agents whose session logs hold token counts. */
const loggedProviders: AgentProvider[] = ["claude", "codex", "opencode"];
const typeLabels: Record<UsageType, string> = {
  input: "Input",
  cacheRead: "Cache read",
  cacheWrite: "Cache write",
  output: "Output",
};
const estimateHint =
  "What these tokens would cost at public API prices. A subscription is not billed this way.";

const plural = (count: number, noun: string) =>
  `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;

/** Buttons that choose one of a few values. */
function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className={styles.choices} role="group" aria-label={label}>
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

/** Token use and estimated cost across the agents on this device, and their account limits. */
export function UsageDialog({ onClose }: { onClose: () => void }) {
  const visibility = useAgentVisibility();
  const [range, setRange] = useState<UsageRange>("30d");
  const [view, setView] = useState<UsageMetric | "limits">("cost");
  const [provider, setProvider] = useState<AgentProvider | "">("");
  const [revision, setRevision] = useState(0);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .call("usage.report", { range })
      .then((next) => {
        if (cancelled) return;
        setReport(next);
        setError(null);
      })
      .catch((reason) => {
        if (!cancelled) setError(errorMessage(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range, revision]);

  const limitProviders = agentProviders.filter(
    (item) => item !== "custom" && providerVisible(visibility, item),
  );
  const choices = view === "limits" ? limitProviders : loggedProviders;
  // An agent without logs can be chosen under Limits only.
  const chosen = provider && choices.includes(provider) ? provider : null;

  return (
    <Modal
      title="Usage"
      busy={false}
      onClose={onClose}
      className={styles.dialog}
      actions={
        <>
          <select
            className={styles.providerSelect}
            aria-label="Agent"
            value={chosen ?? ""}
            onChange={(event) => setProvider(event.target.value as AgentProvider | "")}
          >
            <option value="">All agents</option>
            {choices.map((item) => (
              <option key={item} value={item}>
                {providerLabels[item]}
              </option>
            ))}
          </select>
          {view !== "limits" && (
            <Choices label="Time range" options={ranges} value={range} onChange={setRange} />
          )}
          <Choices label="Show" options={views} value={view} onChange={setView} />
          <button
            type="button"
            className={appStyles.iconButton}
            aria-label="Refresh usage"
            title="Refresh usage"
            disabled={loading}
            onClick={() => setRevision((value) => value + 1)}
          >
            <RefreshIcon className={loading ? appStyles.spinning : undefined} />
          </button>
        </>
      }
    >
      <div className={styles.body}>
        {view === "limits" ? (
          <UsageLimits providers={chosen ? [chosen] : limitProviders} revision={revision} />
        ) : (
          <>
            {error && (
              <p role="alert" className={appStyles.error}>
                {error}
              </p>
            )}
            {report ? (
              // The last report stays while another loads, so nothing jumps.
              <div className={styles.report} aria-busy={loading}>
                <UsageDetails report={report} provider={chosen} metric={view} />
              </div>
            ) : (
              !error && (
                <p role="status" className={styles.dim}>
                  Reading session logs…
                </p>
              )
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

export function UsageDetails({
  report,
  provider,
  metric,
}: {
  report: UsageReport;
  provider: AgentProvider | null;
  metric: UsageMetric;
}) {
  const { range } = report;
  const periodName = range === "24h" ? "Hour" : "Day";
  const [breakdown, setBreakdown] = useState<"model" | "period">("model");
  const breakdownId = useId();
  const { total, sessions, providers, models, periods } = useMemo(
    () => summarizeUsage(report, provider, metric),
    [report, provider, metric],
  );
  const whole = metricValue(total, metric);
  const unreadable = report.unreadable.filter((item) => !provider || item === provider);
  const warning = unreadable.length > 0 && (
    <p role="alert" className={styles.dim}>
      Could not read {unreadable.map((item) => providerLabels[item]).join(" or ")} session logs, so
      that usage is missing.
    </p>
  );
  if (total.tokenCount === 0)
    return (
      <>
        {warning}
        <p className={styles.dim}>No usage recorded on this device in this time.</p>
      </>
    );

  const byType = metric === "tokens" ? total.tokens : total.cost;
  const rows =
    breakdown === "model"
      ? models.map((item) => ({
          ...item,
          label: item.model,
          mark: <ProviderMark provider={item.provider} />,
          color: seriesColor(item.provider),
        }))
      : periods.map((item) => ({
          ...item,
          label: formatPeriod(item.period, range, true),
          mark: null,
          color: "",
        }));
  const largest = Math.max(...rows.map((row) => metricValue(row, metric)));

  return (
    <>
      {warning}
      <div className={styles.overview}>
        <section aria-label="Total and agents">
          <p className={styles.hero}>
            {metric === "tokens" ? formatTokens(total.tokenCount) : formatCost(total.costTotal)}
          </p>
          <p className={styles.dim}>
            {plural(sessions, "session")}
            {metric === "cost" && <span title={estimateHint}> · API estimate</span>}
          </p>
          <ul className={styles.providers}>
            {providers.map((item) => (
              <li key={item.key} className={seriesColor(item.provider)}>
                <span className={styles.provider}>
                  <i className={styles.dot} />
                  <ProviderMark provider={item.provider} />
                  <strong>{providerLabels[item.provider]}</strong>
                  <span className={styles.dim}>{plural(item.sessions, "session")}</span>
                </span>
                <span>
                  {metric === "tokens" ? formatTokens(item.tokenCount) : formatCost(item.costTotal)}
                </span>
                <span className={styles.dim}>
                  {formatShare(metricValue(item, metric), whole)} of {metric} ·{" "}
                  {metric === "tokens"
                    ? formatCost(item.costTotal)
                    : `${formatTokens(item.tokenCount)} tokens`}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <UsageChart
          title={`${range === "24h" ? "Hourly" : "Daily"} ${metric === "tokens" ? "processed tokens" : "cost"}`}
          range={range}
          metric={metric}
          periods={report.periods}
          providers={providers}
        />
      </div>

      <section>
        <h3 className={styles.heading}>Totals</h3>
        <dl className={styles.totals}>
          {(
            [
              ["Processed tokens", formatTokens(total.tokenCount), "All input and output"],
              ["Cached input", formatTokens(total.tokens.cacheRead), "Input read from the cache"],
              ["Uncached input", formatTokens(total.tokens.input), "Excludes cache writes"],
              ["Output", formatTokens(total.tokens.output), "Includes reasoning"],
              [
                "Cache savings",
                total.cost ? formatCost(total.cacheSavings) : "—",
                "What cached input would have cost uncached, less what it did cost",
              ],
            ] as const
          ).map(([label, value, hint]) => (
            <div key={label} title={hint}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {byType && (
        <section>
          <h3 className={styles.heading}>{metric === "tokens" ? "Tokens" : "Cost"} by type</h3>
          <div className={styles.typeBar} aria-hidden="true">
            {usageTypes.map(
              (type) =>
                byType[type] > 0 && (
                  <span
                    key={type}
                    data-type={type}
                    style={{ flexGrow: byType[type] / whole }}
                    title={`${typeLabels[type]}: ${formatMetric(byType[type], metric)} (${formatShare(byType[type], whole)})`}
                  />
                ),
            )}
          </div>
          <ul className={styles.typeLegend}>
            {usageTypes.map((type) => (
              <li key={type}>
                <i data-type={type} />
                <span className={styles.dim}>{typeLabels[type]}</span>
                {formatMetric(byType[type], metric)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <div className={styles.breakdownHeader}>
          <h3 id={breakdownId} className={styles.heading}>
            Breakdown
          </h3>
          <Choices
            label="Break down by"
            options={[
              { value: "model", label: "Model" },
              { value: "period", label: periodName },
            ]}
            value={breakdown}
            onChange={setBreakdown}
          />
        </div>
        <table className={styles.breakdown} aria-labelledby={breakdownId}>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">{breakdown === "model" ? "Model" : periodName}</th>
              <th scope="col">Cost</th>
              <th scope="col">Share</th>
              <th scope="col">Tokens</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={row.key}>
                <td className={styles.dim}>{index + 1}</td>
                <th scope="row">
                  <span className={styles.provider}>
                    {row.mark}
                    {row.label}
                  </span>
                  <span
                    className={`${styles.rowBar} ${row.color}`}
                    style={{ width: largest > 0 ? (metricValue(row, metric) / largest) * 240 : 0 }}
                  />
                </th>
                <td title={row.costTotal === null ? "No known price" : undefined}>
                  {formatCost(row.costTotal)}
                </td>
                <td className={styles.dim}>{formatShare(metricValue(row, metric), whole)}</td>
                <td className={styles.dim}>{formatTokens(row.tokenCount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <p className={styles.note}>
        From the Claude Code, Codex, and OpenCode session logs on this device, including sessions
        started outside Bottleneck. Costs are estimates at public API prices from{" "}
        {report.prices.source === "models.dev" ? "models.dev" : "Bottleneck's built-in list"} (
        {new Date(report.prices.updatedAt).toLocaleDateString([], {
          month: "short",
          day: "numeric",
          year: "numeric",
        })}
        ), not a bill.
        {total.unpricedTokens > 0 &&
          ` ${formatTokens(total.unpricedTokens)} tokens have no known price and are left out of the cost.`}
      </p>
    </>
  );
}
