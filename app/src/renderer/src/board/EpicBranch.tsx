import { useState } from "react";

import styles from "../App.module.css";
import { BranchIcon } from "./icons";
import { remoteErrorMessage } from "./task-display";

/** The Git branch an epic's tasks start from and merge into. */
export function EpicBranch({
  saved,
  value,
  suggested,
  busy,
  onChange,
  onSave,
}: {
  saved: string | undefined;
  /** The name being typed; null while it isn't being edited. */
  value: string | null;
  /** The name to start from when there is no branch yet; empty when the project suggests none. */
  suggested: string;
  busy: boolean;
  onChange: (value: string | null) => void;
  /** Null stops using the branch. */
  onSave: (branch: string | null) => Promise<void>;
}) {
  const [error, setError] = useState("");
  const name = value?.trim() ?? "";

  async function save(branch: string | null) {
    setError("");
    try {
      await onSave(branch);
    } catch (failure) {
      setError(remoteErrorMessage(failure));
    }
  }
  function edit(next: string | null) {
    setError("");
    onChange(next);
  }

  return (
    <section className={styles.projectCard} aria-label="Branch">
      <div className={styles.projectSectionHeading}>
        <h3>Branch</h3>
        {value === null && (
          <div className={styles.epicRow}>
            {saved && (
              <button
                type="button"
                disabled={busy}
                title="Keeps the branch in Git. Tasks with a worktree still merge into it; others go back to the project's branch."
                onClick={() => void save(null)}
              >
                Stop using
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => edit(saved ?? suggested)}>
              {saved ? "Rename" : "Set branch"}
            </button>
          </div>
        )}
      </div>
      {value === null ? (
        saved ? (
          <p className={styles.epicBranch}>
            <BranchIcon className={styles.branchIcon} />
            <code>{saved}</code>
            <span className={styles.help}>Tasks start from this branch and merge into it.</span>
          </p>
        ) : (
          <p className={styles.help}>
            No shared branch. Each task merges into the branch it started from.
          </p>
        )
      ) : (
        <form
          className={styles.epicForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (name === saved) edit(null);
            else if (name) void save(name);
          }}
        >
          <input
            aria-label="Branch name"
            placeholder="Branch name, such as epic/checkout"
            required
            autoFocus
            autoComplete="off"
            spellCheck={false}
            maxLength={200}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          <p className={styles.help}>
            {saved
              ? "Renames the branch in Git and updates every task and epic that uses it."
              : "Uses this local branch, or creates it from the default branch of each of the project's directories. Tasks in this epic will use worktrees, start from this branch, and merge into it."}
          </p>
          <div className={styles.epicRow}>
            <button disabled={busy || !name}>{saved ? "Rename branch" : "Save"}</button>
            <button type="button" onClick={() => edit(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </section>
  );
}
