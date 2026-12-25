import type { TaskChanges, WorkspaceState } from "#api";
import { useEffect, useId, useRef, useState } from "react";

import styles from "../App.module.css";
import { api } from "../api";
import { AttentionIcon, BranchIcon, WorktreeIcon } from "./icons";
import { errorMessage } from "./task-display";
import { conflictsIn, directoryLabel, listNames, workspaceProgress } from "./workspace-display";

export function WorktreeButton({
  enabled,
  disabled,
  unavailable = false,
  fixed = false,
  onClick,
}: {
  enabled: boolean;
  disabled: boolean;
  /** The folder is outside Git, so the button can only turn worktrees off. */
  unavailable?: boolean;
  /** The task is no longer a new draft, so the button only shows its choice. */
  fixed?: boolean;
  onClick: () => void;
}) {
  const title = fixed
    ? enabled
      ? "Worktree on: This task works in its own worktree, including replies after a merge. This can't change once a task runs."
      : "Worktree off: This task works in the project folder. This can't change once a task runs."
    : unavailable
      ? "Use worktree: This folder is not a Git repository. Initialize Git and make a first commit to use worktrees."
      : "Use worktree: Work on a separate branch and copy of the files";
  return (
    <button
      type="button"
      className={styles.worktreeButton}
      aria-label="Use worktree"
      aria-pressed={enabled}
      disabled={disabled || fixed}
      data-fixed={fixed ? "" : undefined}
      title={title}
      onClick={onClick}
    >
      <WorktreeIcon />
    </button>
  );
}

/** The worktree's progress and anything that stopped it. */
export function WorktreeStatus({
  workspace,
  busy = false,
  onResolveCheck,
}: {
  workspace: WorkspaceState;
  busy?: boolean;
  /** Answers a failed check; leave out to show it without a choice. */
  onResolveCheck?: (action: "fix" | "dismiss") => void;
}) {
  const progress = workspaceProgress(workspace);
  const failed = progress ? null : workspace.failedCheck;
  if (!progress && !workspace.error) return null;
  return (
    <div className={styles.worktreeStatus}>
      {progress ? (
        <p role="status">
          <span className={styles.pillSpinner} aria-hidden="true" />
          <span>{progress}</span>
        </p>
      ) : (
        <p role="alert" className={styles.error}>
          {workspace.error}
        </p>
      )}
      {failed && (
        <>
          <pre className={styles.checkOutput}>
            $ {failed.command}
            {"\n"}
            {failed.output}
          </pre>
          {onResolveCheck && (
            <div className={styles.checkActions}>
              <span className={styles.help}>
                {workspace.directories.some(({ merged }) => merged)
                  ? "Nothing else was merged."
                  : "Nothing was merged."}{" "}
                Having the agent fix it starts a new turn, which uses tokens.
              </span>
              <button type="button" disabled={busy} onClick={() => onResolveCheck("dismiss")}>
                Dismiss
              </button>
              <button
                type="button"
                className={styles.primary}
                disabled={busy}
                onClick={() => onResolveCheck("fix")}
              >
                Ask agent to fix
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The branch the task's work goes to, with the lines that are not on it yet. With several
 * worktrees, a count of branches that opens a list of them, and the lines in all of them.
 */
export function BranchChanges({
  changes,
  worktree,
  worktreeBranch,
  directories = [],
  projectPath,
  onChange,
  onOpenDiff,
}: {
  changes: TaskChanges | null;
  worktree: boolean;
  worktreeBranch?: string | null;
  /** The task's worktrees. */
  directories?: WorkspaceState["directories"];
  /** Names the project folder among several worktrees. */
  projectPath?: string | undefined;
  /** Receives the result of picking another branch; leave out while it can't change. */
  onChange?: (next: TaskChanges) => void;
  onOpenDiff?: (() => void) | undefined;
}) {
  if (!changes?.branch) return null;
  const { branch } = changes;
  const several = changes.directories.length > 1;
  const sum = (key: "additions" | "deletions") =>
    several ? changes.directories.reduce((total, entry) => total + entry[key], 0) : changes[key];
  const [additions, deletions] = [sum("additions"), sum("deletions")];
  // Several worktrees have a list instead, which this would cover.
  const title = several
    ? undefined
    : worktree
      ? `This task merges into ${branch}. The counts are its lines that are not merged yet.`
      : `This task works on ${branch} in the project folder. The counts are all uncommitted lines there.`;
  const counts = (
    <>
      <span className={styles.linesAdded}>+{additions}</span>
      <span className={styles.linesDeleted}>−{deletions}</span>
    </>
  );
  const label = `${additions} lines added, ${deletions} lines deleted`;
  return (
    <span className={styles.branchChanges} title={title}>
      {worktreeBranch && (
        <>
          <WorktreeIcon className={styles.branchIcon} />
          <code title={worktreeBranch}>{worktreeBranch.replace(/^bottleneck\//, "")}</code>
          <span aria-hidden="true">→</span>
        </>
      )}
      {several ? (
        <DirectoryBranches
          changes={changes}
          directories={directories}
          projectPath={projectPath}
          onChange={onChange}
        />
      ) : onChange ? (
        <BranchPicker
          taskId={changes.taskId}
          branch={branch}
          worktree={worktree}
          onChange={onChange}
        />
      ) : (
        <>
          <BranchIcon className={styles.branchIcon} />
          <code>{branch}</code>
        </>
      )}
      {onOpenDiff ? (
        <button
          type="button"
          className={styles.diffButton}
          aria-label={`Open Code Diff, ${label}`}
          title="Open Code Diff"
          onClick={onOpenDiff}
        >
          {counts}
        </button>
      ) : (
        <span className={styles.lineCounts} aria-label={label}>
          {counts}
        </span>
      )}
    </span>
  );
}

/** Beside Merge: a test merge found that the target conflicts with the task's saved work. */
export function ConflictWarning({ changes }: { changes: TaskChanges | null }) {
  const found = changes ? conflictsIn(changes) : [];
  if (!changes || found.length === 0) return null;
  const count = found.reduce((total, { conflicts }) => total + conflicts.length, 0);
  const files = count === 1 ? "1 file" : `${count} files`;
  const listed = found.map(
    ({ directory, conflicts }) =>
      `${conflicts.join(", ")}${directory === null ? "" : ` in ${directory}`}`,
  );
  return (
    <span
      className={styles.conflictWarning}
      title={`Merging ${listNames(found.map(({ branch }) => branch))} conflicts in ${files}: ${listed.join("; ")}. Merge asks before the agent resolves them.`}
    >
      <AttentionIcon className={styles.branchIcon} />
      {conflictCount(count)}
    </span>
  );
}

const conflictCount = (count: number) => (count === 1 ? "1 conflict" : `${count} conflicts`);

/**
 * A count of branches. Hovering or focusing it lists each directory with its branch and lines, and
 * clicking keeps the list open so that they can be changed.
 */
function DirectoryBranches({
  changes: { taskId, directories: found },
  directories,
  projectPath,
  onChange,
}: {
  changes: TaskChanges;
  directories: WorkspaceState["directories"];
  projectPath?: string | undefined;
  onChange?: ((next: TaskChanges) => void) | undefined;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  /** Stays open when the pointer or focus leaves. */
  const pinned = useRef(false);
  const leaving = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(leaving.current), []);
  const isOpen = () => menu.current?.matches(":popover-open") ?? false;
  function show() {
    window.clearTimeout(leaving.current);
    // Opening this would close another menu, so only a click may.
    if (!pinned.current && document.querySelector(":popover-open")) return;
    if (!isOpen()) menu.current?.showPopover({ source: button.current! });
  }
  function hide() {
    if (!pinned.current && isOpen()) menu.current?.hidePopover();
  }
  const count = `${found.length} branches`;
  /** Once everything is merged, nothing has changes left, including directories that never did. */
  const waiting = directories.some(({ merged }) => !merged);
  return (
    <span
      className={styles.branchPicker}
      onPointerEnter={(event) => event.pointerType !== "touch" && show()}
      onPointerLeave={() => {
        // Time to cross the gap between the count and the list.
        window.clearTimeout(leaving.current);
        leaving.current = window.setTimeout(hide, 200);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) hide();
      }}
      onKeyDown={(event) => {
        // A branch picker in the list closes first.
        if (event.key !== "Escape" || event.defaultPrevented || !isOpen()) return;
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        menu.current?.hidePopover();
      }}
    >
      <button
        ref={button}
        type="button"
        className={styles.branchButton}
        popoverTarget={menuId}
        aria-haspopup="dialog"
        aria-label={`Merges into ${count}. Show directories`}
        onFocus={(event) => {
          // Closing the list returns focus here, which must not open it again.
          if (
            event.currentTarget.matches(":focus-visible") &&
            !menu.current?.contains(event.relatedTarget)
          )
            show();
        }}
        onClick={(event) => {
          // Hovering already opened it, so the browser's own toggle would close it.
          event.preventDefault();
          if (pinned.current && isOpen()) {
            menu.current?.hidePopover();
            return;
          }
          pinned.current = true;
          show();
        }}
      >
        <BranchIcon className={styles.branchIcon} />
        <span>{count}</span>
        <span aria-hidden="true">▾</span>
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="dialog"
        aria-label="Branches this task merges into"
        tabIndex={-1}
        className={`${styles.agentMenu} ${styles.branchMenu} ${styles.directoryMenu}`}
        onClick={() => {
          pinned.current = true;
        }}
        onToggle={(event) => {
          if (event.target === event.currentTarget && event.newState === "closed")
            pinned.current = false;
        }}
      >
        <div className={styles.agentMenuHeader}>Merges into</div>
        <ul className={styles.directoryBranches}>
          {found.map(({ directory, branch, additions, deletions, conflicts }) => {
            const merged =
              waiting && directories.some((entry) => entry.directory === directory && entry.merged);
            return (
              <li key={directory}>
                <span className={styles.directoryName}>
                  {directoryLabel(directory, projectPath)}
                </span>
                {branch && onChange ? (
                  <BranchPicker
                    taskId={taskId}
                    directory={directory}
                    branch={branch}
                    worktree
                    onChange={onChange}
                  />
                ) : (
                  <code title={branch ?? undefined}>{branch ?? "No branch"}</code>
                )}
                <span className={styles.directoryLines}>
                  {conflicts && conflicts.length > 0 && (
                    <span className={styles.conflictWarning} title={conflicts.join(", ")}>
                      {conflictCount(conflicts.length)}
                    </span>
                  )}
                  {merged ? (
                    "Merged"
                  ) : additions + deletions === 0 ? (
                    "No changes"
                  ) : (
                    <span
                      className={styles.lineCounts}
                      aria-label={`${additions} lines added, ${deletions} lines deleted`}
                    >
                      <span className={styles.linesAdded}>+{additions}</span>
                      <span className={styles.linesDeleted}>−{deletions}</span>
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </span>
  );
}

/** Show a filter once the list is too long to scan. */
const filterFrom = 8;
const listedConflicts = 8;

function BranchPicker({
  taskId,
  directory = null,
  branch,
  worktree,
  onChange,
}: {
  taskId: string;
  /** The extra directory whose branch this is; null for the project folder. */
  directory?: string | null;
  branch: string;
  worktree: boolean;
  onChange: (next: TaskChanges) => void;
}) {
  const target = { id: taskId, ...(directory !== null && { directory }) };
  const [branches, setBranches] = useState<string[] | null>(null);
  const [filter, setFilter] = useState("");
  const [newBranch, setNewBranch] = useState<{ name: string; from: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A branch the task's changes would conflict on, waiting for the user to choose. */
  const [conflicted, setConflicted] = useState<{
    branch: string;
    conflicts: string[] | null;
  } | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const label = worktree
    ? `Merge${directory === null ? "" : ` ${directory}`} into`
    : "Switch project folder to";
  const matches = (branches ?? []).filter((name) =>
    name.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  async function load() {
    setBranches(null);
    setFilter("");
    setError(null);
    setConflicted(null);
    setNewBranch(null);
    try {
      setBranches((await api.call("tasks.branches", target)).branches);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }
  async function create() {
    if (saving || !newBranch?.name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      onChange(
        await window.bottleneck.createBranch({
          ...target,
          branch: newBranch.name.trim(),
          from: newBranch.from,
        }),
      );
      menu.current?.hidePopover();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }
  async function pick(next: string, resolveConflicts = false) {
    if (saving) return;
    if (next === branch) {
      menu.current?.hidePopover();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (worktree && !resolveConflicts) {
        // Resolving conflicts costs an agent turn, so the user chooses first.
        const { conflicts } = await api.call("tasks.branchConflicts", { ...target, branch: next });
        if (conflicts === null || conflicts.length > 0) {
          setConflicted({ branch: next, conflicts });
          return;
        }
      }
      onChange(
        await api.call("tasks.setBranch", {
          ...target,
          branch: next,
          ...(resolveConflicts && { resolveConflicts }),
        }),
      );
      setConflicted(null);
      menu.current?.hidePopover();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <span
      className={styles.branchPicker}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.nativeEvent.isComposing ||
          !menu.current?.matches(":popover-open")
        )
          return;
        // Only the list closes, not the task detail around it.
        event.preventDefault();
        menu.current.hidePopover();
      }}
    >
      <button
        type="button"
        className={styles.branchButton}
        popoverTarget={menuId}
        aria-haspopup="dialog"
        aria-label={`${label}: ${branch}. Change branch`}
        onClick={() => {
          if (!menu.current?.matches(":popover-open")) void load();
        }}
      >
        <BranchIcon className={styles.branchIcon} />
        <code>{branch}</code>
        <span aria-hidden="true">▾</span>
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="dialog"
        aria-label={label}
        title=""
        tabIndex={-1}
        className={`${styles.agentMenu} ${styles.branchMenu}`}
      >
        <div className={styles.agentMenuHeader}>{label}</div>
        {!worktree && (
          <p className={styles.help}>
            Affects every task that works in this folder. Uncommitted changes come along.
          </p>
        )}
        {newBranch ? (
          <>
            <p className={styles.help}>
              Create a branch from <code>{newBranch.from}</code>.
            </p>
            <input
              autoFocus
              aria-label="Branch name"
              placeholder="Branch name"
              autoComplete="off"
              spellCheck={false}
              value={newBranch.name}
              readOnly={saving}
              onChange={(event) => setNewBranch({ ...newBranch, name: event.target.value })}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                void create();
              }}
            />
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            <footer className={styles.formFooter}>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setNewBranch(null);
                  setError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.primary}
                disabled={saving || !newBranch.name.trim()}
                onClick={() => void create()}
              >
                Create branch
              </button>
            </footer>
          </>
        ) : conflicted ? (
          <MoveConflicts
            {...conflicted}
            saving={saving}
            error={error}
            onCancel={() => {
              setConflicted(null);
              setError(null);
            }}
            onResolve={() => void pick(conflicted.branch, true)}
          />
        ) : (
          <>
            {worktree && (
              <p className={styles.help}>Only this task&apos;s own changes go to the new branch.</p>
            )}
            <BranchList
              branches={branches}
              matches={matches}
              branch={branch}
              filter={filter}
              saving={saving}
              error={error}
              onFilter={setFilter}
              onPick={(name) => void pick(name)}
            />
            {worktree && (
              <button
                type="button"
                disabled={saving || branches === null}
                onClick={() => {
                  setError(null);
                  setNewBranch({ name: "", from: branch });
                }}
              >
                + Create branch
              </button>
            )}
          </>
        )}
      </div>
    </span>
  );
}

function MoveConflicts({
  branch,
  conflicts,
  saving,
  error,
  onCancel,
  onResolve,
}: {
  branch: string;
  conflicts: string[] | null;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onResolve: () => void;
}) {
  const unlisted = (conflicts?.length ?? 0) - listedConflicts;
  return (
    <div className={styles.help} role="group" aria-label={`Conflicts with ${branch}`}>
      {conflicts === null ? (
        <p>
          Bottleneck can&apos;t test whether this task&apos;s changes apply cleanly to{" "}
          <code>{branch}</code>. If they conflict, the task&apos;s agent resolves them in a new
          turn, which uses tokens.
        </p>
      ) : (
        <>
          <p>
            Moving this task&apos;s changes to <code>{branch}</code> conflicts in{" "}
            {conflicts.length === 1 ? "this file" : `these ${conflicts.length} files`}:
          </p>
          <ul className={styles.mergeConflicts}>
            {conflicts.slice(0, listedConflicts).map((file) => (
              <li key={file}>{file}</li>
            ))}
            {unlisted > 0 && <li>and {unlisted} more</li>}
          </ul>
          <p>
            The task&apos;s agent resolves them in a new turn, which uses tokens. Cancel leaves the
            task as it is.
          </p>
        </>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <footer className={styles.formFooter}>
        <button type="button" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className={styles.primary} disabled={saving} onClick={onResolve}>
          {conflicts === null ? "Change branch" : "Resolve with agent"}
        </button>
      </footer>
    </div>
  );
}

function BranchList({
  branches,
  matches,
  branch,
  filter,
  saving,
  error,
  onFilter,
  onPick,
}: {
  branches: string[] | null;
  matches: string[];
  branch: string;
  filter: string;
  saving: boolean;
  error: string | null;
  onFilter: (filter: string) => void;
  onPick: (branch: string) => void;
}) {
  return (
    <>
      {branches && branches.length >= filterFrom && (
        <input
          autoFocus
          aria-label="Filter branches"
          placeholder="Filter branches…"
          value={filter}
          onChange={(event) => onFilter(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            // Enter would otherwise send the reply form around this list.
            event.preventDefault();
            if (filter.trim() && matches[0]) onPick(matches[0]);
          }}
        />
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {!branches && !error && <p className={styles.help}>Loading branches…</p>}
      {branches && matches.length === 0 && <p className={styles.help}>No matching branches</p>}
      <div className={styles.branchList}>
        {matches.map((name) => (
          <button
            key={name}
            type="button"
            title={name}
            aria-pressed={name === branch}
            disabled={saving}
            onClick={() => onPick(name)}
          >
            <code>{name}</code>
          </button>
        ))}
      </div>
    </>
  );
}
