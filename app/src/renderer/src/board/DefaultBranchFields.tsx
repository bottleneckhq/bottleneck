import styles from "../App.module.css";
import { changeDirectory, directoryForm, type WorktreeForm } from "./WorktreeFields";
import { folderName } from "./workspace-display";

/** The default branch of each of a project's directories in Git, inside the project form. */
export function DefaultBranchFields({
  repoPath,
  directoryPaths,
  detected,
  defaultBranch,
  worktrees,
  onDefaultBranch,
  onWorktrees,
}: {
  repoPath: string;
  /** The extra directories that can have their own branch. */
  directoryPaths: readonly string[];
  /** Each saved folder's default in Git. Folders added since are missing. */
  detected: ReadonlyMap<string, string | null>;
  /** The project folder's. The others are in `worktrees`, by folder name. */
  defaultBranch: string;
  worktrees: WorktreeForm;
  onDefaultBranch: (branch: string) => void;
  onWorktrees: (value: WorktreeForm) => void;
}) {
  const field = (path: string, value: string, onChange: (branch: string) => void) => {
    const branch = detected.get(path);
    return (
      <label key={path} title={path}>
        {folderName(path) || "Project folder"}
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={branch ? `${branch} (default)` : "Repository default"}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
    );
  };
  return (
    <div className={styles.directoryList} role="group" aria-label="Default branches">
      <p className={styles.help}>
        Default branch for each directory. New epic branches start from it. If you enter one here,
        new worktree tasks start from it and merge into it too. Otherwise they use the branch that
        is checked out.
      </p>
      {field(repoPath, defaultBranch, onDefaultBranch)}
      {directoryPaths.map((path) => {
        const name = folderName(path);
        return field(path, directoryForm(worktrees, name).defaultBranch, (branch) =>
          onWorktrees(changeDirectory(worktrees, name, { defaultBranch: branch })),
        );
      })}
    </div>
  );
}
