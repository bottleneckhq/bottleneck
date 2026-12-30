import { useEffect, useRef, useState } from "react";

import type { MergeAnswer, MergeRequest } from "../../../shared/ipc";
import { commitMessageLimit } from "../../../shared/worktrees";
import styles from "../App.module.css";
import { Modal } from "./Modal";
import { changedTurn, ResolveButton, suggestedTurn } from "./ResolveButton";
import { directoryLabel, listNames } from "./workspace-display";

/** Conflicted files listed by name; the rest are counted. */
const listedConflicts = 8;

/**
 * Approves a merge asked for by the shell or a mod, and names its commit. When a test merge found
 * conflicts, approving instead lets the task's agent spend a turn resolving them. When someone's
 * uncommitted edits are in the way, the user chooses between that and combining them as they are.
 */
export function MergeDialog({
  request,
  onAnswer,
}: {
  request: MergeRequest;
  /** Receives the approval, or null when the user cancels. */
  onAnswer: (answer: MergeAnswer | null) => void;
}) {
  const [message, setMessage] = useState(request.message);
  const { directories } = request;
  const conflicted = directories.flatMap(({ directory, target, conflicts }) =>
    conflicts?.length ? [{ directory, target, conflicts }] : [],
  );
  const conflicts = conflicted.flatMap((entry) => entry.conflicts);
  // Edits are looked for only without conflicts, which have to be resolved first anyway.
  const edited =
    conflicts.length > 0
      ? []
      : directories.flatMap(({ directory, localEdits }) =>
          localEdits ? [{ directory, ...localEdits }] : [],
        );
  const editedFiles = edited.flatMap(({ files }) => files);
  /** The edits overlap this task's changes, so only its agent or the user can combine them. */
  const overlapping = edited.some(({ conflict }) => conflict);
  const { agent } = request;
  const [turn, setTurn] = useState(() => (agent ? suggestedTurn(agent) : null));
  const answer = (edits?: MergeAnswer["edits"]) => {
    // Combining merges now, without a turn.
    const resolve = edits !== "combine" && agent && turn ? changedTurn(agent, turn) : undefined;
    if (message.trim()) onAnswer({ message, ...(edits && { edits }), ...(resolve && { resolve }) });
  };
  const resolving = conflicts.length > 0 || edited.length > 0;
  const checks = directories.filter(({ checkCommand }) => checkCommand);
  /** Whether to say which directory something is about. */
  const named = directories.some(({ directory }) => directory !== null);
  const targets = listNames(
    (conflicts.length > 0 ? conflicted : directories).map(({ target }) => target),
  );
  const projectPath = directories.find(({ directory }) => directory === null)?.projectPath;
  const label = (directory: string | null) => directoryLabel(directory, projectPath);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []);
  return (
    <Modal
      title={conflicts.length > 0 ? `Resolve conflicts with ${targets}?` : `Merge into ${targets}?`}
      busy={false}
      onClose={() => onAnswer(null)}
      initialFocusRef={input}
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          answer(edited.length > 0 ? "agent" : undefined);
        }}
      >
        <div className={styles.fields}>
          {conflicts.length > 0 && (
            <div className={styles.help}>
              <p>
                Merging the latest {targets} into this task&apos;s branch conflicts in{" "}
                {conflicts.length === 1 ? "this file" : `these ${conflicts.length} files`}:
              </p>
              {conflicted.map(({ directory, conflicts: files }) => (
                <FileList key={directory} name={named && label(directory)} files={files} />
              ))}
              <p>
                The task&apos;s agent resolves them in a new turn, which uses tokens. Then you
                approve the merge again. Cancel leaves the task as it is.
              </p>
            </div>
          )}
          {edited.length > 0 && (
            <div className={styles.help}>
              <p>
                {editedFiles.length === 1
                  ? "This file has"
                  : `These ${editedFiles.length} files have`}{" "}
                uncommitted edits in the folder this merges into, maybe from another task, and this
                task changes {editedFiles.length === 1 ? "it" : "them"} too:
              </p>
              {edited.map(({ directory, files }) => (
                <FileList key={directory} name={named && label(directory)} files={files} />
              ))}
              <p className={styles.mergeChoice}>
                <strong>Resolve with agent</strong> adds the edits to this task&apos;s branch, and
                its agent makes both work together in a new turn, which uses tokens. Then you
                approve the merge again. The edits become part of this task&apos;s commit.
              </p>
              <p className={styles.mergeChoice}>
                {overlapping ? (
                  "The edits and this task change the same lines, so they can't be combined automatically."
                ) : (
                  <>
                    <strong>Combine and merge</strong> merges now and leaves the edits uncommitted.
                    They change different lines, but nothing checks that they work together.
                  </>
                )}
              </p>
              <p className={styles.mergeChoice}>
                If someone is still working on the edits, cancel and merge once they are committed.
              </p>
            </div>
          )}
          {directories.some((entry) => entry.conflicts === null) && (
            <p className={styles.help}>
              Bottleneck can&apos;t test for conflicts first. If there are any, the task&apos;s
              agent resolves them in a new turn, which uses tokens.
            </p>
          )}
          <label>
            Commit message
            <input
              ref={input}
              required
              maxLength={commitMessageLimit}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                // Holding the shortcut that opened this must not also approve it.
                if (event.key === "Enter" && event.repeat) event.preventDefault();
              }}
            />
          </label>
          <div className={styles.help}>
            Task: {request.title}
            {directories.map(({ directory, target, projectPath }) => (
              <div key={directory}>
                {label(directory)}: {projectPath}
                {named && (
                  <>
                    {" "}
                    → <code>{target}</code>
                  </>
                )}
              </div>
            ))}
          </div>
          {checks.length > 0 && (
            <div className={styles.help}>
              <p>
                {checks.length === 1
                  ? "The configured check can run code from this worktree with your account's permissions."
                  : "The configured checks can run code from these worktrees with your account's permissions."}
              </p>
              {checks.map(({ directory, checkCommand }) => (
                <div key={directory}>
                  {named && <strong>{label(directory)}</strong>}
                  <pre className={styles.mergeCheck}>{checkCommand}</pre>
                </div>
              ))}
            </div>
          )}
        </div>
        <footer className={styles.formFooter}>
          <button type="button" onClick={() => onAnswer(null)}>
            Cancel
          </button>
          {edited.length > 0 && !overlapping && (
            <button type="button" disabled={!message.trim()} onClick={() => answer("combine")}>
              Combine and merge
            </button>
          )}
          {resolving && agent && turn ? (
            <ResolveButton
              agent={agent}
              turn={turn}
              onChange={setTurn}
              disabled={!message.trim()}
            />
          ) : (
            <button className={styles.primary} disabled={!message.trim()}>
              {resolving ? "Resolve with agent" : "Merge"}
            </button>
          )}
        </footer>
      </form>
    </Modal>
  );
}

function FileList({ name, files }: { name: string | false; files: string[] }) {
  return (
    <div>
      {name && <strong>{name}</strong>}
      <ul className={styles.mergeConflicts}>
        {files.slice(0, listedConflicts).map((file) => (
          <li key={file}>{file}</li>
        ))}
        {files.length > listedConflicts && <li>and {files.length - listedConflicts} more</li>}
      </ul>
    </div>
  );
}
