import { DEFAULT_WORKFLOW_ID, DEFAULT_WORKFLOW_NAME } from "#schema";
import { useState } from "react";

import styles from "../App.module.css";
import { describeColumn } from "../../../shared/board-layout";
import { allWorkflows } from "../../../shared/workflows";
import { StatusBadge } from "./StatusBadge";
import { errorMessage } from "./task-display";
import type { BoardState } from "./use-board";

/** Settings → Board: the workflows, what their columns do, and which projects use each. */
export function BoardSettings({
  board,
  onEdit,
}: {
  board: Pick<
    BoardState,
    | "layout"
    | "workflows"
    | "assignments"
    | "projects"
    | "projectGroups"
    | "busy"
    | "assignWorkflow"
  >;
  onEdit: (workflowId: string, create: boolean) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const workflows = allWorkflows(board);
  const nameOf = (id: string | undefined) =>
    workflows.find((item) => item.id === id)?.name ?? DEFAULT_WORKFLOW_NAME;

  /** A row that picks the workflow of a project or group. `inherited` is what it uses without one. */
  function choice(kind: "project" | "group", id: string, name: string, inherited: string) {
    const chosen = board.assignments[kind === "project" ? "projects" : "groups"][id];
    const known = workflows.some((item) => item.id === chosen);
    return (
      <label
        key={id}
        className={`${styles.limitField} ${kind === "project" && inherited !== "" ? styles.groupedProject : ""}`}
      >
        <span className={styles.agentModeText}>
          <span>{name}</span>
          {kind === "group" && <small>Project group</small>}
        </span>
        <select
          className={styles.agentSearchSelect}
          aria-label={`Workflow for ${name}`}
          value={known && (inherited || chosen !== DEFAULT_WORKFLOW_ID) ? chosen : ""}
          disabled={board.busy}
          onChange={(event) => {
            setError(null);
            board
              .assignWorkflow({ kind, id }, event.target.value || null)
              .catch((reason) => setError(errorMessage(reason)));
          }}
        >
          {/* Without a group, not choosing and choosing Default are the same. */}
          <option value="">{inherited || DEFAULT_WORKFLOW_NAME}</option>
          {workflows
            .filter((item) => inherited || item.id !== DEFAULT_WORKFLOW_ID)
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
        </select>
      </label>
    );
  }

  const grouped = new Set(board.projectGroups.flatMap(({ projectIds }) => projectIds));
  return (
    <div className={styles.form}>
      <p className={styles.help}>
        A workflow is a set of columns, what happens when a card moves, and the buttons on its
        tasks. Workflows can share columns, so All projects shows every task on one board.
      </p>
      {workflows.map((workflow) => (
        <details
          key={workflow.id}
          className={styles.agentSettingsCard}
          open={workflows.length === 1 ? true : undefined}
        >
          <summary className={styles.workflowSummary}>
            <span className={styles.agentModeText}>
              <span>{workflow.name}</span>
              <small>{workflow.layout.columns.map(({ name }) => name).join(" → ")}</small>
            </span>
            <button
              type="button"
              aria-label={`Edit ${workflow.name}`}
              onClick={(event) => {
                // The row also opens and closes on a click.
                event.preventDefault();
                onEdit(workflow.id, false);
              }}
            >
              Edit
            </button>
          </summary>
          {workflow.layout.columns.map((column) => (
            <div key={column.id} className={styles.limitField}>
              <span className={styles.agentModeText}>
                <span>
                  <StatusBadge status={column.tone} label={column.name} />
                </span>
                <small>{describeColumn(workflow.layout, column)}</small>
              </span>
            </div>
          ))}
        </details>
      ))}
      <div className={styles.formFooter}>
        <button type="button" onClick={() => onEdit(DEFAULT_WORKFLOW_ID, true)}>
          New workflow
        </button>
      </div>
      {workflows.length > 1 && (
        <>
          <p className={styles.help}>
            Choose a workflow for a group, or for one project even if it is in a group. A project
            without its own uses its group&apos;s, then {DEFAULT_WORKFLOW_NAME}. Changing this never
            starts or stops an agent. Cards in a column the new workflow doesn&apos;t have move to
            the column for their status.
          </p>
          <div className={styles.agentSettingsCard} role="group" aria-label="Project workflows">
            {board.projectGroups.flatMap((group) => [
              choice("group", group.id, group.name, ""),
              ...board.projects
                .filter(({ id }) => group.projectIds.includes(id))
                .map(({ id, name }) =>
                  choice(
                    "project",
                    id,
                    name,
                    `Same as group (${nameOf(board.assignments.groups[group.id])})`,
                  ),
                ),
            ])}
            {board.projects
              .filter(({ id }) => !grouped.has(id))
              .map(({ id, name }) => choice("project", id, name, ""))}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
