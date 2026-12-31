import { useEffect, useRef, useState } from "react";

import styles from "../App.module.css";
import { api } from "../api";
import { epicBranchPatternError, projectDefaultsKey } from "../../../shared/worktrees";
import { errorMessage } from "./task-display";
import { SetupFields, worktreeConfig, worktreeForm, type WorktreeForm } from "./WorktreeFields";

const identity = { scope: "app", projectId: null, key: projectDefaultsKey } as const;

const switches = [
  {
    key: "enabled",
    label: "Use Git worktrees",
    description:
      "Each task runs on its own branch and merges back when finished. Folders outside Git start with this off.",
  },
  {
    key: "conventionalCommits",
    label: "Use Conventional Commits",
    description: "Suggest merge messages such as feat: add search.",
  },
  {
    key: "conventionalBranches",
    label: "Use conventional branches",
    description:
      "Name task branches feature/…, bugfix/…, or chore/…, based on the prompt, instead of bottleneck/….",
  },
] as const;

/** What new projects start with. Each project keeps its own copy, edited in Project Settings. */
export function ProjectsSettings() {
  const [form, setForm] = useState<WorktreeForm>(() => worktreeForm(null));
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useRef<unknown>(null);
  /** Saves run one at a time so quick edits land in order. */
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let mounted = true;
    void api
      .call("settings.get", identity)
      .then(({ setting }) => {
        if (!mounted) return;
        saved.current = setting?.value ?? null;
        setForm(worktreeForm(saved.current));
        setLoaded(true);
      })
      .catch((reason) => {
        if (mounted) setError(errorMessage(reason));
      });
    return () => {
      mounted = false;
    };
  }, []);

  function save(next: WorktreeForm) {
    const patternError = epicBranchPatternError(next.epicBranchPattern);
    setError(patternError);
    // Other choices still save while the name needs fixing.
    const config = worktreeConfig(
      patternError
        ? { ...next, epicBranchPattern: worktreeForm(saved.current).epicBranchPattern }
        : next,
    );
    queue.current = queue.current.then(async () => {
      const previous = saved.current;
      if (JSON.stringify(config) === JSON.stringify(worktreeConfig(worktreeForm(previous)))) return;
      // Preserve fields written by newer clients.
      const kept =
        previous !== null && typeof previous === "object" && !Array.isArray(previous)
          ? previous
          : {};
      try {
        const { setting } = await api.call("settings.update", {
          ...identity,
          value: { ...kept, ...config },
        });
        saved.current = setting.value;
      } catch (reason) {
        setError(errorMessage(reason));
        setForm(worktreeForm(saved.current));
      }
    });
  }

  return (
    <div className={styles.form}>
      <p className={styles.help}>
        Defaults for projects you add from now on. To change an existing project, open its Project
        Settings.
      </p>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.agentSettingsCard}>
        {switches.map(({ key, label, description }) => (
          <label key={key} className={styles.limitField}>
            <span className={styles.agentModeText}>
              <span>{label}</span>
              <small>{description}</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              className={styles.switch}
              aria-label={label}
              checked={form[key]}
              disabled={!loaded}
              onChange={(event) => {
                const next = { ...form, [key]: event.target.checked };
                setForm(next);
                save(next);
              }}
            />
          </label>
        ))}
      </div>
      {/* Text saves when its field loses focus. */}
      <fieldset className={styles.fields} disabled={!loaded} onBlur={() => save(form)}>
        <label>
          Epic branch name
          <input
            value={form.epicBranchPattern}
            onChange={(event) => setForm({ ...form, epicBranchPattern: event.target.value })}
            placeholder="epic/{title}"
            autoComplete="off"
            spellCheck={false}
          />
          <span className={styles.help}>
            Suggested when you set an epic’s branch. {"{title}"} becomes the epic’s title, as in
            epic/new-checkout. Leave blank for no suggestion.
          </span>
        </label>
        <SetupFields
          title="Worktree setup"
          folder="the project folder"
          value={form}
          onChange={(setup) => setForm({ ...form, ...setup })}
        />
      </fieldset>
    </div>
  );
}
