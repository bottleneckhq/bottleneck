import type { Project } from "#schema";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import styles from "../App.module.css";
import { Modal } from "./Modal";
import { folderName } from "./workspace-display";
import { errorMessage } from "./task-display";
import type { BoardState } from "./use-board";
import { api } from "../api";
import { executionLimitsKey, readExecutionLimits } from "../../../shared/execution";
import {
  epicBranchPatternError,
  projectDefaultsKey,
  readWorktreeConfig,
  worktreeConfigKey,
} from "../../../shared/worktrees";
import { DefaultBranchFields } from "./DefaultBranchFields";
import { WorktreeFields, worktreeConfig, worktreeForm, type WorktreeForm } from "./WorktreeFields";

/** Adds a project, or edits `project` and its paths on this device. */
export function ProjectDialog({
  board,
  project,
  onClose,
  onSaved,
}: {
  board: BoardState;
  project?: Project;
  onClose: () => void;
  onSaved: (project: Project) => void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [repoPath, setRepoPath] = useState("");
  const [defaultBranch, setDefaultBranch] = useState(project?.defaultBranch ?? "");
  const [extraPaths, setExtraPaths] = useState<string[]>([]);
  const [worktrees, setWorktrees] = useState<WorktreeForm>(() => worktreeForm(null));
  /** The saved setting, or the defaults a new project is created with, so unchanged and newer fields are left alone. */
  const savedWorktrees = useRef<unknown>(null);
  /** A folder known not to be a Git repository. */
  const [plainFolder, setPlainFolder] = useState<string | null>(null);
  /** Extra directories known not to get their own worktree. */
  const [sharedPaths, setSharedPaths] = useState<string[]>([]);
  /** Each saved folder's default branch in Git, by path. */
  const [detectedBranches, setDetectedBranches] = useState<ReadonlyMap<string, string | null>>(
    () => new Map(),
  );
  const [agentsPerProject, setAgentsPerProject] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [loadingDefaults, setLoadingDefaults] = useState(project === undefined);
  const [loadingPaths, setLoadingPaths] = useState(project !== undefined);
  const pickerOpen = useRef(false);
  const repoId = useId();
  const busy = board.busy || picking || loadingPaths;
  const [error, setError] = useState<string | null>(null);
  const projectId = project?.id;
  useEffect(() => {
    if (projectId) return;
    let current = true;
    api
      .call("settings.get", { scope: "app", projectId: null, key: projectDefaultsKey })
      .then(({ setting }) => {
        if (!current) return;
        savedWorktrees.current = setting?.value ?? null;
        setWorktrees(worktreeForm(setting?.value));
      })
      .catch((reason) => current && setError(errorMessage(reason)))
      .finally(() => current && setLoadingDefaults(false));
    return () => {
      current = false;
    };
  }, [projectId]);
  useEffect(() => {
    if (!projectId) return;
    let current = true;
    Promise.all([
      window.bottleneck.projectPaths(projectId),
      api.call("settings.get", { scope: "project", projectId, key: worktreeConfigKey }),
    ])
      .then(([paths, { setting }]) => {
        if (!current) return;
        savedWorktrees.current = setting?.value ?? null;
        setWorktrees(worktreeForm(setting?.value));
        if (!paths) return;
        setRepoPath(paths.repoPath);
        setExtraPaths(paths.extraDirectoryPaths);
        setSharedPaths(
          paths.extraDirectoryPaths.filter((path) => !paths.worktreeDirectoryPaths.includes(path)),
        );
        setDetectedBranches(
          new Map(paths.defaultBranches.map(({ path, detected }) => [path, detected])),
        );
        if (!paths.git) setPlainFolder(paths.repoPath);
      })
      .catch((reason) => current && setError(errorMessage(reason)))
      .finally(() => current && setLoadingPaths(false));
    return () => {
      current = false;
    };
  }, [projectId]);
  useEffect(() => {
    let current = true;
    api.call("settings.get", { scope: "app", projectId: null, key: executionLimitsKey }).then(
      ({ setting }) => {
        if (current) setAgentsPerProject(readExecutionLimits(setting?.value).perProject);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);
  async function saveWorktrees(id: string) {
    const next = worktreeConfig(worktrees);
    const previous = savedWorktrees.current;
    if (JSON.stringify(next) === JSON.stringify(readWorktreeConfig(previous))) return;
    // A new project outside Git starts with worktrees off, unless they were turned on here.
    if (!project && next.enabled && readWorktreeConfig(previous).enabled)
      next.enabled = (await window.bottleneck.projectPaths(id))?.git ?? false;
    const kept =
      previous !== null && typeof previous === "object" && !Array.isArray(previous) ? previous : {};
    await api.call("settings.update", {
      scope: "project",
      projectId: id,
      key: worktreeConfigKey,
      value: { ...kept, ...next },
    });
  }
  async function pickFolder(extra: boolean) {
    if (pickerOpen.current) return;
    pickerOpen.current = true;
    setPicking(true);
    setError(null);
    try {
      if (extra) {
        const paths = await window.bottleneck.pickFolders();
        setExtraPaths((current) => [...new Set([...current, ...paths])]);
      } else {
        const path = await window.bottleneck.pickFolder();
        if (!path) return;
        setRepoPath(path);
        setName((current) => current || folderName(path));
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      pickerOpen.current = false;
      setPicking(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || loadingDefaults) return;
    const patternError = epicBranchPatternError(worktrees.epicBranchPattern);
    setError(patternError);
    if (patternError) return;
    try {
      const input = {
        name: name.trim(),
        repoPath: repoPath.trim(),
        defaultBranch: defaultBranch.trim() || null,
        extraDirectoryPaths: extraPaths,
      };
      if (project) {
        await saveWorktrees(project.id);
        onSaved(await board.updateProject({ id: project.id, ...input }));
        return;
      }
      const created = await board.createProject(input);
      // The project exists now, so a failure here must not invite adding it twice.
      await saveWorktrees(created.id).catch((reason) =>
        board.setError(
          `Project added, but its worktree settings could not be saved: ${errorMessage(reason)}`,
        ),
      );
      onSaved(created);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }
  const plain = plainFolder !== null && plainFolder === repoPath;
  const worktreePaths = extraPaths.filter((path) => !sharedPaths.includes(path));
  return (
    <Modal title={project ? "Project Settings" : "Add project"} busy={busy} onClose={onClose}>
      <form
        className={styles.form}
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <fieldset className={styles.fields} disabled={busy}>
          <div>
            <label htmlFor={repoId}>Project folder</label>
            <div className={styles.pathRow}>
              <input
                id={repoId}
                autoFocus
                required
                value={repoPath}
                onChange={(event) => setRepoPath(event.target.value)}
                placeholder="/absolute/path/to/folder"
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                onClick={() => {
                  void pickFolder(false);
                }}
              >
                Browse…
              </button>
            </div>
          </div>
          <p className={styles.help}>
            Use any existing local folder, such as a Git repository. Folder paths stay on this
            device.
          </p>
          <label>
            Name
            <input
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="My project"
            />
          </label>
          <div className={styles.directoryList} role="group" aria-label="Extra directories">
            <p className={styles.help}>Additional directories agents can access</p>
            {extraPaths.map((path) => (
              <div className={styles.pathRow} key={path}>
                <input value={path} readOnly aria-label="Extra directory" />
                <button
                  type="button"
                  aria-label={`Remove ${path}`}
                  onClick={() =>
                    setExtraPaths((current) => current.filter((item) => item !== path))
                  }
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => {
                void pickFolder(true);
              }}
            >
              Add directories…
            </button>
          </div>
          {!plain && !loadingPaths && (
            <DefaultBranchFields
              repoPath={repoPath}
              directoryPaths={worktreePaths}
              detected={detectedBranches}
              defaultBranch={defaultBranch}
              worktrees={worktrees}
              onDefaultBranch={setDefaultBranch}
              onWorktrees={setWorktrees}
            />
          )}
          <WorktreeFields
            value={worktrees}
            directories={worktreePaths.map(folderName)}
            unavailable={plain}
            agentsPerProject={agentsPerProject}
            onChange={setWorktrees}
          />
        </fieldset>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <footer className={styles.formFooter}>
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            className={styles.primary}
            disabled={busy || loadingDefaults || !name.trim() || !repoPath.trim()}
          >
            {project
              ? board.busy
                ? "Saving…"
                : "Save changes"
              : board.busy
                ? "Adding…"
                : "Add project"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
