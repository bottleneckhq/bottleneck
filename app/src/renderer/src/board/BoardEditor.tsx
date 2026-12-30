import {
  DEFAULT_WORKFLOW_ID,
  DEFAULT_WORKFLOW_NAME,
  MAX_BOARD_COLUMNS,
  MAX_COLUMN_BUTTONS,
  MAX_COLUMN_INSTRUCTIONS_LENGTH,
  MAX_COLUMN_NAME_LENGTH,
  MAX_WORKFLOW_NAME_LENGTH,
  taskStatuses,
  uuidv7,
  type BoardColumn,
  type BoardLayout,
  type ButtonAction,
  type Task,
} from "#schema";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import app from "../App.module.css";
import {
  arrangeByWorkflow,
  buttonLabel,
  checkLayout,
  columnVisibility,
  conditionLabels,
  describeButton,
  findColumn,
  finishColumnIds,
  finishes,
  keepsRunningCards,
  landingLabels,
  layoutPresets,
  mainButton,
  presetLayout,
  stackSide,
  type LayoutIssue,
  type StackSide,
} from "../../../shared/board-layout";
import { shareColumns, type Workflow } from "../../../shared/workflows";
import {
  addButton,
  addColumn,
  addRule,
  buttonTargets,
  changeAction,
  chooseMainButton,
  columnsToShare,
  draftFromPreset,
  moveButton,
  moveColumn,
  raiseRule,
  removeColumn,
  reviewDraft,
  ruleConditions,
  setRules,
  stackColumn,
  updateColumn,
  type BoardDraft,
  type ColumnRules,
  type SharedColumn,
} from "./board-draft";
import styles from "./BoardEditor.module.css";
import { workflowRoutes } from "./board-workflow";
import { BoltIcon, CloseIcon, GripIcon, PlusIcon, TrashIcon } from "./icons";
import { StatusBadge } from "./StatusBadge";
import { errorMessage, statusLabels } from "./task-display";
import { arrivalLabels, WorkflowMap } from "./WorkflowMap";

const columnDragType = "application/x-bottleneck-column";
const buttonDragType = "application/x-bottleneck-task-button";

const arrivalHelp: Record<BoardColumn["arrival"]["action"], string> = {
  none: "The card moves, and its agent carries on as it was.",
  run: "Starts the agent. A card's first run uses its own prompt.",
  finish: "Marks the task done without merging. You are asked before unmerged changes are deleted.",
  stop: "Stops the agent and turns the task back into a draft.",
};

/** What a button does, in the order the editor offers them. */
const buttonActionLabels: [ButtonAction, string][] = [
  ["merge", "Merge"],
  ["finish", "Mark done"],
  ["run", "Run agent"],
  ["none", "Only move"],
  ["stop", "Stop agent"],
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const countCards = (count: number) => `${count} ${count === 1 ? "card" : "cards"}`;

/** Changes a workflow's columns and rules. Nothing applies until the user saves. */
export function BoardEditor({
  layout: saved,
  previous,
  replaces,
  tasks,
  initialColumnId,
  busy,
  workflow,
  others,
  usedBy,
  onOpen,
  onCreate,
  onDelete,
  onAssign,
  onDirtyChange,
  onSave,
  onClose,
}: {
  layout: BoardLayout;
  /** The layout before the last save, if any. */
  previous: BoardLayout | null;
  /** The saved layout can't be read or doesn't exist yet, so saving it unchanged helps. */
  replaces: boolean;
  /** The tasks that follow this workflow. */
  tasks: readonly Task[];
  initialColumnId: string | null;
  busy: boolean;
  workflow: { id: string; name: string; isNew: boolean };
  /** Every other saved workflow. */
  others: readonly Workflow[];
  /** The groups and projects set to use this workflow. */
  usedBy: readonly string[];
  /** Opens another workflow, dropping this one's changes. */
  onOpen: (id: string) => void;
  /** Starts a new workflow from this one's saved columns. */
  onCreate: () => void;
  onDelete: () => Promise<void>;
  onAssign: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSave: (
    layout: BoardLayout,
    moves: { from: string; to: string }[],
    name: string,
  ) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<BoardDraft>({ layout: saved, moves: {} });
  const [name, setName] = useState(workflow.name);
  const [chosenId, setChosenId] = useState(initialColumnId);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [buttonDropIndex, setButtonDropIndex] = useState<number | null>(null);
  const draggedButton = useRef<{ column: BoardColumn; index: number } | null>(null);
  const buttonHandles = useRef<(HTMLButtonElement | null)[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buttonHelp = useId();

  const { layout } = draft;
  const cards = useMemo(() => tasks.filter((task) => !task.conversation), [tasks]);
  const review = useMemo(
    () => reviewDraft(saved, draft, cards, others),
    [saved, draft, cards, others],
  );
  const routes = useMemo(() => workflowRoutes(layout), [layout]);
  const selected = findColumn(layout, chosenId) ?? layout.columns[0]!;
  const outgoing = routes.filter(({ from }) => from === selected.id);
  const incomingStatuses = taskStatuses.filter((status) => layout.landing[status] === selected.id);
  const selectedIndex = layout.columns.indexOf(selected);
  const columnBefore = layout.columns[selectedIndex - 1];
  const columnAfter = layout.columns[selectedIndex + 1];
  const selectedVisibility = columnVisibility(selected.show, review.counts.get(selected.id) ?? 0);
  const isDefault = workflow.id === DEFAULT_WORKFLOW_ID;
  const dirty = !same(layout, saved) || name.trim() !== workflow.name;
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  const nameProblem = !name.trim()
    ? "Name this workflow."
    : others.some((other) => other.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase())
      ? `Another workflow is named “${name.trim()}”. Choose a different name.`
      : null;
  const sharedWith = others.filter((other) => findColumn(other.layout, selected.id));
  const shareable = columnsToShare(layout, others);
  const disabled = busy || saving;
  const arranged = useMemo(() => arrangeByWorkflow(layout), [layout]);

  function change(next: BoardLayout) {
    setError(null);
    setDraft((current) => ({ ...current, layout: next }));
  }
  const edit = (changes: Partial<BoardColumn>) =>
    change(updateColumn(layout, selected.id, changes));

  function reorderButton(from: number, to: number) {
    const buttons = moveButton(selected, from, to);
    if (buttons !== selected.buttons) edit({ buttons });
  }

  function endButtonDrag() {
    draggedButton.current = null;
    setButtonDropIndex(null);
  }

  function replace(next: BoardDraft) {
    setError(null);
    setDraft(next);
    setChosenId(null);
  }

  /** Adds a new column, or one from another workflow. */
  function add(from?: SharedColumn) {
    const added = addColumn(layout, chosenId, { others, ...(from && { from }) });
    if (!added) return;
    change(added.layout);
    setChosenId(added.id);
  }

  const discards = () => !dirty || window.confirm("Discard your changes to this workflow?");
  function close() {
    if (discards()) onClose();
  }

  async function remove() {
    if (
      !window.confirm(
        `Delete the ${workflow.name} workflow? Its projects go back to their group's workflow or ${DEFAULT_WORKFLOW_NAME}, and cards in columns those don't have move to the column for their status.`,
      )
    )
      return;
    setError(null);
    setSaving(true);
    try {
      await onDelete();
    } catch (reason) {
      setError(errorMessage(reason));
      setSaving(false);
    }
  }

  async function save() {
    // Warnings the board already had aren't news.
    const known = new Set(checkLayout(saved).warnings.map(({ message }) => message));
    const added = review.warnings.filter(({ message }) => !known.has(message));
    if (
      added.length > 0 &&
      !window.confirm(
        `Save this workflow anyway?\n\n${added.map(({ message }) => `• ${message}`).join("\n")}`,
      )
    )
      return;
    setError(null);
    setSaving(true);
    try {
      await onSave(
        layout,
        Object.entries(draft.moves)
          .filter(([from, to]) => to && !findColumn(layout, from))
          .map(([from, to]) => ({ from, to })),
        name.trim(),
      );
      onClose();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  const full = layout.columns.length >= MAX_BOARD_COLUMNS;
  const addTitle = full
    ? `A workflow can have ${MAX_BOARD_COLUMNS} columns`
    : "Add a column to this workflow, after the selected one";
  const options = () =>
    layout.columns.map(({ id, name }) => (
      <option key={id} value={id}>
        {name || "Unnamed"}
      </option>
    ));

  const agentFinishesHere =
    selected.id === layout.landing.working || keepsRunningCards(layout, selected);
  const finishesTasks =
    agentFinishesHere &&
    finishColumnIds(layout, selected).some((id) => finishes(findColumn(layout, id)));
  const blocked = review.errors.length > 0 || nameProblem !== null;

  return (
    <div className={styles.editor} aria-label="Board editor" role="region">
      <header className={styles.toolbar}>
        <h2>Edit board</h2>
        <select
          className={styles.preset}
          aria-label="Workflow"
          title="Each workflow has its own columns, rules, and buttons"
          value={workflow.id}
          disabled={disabled}
          onChange={(event) => {
            if (discards()) onOpen(event.target.value);
          }}
        >
          {[...others, workflow]
            .sort(
              (a, b) =>
                Number(b.id === DEFAULT_WORKFLOW_ID) - Number(a.id === DEFAULT_WORKFLOW_ID) ||
                a.id.localeCompare(b.id),
            )
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
        </select>
        {!isDefault && (
          <input
            className={styles.workflowName}
            aria-label="Workflow name"
            value={name}
            maxLength={MAX_WORKFLOW_NAME_LENGTH}
            disabled={disabled}
            onChange={(event) => setName(event.target.value)}
          />
        )}
        {!workflow.isNew && (
          <button
            type="button"
            disabled={disabled}
            title={`Start a new workflow as a copy of ${workflow.name}`}
            onClick={() => {
              if (discards()) onCreate();
            }}
          >
            <PlusIcon /> New workflow
          </button>
        )}
        {!isDefault && !workflow.isNew && (
          <button
            type="button"
            className={app.iconButton}
            aria-label={`Delete the ${workflow.name} workflow`}
            title="Delete workflow"
            disabled={disabled}
            onClick={() => void remove()}
          >
            <TrashIcon />
          </button>
        )}
        <select
          className={styles.preset}
          aria-label="Start from a preset"
          value=""
          disabled={disabled}
          onChange={(event) => {
            const preset = layoutPresets.find(({ id }) => id === event.target.value);
            if (!preset) return;
            if (dirty && !window.confirm(`Replace your changes with ${preset.name}?`)) return;
            replace(
              draftFromPreset(saved, shareColumns(presetLayout(preset.id, uuidv7), others), cards),
            );
          }}
        >
          <option value="">Start from a preset…</option>
          {layoutPresets.map(({ id, name, description }) => (
            <option key={id} value={id} title={description}>
              {name}
            </option>
          ))}
        </select>
        {previous && !same(previous, layout) && (
          <button
            type="button"
            disabled={disabled}
            title="Load the board from before the last save. You can check it before saving."
            onClick={() => {
              if (!dirty || window.confirm("Replace your changes with the previous board?"))
                replace({ layout: previous, moves: {} });
            }}
          >
            Undo last save
          </button>
        )}
        {shareable.length === 0 ? (
          <button type="button" disabled={disabled || full} title={addTitle} onClick={() => add()}>
            <PlusIcon /> Add column
          </button>
        ) : (
          <select
            className={styles.preset}
            aria-label="Add column"
            title={addTitle}
            value=""
            disabled={disabled || full}
            onChange={(event) => {
              const { value } = event.target;
              if (value) add(shareable.find(({ column }) => column.id === value));
            }}
          >
            <option value="">Add column…</option>
            <option value="new">New column</option>
            <optgroup label="From another workflow">
              {shareable.map(({ column, workflow: source }) => (
                <option key={column.id} value={column.id}>
                  {column.name} ({source.name})
                </option>
              ))}
            </optgroup>
          </select>
        )}
        <span className={styles.spacer} />
        <button type="button" disabled={saving} onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className={app.primary}
          disabled={disabled || blocked || (!dirty && !replaces)}
          title={blocked ? "Fix the problems below first" : undefined}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </header>

      {error && (
        <p role="alert" className={`${app.error} ${styles.saveError}`}>
          {error}
        </p>
      )}

      <div className={styles.body}>
        <WorkflowMap
          layout={layout}
          routes={routes}
          selected={selected.id}
          disabled={disabled}
          onSelect={setChosenId}
        />
        <details className={styles.order}>
          <summary>Board column order</summary>
          <div
            className={styles.strip}
            role="listbox"
            aria-label="Columns, in order"
            aria-orientation="horizontal"
          >
            {layout.columns.map((item, index) => {
              const problem = review.errors.some(({ columnId }) => columnId === item.id);
              const warning = review.warnings.some(({ columnId }) => columnId === item.id);
              const count = review.counts.get(item.id) ?? 0;
              const visibility = columnVisibility(item.show, count);
              const side = stackSide(item);
              const above = side && layout.columns[side === "next" ? index + 1 : index - 1];
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={item === selected}
                  className={styles.tile}
                  data-drop={dropIndex === index ? "" : undefined}
                  data-issue={problem ? "error" : warning ? "warning" : undefined}
                  disabled={disabled}
                  draggable={!disabled}
                  onClick={() => setChosenId(item.id)}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(columnDragType, item.id);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(event) => {
                    if (!event.dataTransfer.types.includes(columnDragType)) return;
                    event.preventDefault();
                    setDropIndex(index);
                  }}
                  onDragLeave={() => setDropIndex(null)}
                  onDragEnd={() => setDropIndex(null)}
                  onDrop={(event) => {
                    const id = event.dataTransfer.getData(columnDragType);
                    setDropIndex(null);
                    if (!id) return;
                    event.preventDefault();
                    change(moveColumn(layout, id, index));
                    setChosenId(id);
                  }}
                >
                  <span className={styles.tileHead}>
                    <GripIcon />
                    {item.arrival.action === "run" && item.arrival.instructions.trim() && (
                      <BoltIcon />
                    )}
                  </span>
                  <StatusBadge status={item.tone} label={item.name || "Unnamed"} />
                  <small>
                    {countCards(count)}
                    {visibility === "absent" && " · off board"}
                    {visibility === "collapsed" && " · collapsed"}
                    {above && ` · below ${above.name || "Unnamed"}`}
                  </small>
                </button>
              );
            })}
          </div>
        </details>
        <fieldset className={styles.panel} disabled={disabled}>
          <legend className={styles.srOnly}>{selected.name} settings</legend>
          <div className={styles.panelHead}>
            <h3>{selected.name || "Unnamed"}</h3>
            <button
              type="button"
              disabled={selectedIndex === 0}
              onClick={() => change(moveColumn(layout, selected.id, selectedIndex - 1))}
            >
              ← Move left
            </button>
            <button
              type="button"
              disabled={selectedIndex === layout.columns.length - 1}
              onClick={() => change(moveColumn(layout, selected.id, selectedIndex + 1))}
            >
              Move right →
            </button>
            <button
              type="button"
              className={app.iconButton}
              aria-label={`Remove ${selected.name}`}
              title="Remove column"
              disabled={layout.columns.length === 1}
              onClick={() => {
                change(removeColumn(layout, selected.id));
                setChosenId(layout.columns[selectedIndex + 1]?.id ?? null);
              }}
            >
              <TrashIcon />
            </button>
          </div>

          <div className={styles.row}>
            <label>
              Name
              <input
                value={selected.name}
                maxLength={MAX_COLUMN_NAME_LENGTH}
                onChange={(event) => edit({ name: event.target.value })}
              />
            </label>
            <label>
              Show on board
              <select
                value={selected.show}
                onChange={(event) => edit({ show: event.target.value as BoardColumn["show"] })}
              >
                <option value="always">Always</option>
                <option value="withCards">Only with cards</option>
                <option value="collapsedWhenEmpty">Collapsed when empty</option>
                <option value="hidden">Collapsed, with a count</option>
                <option value="never">Never</option>
              </select>
            </label>
          </div>

          {sharedWith.length > 0 && (
            <small>
              Its name, color, and visibility also change in{" "}
              {new Intl.ListFormat("en").format(sharedWith.map((other) => other.name))}, because the
              board shows it as one column. Everything else is only for this workflow.
            </small>
          )}
          {selectedVisibility === "absent" && (
            <div className={styles.visibility}>
              <small>
                {selected.show === "never"
                  ? "This column is set to Never."
                  : "This column is off the board while empty."}
              </small>
              <button type="button" onClick={() => edit({ show: "always" })}>
                Always show this column
              </button>
            </div>
          )}

          <div className={styles.row}>
            <div className={styles.swatches} role="radiogroup" aria-label="Color">
              {taskStatuses.map((tone) => (
                <button
                  key={tone}
                  type="button"
                  role="radio"
                  aria-checked={selected.tone === tone}
                  aria-label={`${statusLabels[tone]} color`}
                  title={`${statusLabels[tone]} color`}
                  data-status={tone}
                  className={styles.swatch}
                  onClick={() => edit({ tone })}
                />
              ))}
            </div>
            <label>
              Position on board
              <select
                value={stackSide(selected) ?? ""}
                onChange={(event) =>
                  change(
                    stackColumn(
                      layout,
                      selected.id,
                      (event.target.value || null) as StackSide | null,
                    ),
                  )
                }
              >
                <option value="">Its own place</option>
                {columnBefore && (
                  <option value="previous">Below {columnBefore.name || "Unnamed"}</option>
                )}
                {columnAfter && <option value="next">Below {columnAfter.name || "Unnamed"}</option>}
              </select>
            </label>
          </div>

          <label>
            When a card arrives
            <select
              value={selected.arrival.action}
              onChange={(event) => {
                const action = event.target.value as BoardColumn["arrival"]["action"];
                edit({ arrival: action === "run" ? { action, instructions: "" } : { action } });
              }}
            >
              {Object.entries(arrivalLabels).map(([action, label]) => (
                <option key={action} value={action}>
                  {label}
                </option>
              ))}
            </select>
            <small>{arrivalHelp[selected.arrival.action]}</small>
          </label>
          {selected.arrival.action === "run" && (
            <label>
              Instructions for cards that have already run
              <textarea
                rows={4}
                value={selected.arrival.instructions}
                maxLength={MAX_COLUMN_INSTRUCTIONS_LENGTH}
                placeholder="For example: Review your changes and fix any bugs you find."
                onChange={(event) =>
                  edit({ arrival: { action: "run", instructions: event.target.value } })
                }
              />
              <small>
                Sent to the agent as a message. It uses your plan like any other turn, and each card
                runs here once until you reply to it or move it.
              </small>
            </label>
          )}

          {agentFinishesHere && (
            <div className={styles.group} role="group" aria-label="When the agent finishes here">
              <span className={styles.groupLabel}>When the agent finishes here</span>
              <RuleRows
                layout={layout}
                column={selected}
                list="finishRules"
                name="Finish rule"
                onChange={change}
              />
              {selected.finishRules && <span>Otherwise</span>}
              <select
                aria-label={
                  selected.finishRules ? "Where other finished cards go" : "Where finished cards go"
                }
                value={selected.whenFinished ?? ""}
                onChange={(event) => edit({ whenFinished: event.target.value || null })}
              >
                <option value="">
                  Use the board&apos;s default (
                  {findColumn(layout, layout.landing.pending_approval)?.name ?? "not set"})
                </option>
                {layout.columns.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {id === selected.id ? "Stay here" : `Go to ${name}`}
                  </option>
                ))}
              </select>
              {selected.finishRules && (
                <small>
                  The first rule that matches decides. Tasks without a worktree have nothing to
                  merge. The project folder&apos;s changes can be anyone&apos;s, and only count for
                  those tasks.
                </small>
              )}
              {finishesTasks && (
                <small>
                  Tasks with unmerged changes aren&apos;t marked done. They wait in{" "}
                  {findColumn(layout, layout.landing.pending_approval)?.name ??
                    "a column that isn't set"}
                  , the default for finished cards.
                </small>
              )}
              <AddRule layout={layout} column={selected} list="finishRules" onChange={change} />
            </div>
          )}

          {selected.id === layout.landing.working && (
            <div className={styles.group} role="group" aria-label="When the agent needs input">
              <span className={styles.groupLabel}>When the agent needs input</span>
              <RuleRows
                layout={layout}
                column={selected}
                list="needsInputRules"
                name="Needs input rule"
                onChange={change}
              />
              <small>
                {selected.needsInputRules ? "Otherwise, the" : "The"} card goes to{" "}
                {findColumn(layout, layout.landing.needs_input)?.name ?? "a column that isn't set"},
                which you choose in “Where cards go”.
              </small>
              <AddRule layout={layout} column={selected} list="needsInputRules" onChange={change} />
            </div>
          )}

          <div className={styles.group} role="group" aria-label="Task detail buttons">
            <span className={styles.groupLabel}>Task detail buttons</span>
            {selected.buttons.length > 1 && (
              <small id={`${buttonHelp}-order`}>
                Drag the grips to reorder, or focus a grip and use the up and down arrow keys.
              </small>
            )}
            {selected.buttons.map((button, index) => {
              const setButton = (changes: Partial<typeof button>) =>
                edit({
                  buttons: selected.buttons.map((item, position) =>
                    position === index ? { ...item, ...changes } : item,
                  ),
                });
              const targets = buttonTargets(layout, selected, button.action);
              return (
                <div
                  key={index}
                  className={styles.button}
                  data-drop={buttonDropIndex === index ? "" : undefined}
                  onDragOver={(event) => {
                    const source = draggedButton.current;
                    if (disabled || source?.column !== selected || source.index === index) return;
                    if (!event.dataTransfer.types.includes(buttonDragType)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setButtonDropIndex(index);
                  }}
                  onDragLeave={(event) => {
                    if (
                      event.relatedTarget instanceof Node &&
                      event.currentTarget.contains(event.relatedTarget)
                    )
                      return;
                    setButtonDropIndex(null);
                  }}
                  onDrop={(event) => {
                    const source = draggedButton.current;
                    if (disabled || source?.column !== selected) return;
                    if (!event.dataTransfer.types.includes(buttonDragType)) return;
                    event.preventDefault();
                    endButtonDrag();
                    reorderButton(source.index, index);
                  }}
                >
                  {selected.buttons.length > 1 && (
                    <button
                      ref={(element) => {
                        buttonHandles.current[index] = element;
                      }}
                      type="button"
                      className={`${app.iconButton} ${styles.grip}`}
                      aria-label={`Reorder button ${index + 1} (${buttonLabel(layout, button)})`}
                      aria-describedby={`${buttonHelp}-order`}
                      aria-keyshortcuts="ArrowUp ArrowDown"
                      title="Drag to reorder"
                      draggable={!disabled}
                      onDragStart={(event) => {
                        draggedButton.current = { column: selected, index };
                        event.dataTransfer.setData(buttonDragType, String(index));
                        event.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={endButtonDrag}
                      onKeyDown={(event) => {
                        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                        event.preventDefault();
                        const to = index + (event.key === "ArrowUp" ? -1 : 1);
                        reorderButton(index, to);
                        buttonHandles.current[to]?.focus();
                      }}
                    >
                      <GripIcon />
                    </button>
                  )}
                  <input
                    aria-label={`Button ${index + 1} label`}
                    value={button.label ?? ""}
                    maxLength={20}
                    placeholder={buttonLabel(layout, { ...button, label: null })}
                    onChange={(event) =>
                      setButton({ label: event.target.value.trimStart() || null })
                    }
                  />
                  <select
                    aria-label={`Button ${index + 1} action`}
                    aria-describedby={`${buttonHelp}-${index}`}
                    value={button.action}
                    onChange={(event) =>
                      setButton(
                        changeAction(layout, selected, button, event.target.value as ButtonAction),
                      )
                    }
                  >
                    {buttonActionLabels.map(([action, label]) => (
                      <option
                        key={action}
                        value={action}
                        disabled={buttonTargets(layout, selected, action).length === 0}
                      >
                        {label}
                      </option>
                    ))}
                  </select>
                  <span aria-hidden="true">→</span>
                  <select
                    aria-label={
                      button.action === "merge"
                        ? `Where button ${index + 1} moves the task after merging`
                        : `Where button ${index + 1} moves the task`
                    }
                    aria-describedby={`${buttonHelp}-${index}`}
                    value={button.to}
                    onChange={(event) => setButton({ to: event.target.value })}
                  >
                    {layout.columns
                      // A column that no longer suits the button still shows, as a problem to fix.
                      .filter((item) => targets.includes(item) || item.id === button.to)
                      .map((item) => (
                        <option key={item.id} value={item.id} disabled={!targets.includes(item)}>
                          {item === selected ? "Stay here" : item.name || "Unnamed"}
                        </option>
                      ))}
                  </select>
                  <label
                    className={styles.check}
                    title="Highlight this button and press it with ⌘⇧↵"
                  >
                    <input
                      type="radio"
                      name={`${buttonHelp}-main`}
                      aria-label={`Button ${index + 1} is the main button`}
                      checked={button === mainButton(selected)}
                      onChange={() => edit({ buttons: chooseMainButton(selected.buttons, index) })}
                    />
                    Main
                  </label>
                  <button
                    type="button"
                    className={app.iconButton}
                    aria-label={`Remove button ${index + 1}`}
                    onClick={() =>
                      edit({ buttons: selected.buttons.filter((_, item) => item !== index) })
                    }
                  >
                    <CloseIcon />
                  </button>
                  <small id={`${buttonHelp}-${index}`}>
                    {describeButton(layout, selected.id, button)}
                    {button.action === "merge" && " Hidden while there is nothing to merge."}
                  </small>
                </div>
              );
            })}
            <small>
              {selected.buttons.length === 0
                ? "This column has no task detail buttons."
                : "Shown at the bottom of task detail. Each does its own action, then moves the task to the column you choose. The main button is highlighted and pressed with ⌘⇧↵. When that is Merge and there is nothing to merge, the button that marks the task done takes its place."}
            </small>
            {selected.buttons.length < MAX_COLUMN_BUTTONS && (
              <button
                type="button"
                className={styles.addButton}
                disabled={!addButton(layout, selected)}
                onClick={() => {
                  const buttons = addButton(layout, selected);
                  if (buttons) edit({ buttons });
                }}
              >
                <PlusIcon /> Add button
              </button>
            )}
          </div>
        </fieldset>

        <div className={styles.side}>
          <section className={styles.panel} aria-label="Used by">
            <h3>Used by</h3>
            <small>
              {workflow.isNew
                ? "Nothing yet. After you save, choose the projects and groups that use it."
                : isDefault
                  ? "Every project that has no other workflow."
                  : usedBy.length > 0
                    ? new Intl.ListFormat("en").format(usedBy)
                    : "Nothing yet."}
            </small>
            {others.length > 0 && !workflow.isNew && (
              <button type="button" disabled={disabled} onClick={onAssign}>
                Choose projects…
              </button>
            )}
          </section>
          {review.removed.length > 0 && (
            <section className={styles.panel} aria-label="Cards from removed columns">
              <h3>Cards from removed columns</h3>
              {review.removed.map(({ column, count }) => (
                <label key={column.id}>
                  Move {countCards(count)} from {column.name} to
                  <select
                    value={draft.moves[column.id] ?? ""}
                    disabled={disabled}
                    onChange={(event) => {
                      const to = event.target.value;
                      setError(null);
                      setDraft((current) => ({
                        ...current,
                        moves: { ...current.moves, [column.id]: to },
                      }));
                    }}
                  >
                    <option value="">Choose a column…</option>
                    {options()}
                  </select>
                </label>
              ))}
              <small>They move when you save. No agent starts or stops.</small>
            </section>
          )}

          <section className={styles.panel} aria-label="Board check">
            <h3>{blocked ? "Fix before saving" : "Board check"}</h3>
            <div role="status">
              {nameProblem && <p>{nameProblem}</p>}
              {!blocked && review.warnings.length === 0 && (
                <p className={styles.good}>Every card has a way to Done, and no agent can loop.</p>
              )}
              <Issues issues={review.errors} kind="error" layout={layout} onSelect={setChosenId} />
              <Issues
                issues={review.warnings}
                kind="warning"
                layout={layout}
                onSelect={setChosenId}
              />
            </div>
            {review.warnings.length > 0 && !same(arranged, layout) && (
              <button type="button" disabled={disabled} onClick={() => change(arranged)}>
                Arrange by workflow
              </button>
            )}
          </section>

          <section className={styles.panel} aria-label={`Routes for ${selected.name || "Unnamed"}`}>
            <h3>Routes for {selected.name || "Unnamed"}</h3>
            {incomingStatuses.length > 0 && (
              <div className={styles.group}>
                <span className={styles.groupLabel}>Comes here by default</span>
                <ul className={styles.routeList}>
                  {incomingStatuses.map((status) => (
                    <li key={status}>{landingLabels[status]}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className={styles.group}>
              <span className={styles.groupLabel}>What can happen next</span>
              {outgoing.length === 0 ? (
                <small>There are no outgoing routes from this column.</small>
              ) : (
                <ul className={styles.routeList}>
                  {outgoing.map(({ to, label, kind }, index) => {
                    const target = findColumn(layout, to)!;
                    return (
                      <li key={index} className={styles.route}>
                        <span>
                          {label}
                          <small>{kind === "automatic" ? "Automatic" : "You act"}</small>
                        </span>
                        {to === selected.id ? (
                          <small>Stays here</small>
                        ) : (
                          <button type="button" disabled={disabled} onClick={() => setChosenId(to)}>
                            <span aria-hidden="true">→</span>
                            <StatusBadge status={target.tone} label={target.name || "Unnamed"} />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>

          <section className={styles.panel} aria-label="Where cards go">
            <h3>Where cards go</h3>
            {taskStatuses.map((status) => (
              <label key={status} className={styles.landing}>
                {landingLabels[status]}
                <select
                  value={findColumn(layout, layout.landing[status]) ? layout.landing[status] : ""}
                  disabled={disabled}
                  onChange={(event) =>
                    change({
                      ...layout,
                      landing: { ...layout.landing, [status]: event.target.value },
                    })
                  }
                >
                  {!findColumn(layout, layout.landing[status]) && (
                    <option value="" disabled>
                      Choose a column…
                    </option>
                  )}
                  {options()}
                </select>
              </label>
            ))}
            <small>Cards already on the board stay where they are.</small>
          </section>
        </div>
      </div>
    </div>
  );
}

interface RulesProps {
  layout: BoardLayout;
  column: BoardColumn;
  list: keyof ColumnRules;
  onChange: (layout: BoardLayout) => void;
}

/** Rules that choose where a card goes, checked from the top. */
function RuleRows({ layout, column, list, name, onChange }: RulesProps & { name: string }) {
  const rules: readonly ColumnRules[typeof list][] = column[list] ?? [];
  const save = (next: readonly ColumnRules[typeof list][]) =>
    onChange(setRules(layout, column.id, list, next));
  return rules.map((rule, index) => {
    const setRule = (changes: object) =>
      save(rules.map((item, position) => (position === index ? { ...item, ...changes } : item)));
    const conditions: ColumnRules[typeof list]["when"][] = ruleConditions[list];
    const chosen = conditions.findIndex((when) => same(when, rule.when));
    const label = `${name} ${index + 1}`;
    return (
      <div key={index} className={styles.button}>
        <span>If</span>
        <select
          aria-label={`${label} condition`}
          value={chosen}
          onChange={(event) => setRule({ when: conditions[Number(event.target.value)] })}
        >
          {/* Saved by a version that offers more. */}
          {chosen < 0 && <option value={-1}>{conditionLabels(rule.when).label}</option>}
          {conditions.map((when, position) => (
            <option key={position} value={position}>
              {conditionLabels(when).label}
            </option>
          ))}
        </select>
        <span aria-hidden="true">→</span>
        <select
          aria-label={`Where ${label.toLowerCase()} sends the card`}
          value={rule.to}
          onChange={(event) => setRule({ to: event.target.value })}
        >
          {layout.columns
            // A task that needs input isn't done. A column that changed since shows as a problem.
            .filter((item) => list === "finishRules" || !finishes(item) || item.id === rule.to)
            .map((item) => (
              <option
                key={item.id}
                value={item.id}
                disabled={list === "needsInputRules" && finishes(item)}
              >
                {item.id === column.id ? "Stay here" : `Go to ${item.name || "Unnamed"}`}
              </option>
            ))}
        </select>
        <button
          type="button"
          className={app.iconButton}
          aria-label={`Move ${label.toLowerCase()} up`}
          title="Check this rule earlier"
          disabled={index === 0}
          onClick={() => save(raiseRule(rules, index))}
        >
          <span aria-hidden="true">↑</span>
        </button>
        <button
          type="button"
          className={app.iconButton}
          aria-label={`Remove ${label.toLowerCase()}`}
          title="Remove rule"
          onClick={() => save(rules.filter((_, position) => position !== index))}
        >
          <CloseIcon />
        </button>
      </div>
    );
  });
}

function AddRule({ layout, column, list, onChange }: RulesProps) {
  const added = addRule(layout, column, list);
  return (
    <button
      type="button"
      className={styles.addButton}
      disabled={!added}
      onClick={() => added && onChange(added)}
    >
      <PlusIcon /> Add rule
    </button>
  );
}

function Issues({
  issues,
  kind,
  layout,
  onSelect,
}: {
  issues: readonly LayoutIssue[];
  kind: "error" | "warning";
  layout: BoardLayout;
  onSelect: (columnId: string) => void;
}) {
  if (issues.length === 0) return null;
  return (
    <ul className={styles.issues} data-kind={kind}>
      {issues.map(({ message, columnId }) => (
        <li key={`${columnId ?? ""}:${message}`}>
          <span aria-hidden="true">{kind === "error" ? "✕" : "⚠"}</span>
          {columnId && findColumn(layout, columnId) ? (
            <button type="button" onClick={() => onSelect(columnId)}>
              {message}
            </button>
          ) : (
            <span>{message}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
