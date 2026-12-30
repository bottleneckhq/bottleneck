import { GENERAL_PROJECT_ID, type Epic, type Project, type Task } from "#schema";
import { useState } from "react";

import styles from "../App.module.css";
import { useOpenInTab } from "./open-reference";
import { emptyEpicFields, EpicFields } from "./EpicFields";
import { epicProgress, errorMessage } from "./task-display";
import { useTaskIdMenuProps } from "./TaskIdMenu";
import type { BoardState } from "./use-board";

/** A project's epics and how far along each is. Choosing one opens its page. */
export function ProjectEpics({
  project,
  epics,
  tasks,
  onOpen,
  onCreate,
}: {
  project: Project;
  epics: Epic[];
  tasks: Task[];
  onOpen: (id: string) => void;
  onCreate: BoardState["createEpic"];
}) {
  const [creating, setCreating] = useState(false);
  const [fields, setFields] = useState(emptyEpicFields);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const epicIdMenuProps = useTaskIdMenuProps("epic");
  const openInTab = useOpenInTab();

  if (project.id === GENERAL_PROJECT_ID) return null;

  async function create() {
    setBusy(true);
    setError("");
    try {
      onOpen((await onCreate({ projectId: project.id, ...fields })).id);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.projectCard} aria-label="Epics">
      <div className={styles.projectSectionHeading}>
        <h3>Epics</h3>
        <button type="button" onClick={() => setCreating(!creating)}>
          {creating ? "Cancel" : "New epic"}
        </button>
      </div>
      {creating && (
        <form
          className={styles.epicForm}
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <EpicFields
            titleLabel="Epic title"
            bodyLabel="Plan and goal"
            value={fields}
            onChange={setFields}
          />
          <button disabled={busy}>Create epic</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {epics.length === 0 && !creating && <p className={styles.help}>No epics yet</p>}
      {epics.length > 0 && (
        <ul className={styles.epicList}>
          {epics.map((epic) => (
            <li key={epic.id}>
              <button
                type="button"
                className={styles.epicLink}
                {...epicIdMenuProps(epic.id)}
                onClick={(event) => {
                  if (!openInTab(event, { kind: "epic", id: epic.id })) onOpen(epic.id);
                }}
              >
                <span>{epic.title}</span>
                <span className={styles.count}>
                  {epicProgress(tasks.filter((task) => task.epicId === epic.id))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
