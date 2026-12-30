import type { Task } from "#schema";
import { useRef, useState } from "react";

import styles from "../App.module.css";
import { copiesSession, forkAgent, type ForkPoint } from "./fork-task";
import { Modal } from "./Modal";
import { errorMessage, providerLabels, titleFromPrompt } from "./task-display";
import type { BoardState } from "./use-board";

/** Confirms copying a conversation, up to one response, into a new draft task. */
export function ForkDialog({
  source,
  point: { response, run, prompt },
  board,
  onClose,
  onCreated,
}: {
  source: Task;
  point: ForkPoint;
  board: Pick<BoardState, "projects" | "defaults" | "createTask">;
  onClose: () => void;
  onCreated: (task: Task) => void;
}) {
  const [title, setTitle] = useState(() =>
    source.conversation
      ? titleFromPrompt(prompt) || "Forked conversation"
      : `${source.title} (fork)`,
  );
  const [projectId, setProjectId] = useState(source.projectId);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const agent = forkAgent(run, board.defaults);

  async function create() {
    if (creating || !title.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const task = await board.createTask({
        ...agent,
        projectId,
        title: title.trim(),
        body: "",
        forkedFrom: { taskId: source.id, eventId: response.id },
        ...(source.tags.length > 0 && { tags: source.tags }),
      });
      onCreated(task);
    } catch (reason) {
      setError(errorMessage(reason));
      setCreating(false);
    }
  }

  return (
    <Modal
      title="Fork as a new task?"
      busy={creating}
      onClose={onClose}
      initialFocusRef={titleInput}
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <p>
          {copiesSession(run)
            ? `This creates a draft that continues from this response. ${providerLabels[run.provider]} keeps everything up to here, including the files it read and its tool output.`
            : `This creates a draft for ${providerLabels[agent.provider!]} with the recent messages up to this response. Tool output isn’t included.`}
        </p>
        <label>
          Title
          <input
            ref={titleInput}
            value={title}
            disabled={creating}
            required
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label>
          Project
          <select
            value={projectId}
            disabled={creating}
            onChange={(event) => setProjectId(event.target.value)}
          >
            {board.projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        <p className={styles.help}>
          Nothing runs until you queue it.
          {!source.conversation &&
            projectId === source.projectId &&
            " If the original task has a worktree, the fork gets its own with the unmerged changes up to this response."}
        </p>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <footer className={styles.formFooter}>
          <button type="button" disabled={creating} onClick={onClose}>
            Cancel
          </button>
          <button className={styles.primary} disabled={creating || !title.trim()}>
            {creating ? "Creating…" : "Create draft"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
