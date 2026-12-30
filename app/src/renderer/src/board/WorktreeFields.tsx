import styles from "../App.module.css";
import {
  readWorktreeConfig,
  worktreeSetup,
  type WorktreeConfig,
  type WorktreeSetup,
} from "../../../shared/worktrees";

/** One directory's setup while it is edited. */
export interface SetupForm extends Omit<WorktreeSetup, "copyFiles"> {
  /** One path per line, kept as typed. */
  copyFiles: string;
}
export interface DirectoryForm extends SetupForm {
  defaultBranch: string;
}
export interface WorktreeForm extends SetupForm {
  conventionalCommits: boolean;
  conventionalBranches: boolean;
  epicBranchPattern: string;
  enabled: boolean;
  /** Extra directories' settings by folder name, including ones no longer in the project. */
  directories: Record<string, DirectoryForm>;
}

const setupForm = ({ copyFiles, setupCommand, checkCommand }: WorktreeSetup): SetupForm => ({
  copyFiles: copyFiles.join("\n"),
  setupCommand,
  checkCommand,
});
const setupValue = ({ copyFiles, setupCommand, checkCommand }: SetupForm) => ({
  copyFiles: copyFiles.split("\n"),
  setupCommand,
  checkCommand,
});
const emptyDirectory: DirectoryForm = {
  ...setupForm(worktreeSetup(readWorktreeConfig(null))),
  defaultBranch: "",
};

export const directoryForm = (form: WorktreeForm, name: string): DirectoryForm =>
  Object.hasOwn(form.directories, name) ? form.directories[name]! : emptyDirectory;

export const changeDirectory = (
  form: WorktreeForm,
  name: string,
  change: Partial<DirectoryForm>,
): WorktreeForm => ({
  ...form,
  directories: { ...form.directories, [name]: { ...directoryForm(form, name), ...change } },
});

export function worktreeForm(value: unknown): WorktreeForm {
  const config = readWorktreeConfig(value);
  return {
    conventionalCommits: config.conventionalCommits,
    conventionalBranches: config.conventionalBranches,
    epicBranchPattern: config.epicBranchPattern,
    enabled: config.enabled,
    ...setupForm(config),
    directories: Object.fromEntries(
      Object.entries(config.directories).map(([name, setup]) => [
        name,
        { ...setupForm(setup), defaultBranch: setup.defaultBranch },
      ]),
    ),
  };
}
/** Trims and drops blank lines the same way reading the setting does. */
export const worktreeConfig = (form: WorktreeForm): WorktreeConfig =>
  readWorktreeConfig({
    conventionalCommits: form.conventionalCommits,
    conventionalBranches: form.conventionalBranches,
    epicBranchPattern: form.epicBranchPattern,
    enabled: form.enabled,
    ...setupValue(form),
    directories: Object.fromEntries(
      Object.entries(form.directories).map(([name, setup]) => [
        name,
        { ...setupValue(setup), defaultBranch: setup.defaultBranch },
      ]),
    ),
  });

/** A project's worktree settings, inside the project form. */
export function WorktreeFields({
  value,
  directories,
  unavailable,
  agentsPerProject,
  onChange,
}: {
  value: WorktreeForm;
  /** The names of extra directories that can have their own worktree. */
  directories: readonly string[];
  unavailable: boolean;
  agentsPerProject: number | null;
  onChange: (value: WorktreeForm) => void;
}) {
  const names = [...new Set(directories)];
  const repeated = names.filter(
    (name) => directories.filter((other) => other.toLowerCase() === name.toLowerCase()).length > 1,
  );
  return (
    <div className={styles.worktreeFields} role="group" aria-label="Git worktrees">
      <label className={styles.worktreeToggle}>
        <input
          type="checkbox"
          checked={value.enabled}
          disabled={unavailable && !value.enabled}
          onChange={(event) => onChange({ ...value, enabled: event.target.checked })}
        />
        Use Git worktrees
      </label>
      <p className={styles.help}>
        {unavailable
          ? "This folder is not a Git repository, so tasks run in it directly."
          : "Each task runs on its own branch and merges back when finished. New task can override this."}
        {!unavailable && names.length > 0 && (
          <> Additional directories in Git get a branch and worktree too.</>
        )}
        {!unavailable && value.enabled && agentsPerProject === 1 && (
          <> Agents per project is 1, so tasks still run one at a time (Settings → General).</>
        )}
      </p>
      {!unavailable && (
        <label className={styles.worktreeToggle}>
          <input
            type="checkbox"
            checked={value.conventionalCommits}
            onChange={(event) => onChange({ ...value, conventionalCommits: event.target.checked })}
          />
          Use Conventional Commits for merge messages
        </label>
      )}
      {!unavailable && (
        <>
          <label className={styles.worktreeToggle}>
            <input
              type="checkbox"
              checked={value.conventionalBranches}
              onChange={(event) =>
                onChange({ ...value, conventionalBranches: event.target.checked })
              }
            />
            Use conventional names for task branches
          </label>
          <label>
            Epic branch name
            <input
              value={value.epicBranchPattern}
              onChange={(event) => onChange({ ...value, epicBranchPattern: event.target.value })}
              placeholder="epic/{title}"
              autoComplete="off"
              spellCheck={false}
            />
            <span className={styles.help}>
              Suggested when you set an epic’s branch. {"{title}"} becomes the epic’s title.
            </span>
          </label>
        </>
      )}
      {!unavailable && repeated.length > 0 && (
        <p role="alert" className={styles.error}>
          Two additional directories are named {repeated[0]}. Tasks can&apos;t use worktrees until
          you rename one or remove it.
        </p>
      )}
      {!unavailable && (
        <>
          <SetupFields
            title="Worktree setup"
            folder="the project folder"
            value={value}
            onChange={(setup) => onChange({ ...value, ...setup })}
          />
          {names.map((name) => (
            <SetupFields
              key={name}
              title={`Worktree setup for ${name}`}
              folder={name}
              value={directoryForm(value, name)}
              onChange={(setup) => onChange(changeDirectory(value, name, setup))}
            />
          ))}
        </>
      )}
    </div>
  );
}

export function SetupFields({
  title,
  folder,
  value,
  onChange,
}: {
  title: string;
  /** What copied paths are relative to. */
  folder: string;
  value: SetupForm;
  onChange: (value: SetupForm) => void;
}) {
  return (
    <details className={styles.advanced}>
      <summary>{title}</summary>
      <label>
        Ignored files to copy
        <textarea
          rows={2}
          value={value.copyFiles}
          onChange={(event) => onChange({ ...value, copyFiles: event.target.value })}
          placeholder=".env"
          spellCheck={false}
        />
        <span className={styles.help}>One path per line, relative to {folder}.</span>
      </label>
      <label>
        Setup command
        <input
          value={value.setupCommand}
          onChange={(event) => onChange({ ...value, setupCommand: event.target.value })}
          placeholder="pnpm install"
          spellCheck={false}
        />
        <span className={styles.help}>Runs in each new worktree before the agent starts.</span>
      </label>
      <label>
        Check command
        <input
          value={value.checkCommand}
          onChange={(event) => onChange({ ...value, checkCommand: event.target.value })}
          placeholder="pnpm test"
          spellCheck={false}
        />
        <span className={styles.help}>Must pass before merging; failures go to the agent.</span>
      </label>
      <p className={styles.help}>Both commands run as you, outside the agent’s sandbox.</p>
    </details>
  );
}
