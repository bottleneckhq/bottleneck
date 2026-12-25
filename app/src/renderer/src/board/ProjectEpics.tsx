import { GENERAL_PROJECT_ID, type Project, type Task } from "#schema";
import { useState, type FormEvent } from "react";

import { api } from "../api";
import styles from "../App.module.css";
import { EpicTaskPicker } from "./EpicTaskPicker";
import { Markdown } from "./Markdown";
import { StatusBadge } from "./StatusBadge";
import { errorMessage } from "./task-display";

export function ProjectEpics({
  project,
  tasks,
  initialEpicId,
  onSelectTask,
  onChange,
  onOpenEpic,
}: {
  project: Project;
  /** This project's tasks, including its epic cards. */
  tasks: Task[];
  initialEpicId?: string | undefined;
  onOpenEpic?: ((id: string | undefined) => void) | undefined;
  onSelectTask: (id: string) => void;
  onChange?: (() => void) | undefined;
}) {
  const [localId, setLocalId] = useState(initialEpicId);
  const id = onOpenEpic ? initialEpicId : localId;
  const open = onOpenEpic ?? setLocalId;
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (project.id === GENERAL_PROJECT_ID) return null;
  const epics = tasks.filter((task) => task.epic);
  const unassigned = tasks.filter(
    (task) => task.projectId === project.id && !task.epic && !task.epicId,
  );

  async function action(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
      onChange?.();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>, work: (data: FormData) => Promise<unknown>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void action(async () => {
      await work(data);
      form.reset();
    });
  }

  function fields(titleLabel: string, bodyLabel: string, epic?: Task) {
    return (
      <>
        <label>
          {titleLabel}
          <input name="title" required maxLength={200} defaultValue={epic?.title} />
        </label>
        <label>
          {bodyLabel}
          <textarea name="body" maxLength={12000} rows={3} defaultValue={epic?.body} />
        </label>
      </>
    );
  }

  const text = (data: FormData, name: string) => String(data.get(name));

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
          onSubmit={(event) =>
            submit(event, async (data) => {
              const { task } = await api.call("epics.create", {
                projectId: project.id,
                title: text(data, "title"),
                body: text(data, "body"),
              });
              setCreating(false);
              open(task.id);
            })
          }
        >
          {fields("Epic title", "Plan and goal")}
          <button disabled={busy}>Create epic</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {epics.length === 0 && !creating && <p className={styles.help}>No epics yet</p>}
      {epics.map((epic) => {
        const members = tasks.filter((task) => task.epicId === epic.id);
        const done = members.filter((task) => task.status === "done").length;
        return (
          <div className={styles.epicSection} key={epic.id}>
            <button
              type="button"
              aria-expanded={id === epic.id}
              onClick={() => open(id === epic.id ? undefined : epic.id)}
            >
              {epic.title} · {done} of {members.length} done
            </button>
            {id === epic.id && (
              <>
                {editing === epic.id ? (
                  <form
                    className={styles.epicForm}
                    onSubmit={(event) =>
                      submit(event, async (data) => {
                        await api.call("epics.update", {
                          id: epic.id,
                          title: text(data, "title"),
                          body: text(data, "body"),
                        });
                        setEditing(undefined);
                      })
                    }
                  >
                    {fields("Epic title", "Plan and goal", epic)}
                    <div className={styles.epicRow}>
                      <button disabled={busy}>Save</button>
                      <button type="button" onClick={() => setEditing(undefined)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    {epic.body && <Markdown text={epic.body} />}
                    <button type="button" onClick={() => setEditing(epic.id)}>
                      Edit notes
                    </button>
                  </>
                )}
                {members.map((task) => (
                  <div className={styles.epicRow} key={task.id}>
                    <button type="button" onClick={() => onSelectTask(task.id)}>
                      {task.title}
                    </button>
                    <StatusBadge status={task.status} />
                    <button
                      type="button"
                      aria-label={`Remove ${task.title} from epic`}
                      disabled={busy}
                      onClick={() =>
                        void action(() =>
                          api.call("epics.setTask", { taskId: task.id, epicId: null }),
                        )
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <EpicTaskPicker
                  tasks={unassigned}
                  disabled={busy}
                  onSelect={(taskId) =>
                    void action(() => api.call("epics.setTask", { taskId, epicId: epic.id }))
                  }
                />
                <form
                  className={styles.epicForm}
                  onSubmit={(event) =>
                    submit(event, (data) =>
                      api.call("epics.addTask", {
                        id: epic.id,
                        title: text(data, "title"),
                        body: text(data, "body"),
                      }),
                    )
                  }
                >
                  {fields("New task title", "Task prompt")}
                  <button disabled={busy}>Save draft</button>
                </form>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
