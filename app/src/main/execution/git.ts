import { execFile, spawn } from "node:child_process";
import { constants, existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";

import type { LocalEdits } from "../../shared/ipc.js";
import { canonical, inside } from "../agents/boundary.js";

/** Bottleneck's own commits skip hooks and signing, so neither can block saving a task's work. */
const internal = [
  "-c",
  `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
  "-c",
  "commit.gpgSign=false",
  "-c",
  "merge.conflictStyle=merge",
];

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

class GitOutputLimitError extends Error {}

function gitEnvironment(): NodeJS.ProcessEnv {
  // A Git hook or wrapper that launched Bottleneck must not redirect these commands.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX)$/.test(key),
    ),
  );
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", LC_ALL: "C" };
}

/** Runs Git without a shell. A nonzero exit is returned; failing to run Git at all throws. */
function tryGit(
  cwd: string,
  args: string[],
  extraEnv: Record<string, string> = {},
  stdin?: string,
  timeout = 10 * 60_000,
  maxBuffer = 64 * 1024 * 1024,
): Promise<GitResult> {
  return new Promise((done, fail) => {
    const child = execFile(
      "git",
      args,
      {
        cwd,
        env: { ...gitEnvironment(), ...extraEnv },
        timeout,
        maxBuffer,
      },
      (error, stdout, stderr) => {
        if (!error) done({ code: 0, stdout, stderr });
        else if (typeof error.code === "number") done({ code: error.code, stdout, stderr });
        else if (error.code === "ENOENT" && existsSync(cwd))
          fail(new Error("Git is not installed, or Bottleneck could not find it."));
        else if (
          error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" &&
          error.message.startsWith("stdout ")
        )
          fail(new GitOutputLimitError("These changes are too large to read."));
        else if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
          fail(new Error("These changes are too large to read."));
        else fail(new Error(error.killed ? "Git took too long and was stopped." : error.message));
      },
    );
    if (stdin !== undefined) {
      child.stdin?.on("error", fail);
      child.stdin?.end(stdin);
    }
  });
}

async function git(cwd: string, args: string[]): Promise<string> {
  return (await gitOutput(cwd, args)).trim();
}

async function gitOutput(
  cwd: string,
  args: string[],
  extraEnv: Record<string, string> = {},
  stdin?: string,
): Promise<string> {
  const { code, stdout, stderr } = await tryGit(cwd, args, extraEnv, stdin);
  if (code !== 0) throw new Error(stderr.trim() || stdout.trim() || `Git failed (${code}).`);
  return stdout;
}

const lines = (text: string) => text.split("\n").filter(Boolean);
const pathsIn = (text: string) => text.split("\0").filter(Boolean);
export const branchRef = (branch: string) => `refs/heads/${branch}`;
const literalPath = (path: string) => `:(top,literal)${path}`;
const worktreeGitDir = (folder: string) => git(folder, ["rev-parse", "--absolute-git-dir"]);
const ownerFile = (gitDir: string) => join(gitDir, "bottleneck-owner");

async function registeredWorktrees(folder: string) {
  return (await gitOutput(folder, ["worktree", "list", "--porcelain", "-z"]))
    .split("\0\0")
    .filter(Boolean)
    .map((entry) => {
      const [location = "", ...fields] = pathsIn(entry);
      return {
        path: location.slice("worktree ".length),
        branch: fields.find((field) => field.startsWith("branch "))?.slice("branch ".length),
        head: fields.find((field) => field.startsWith("HEAD "))?.slice("HEAD ".length),
      };
    });
}

async function commitOf(cwd: string, ref: string): Promise<string | null> {
  const { code, stdout } = await tryGit(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`,
  ]);
  return code === 0 ? stdout.trim() : null;
}

const locks = new Map<string, Promise<unknown>>();
/** Changes to a repository's shared branches and worktree list run one at a time. */
async function locked<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const key = await sharedGitDir(folder);
  const result = (locks.get(key) ?? Promise.resolve()).then(work);
  const settled = result.catch(() => {});
  locks.set(key, settled);
  void settled.then(() => {
    if (locks.get(key) === settled) locks.delete(key);
  });
  return result;
}

export async function isRepository(folder: string): Promise<boolean> {
  return tryGit(folder, ["rev-parse", "--is-inside-work-tree"]).then(
    ({ code, stdout }) => code === 0 && stdout.trim() === "true",
    () => false,
  );
}

/** Like `isRepository`, but also true for a bare repository, which has branches and no files. */
export const hasRepository = (folder: string): Promise<boolean> =>
  tryGit(folder, ["rev-parse", "--git-dir"]).then(
    ({ code }) => code === 0,
    () => false,
  );

export interface Checkout {
  branch: string;
  commit: string;
  /** The folder's path inside its repository, or empty at the top. */
  prefix: string;
  /** Files with uncommitted changes, which a new worktree does not include. */
  uncommitted: number;
}

/** What a project folder has checked out. Throws when a task could not merge back into it. */
export async function readCheckout(folder: string, name = "The project folder"): Promise<Checkout> {
  if (!(await isRepository(folder)))
    throw new Error(
      "This project's folder is not a Git repository, so its tasks can't use worktrees.",
    );
  // A branch switch must not land between reading the branch and its commit.
  return locked(folder, async () => {
    const head = await tryGit(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (head.code !== 0)
      throw new Error(
        `${name} has no branch checked out. Check out the branch this task should merge into, then try again.`,
      );
    const commit = await commitOf(folder, "HEAD");
    if (!commit)
      throw new Error(
        `${name}'s repository has no commits yet. Make a first commit, then try again.`,
      );
    return {
      branch: head.stdout.trim(),
      commit,
      prefix: (await git(folder, ["rev-parse", "--show-prefix"])).replace(/\/$/, ""),
      uncommitted: lines(await git(folder, ["status", "--porcelain"])).length,
    };
  });
}

export const branchCommit = (folder: string, branch: string) => commitOf(folder, branchRef(branch));

/** Adds a worktree on a new branch, or on the existing one when `from` is omitted. */
export function addWorktree(
  folder: string,
  input: { path: string; branch: string; owner: string; from?: string; previousGitDir?: string },
): Promise<string> {
  return locked(folder, async () => {
    const { path, branch, from, owner, previousGitDir } = input;
    if (await lstat(path).catch(missingPath))
      throw new Error(`The worktree path is already occupied: ${path}`);
    if (from && (await branchCommit(folder, branch)))
      throw new Error(`The worktree branch already exists: ${branch}`);
    // Restore only this task's stale registration. Other worktrees can be on offline disks.
    if (!from)
      await removeRegisteredWorktree(folder, {
        path,
        branch,
        owner,
        gitDir: previousGitDir,
        deleteBranch: false,
      });
    // Only now, so a refusal above leaves no empty folder behind.
    await mkdir(dirname(path), { recursive: true });
    await git(folder, [
      ...internal,
      "worktree",
      "add",
      ...(from ? ["-b", branch, path, from] : [path, branch]),
    ]);
    const gitDir = await worktreeGitDir(path);
    await writeFile(ownerFile(gitDir), owner, { flag: "wx", mode: 0o600 });
    return gitDir;
  });
}

function missingPath(error: unknown): null {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  throw error;
}

interface OwnedWorktree {
  path: string;
  branch: string;
  owner: string;
  gitDir?: string | undefined;
  deleteBranch: boolean;
  /** Let Git refuse removal if a successfully merged checkout has fresh edits. */
  preserveChanges?: boolean;
  /** The task was deleted, so whatever state its worktree is in goes too. */
  discard?: boolean;
}

async function removeRegisteredWorktree(folder: string, input: OwnedWorktree): Promise<void> {
  // Git lists the original checkout first. Its path survives removal of a linked worktree.
  const [main, ...linked] = await registeredWorktrees(folder);
  // The folders above it can be gone too.
  const path = join(canonical(dirname(input.path)), basename(input.path));
  const entry = linked.find((candidate) => candidate.path === path);
  const present = await lstat(path).catch(missingPath);
  const ref = branchRef(input.branch);
  // Discarding still deletes the branch when the worktree is already gone.
  if (!entry && !present && !input.discard) return;
  // Discarding a worktree proven to be the task's doesn't depend on what it has checked out.
  const anyBranch = input.discard && input.gitDir;
  if (
    !main ||
    ((entry || present) && (!entry || (!anyBranch && entry.branch !== ref))) ||
    (present &&
      (!present.isDirectory() || (input.gitDir && (await worktreeGitDir(path)) !== input.gitDir)))
  )
    throw new Error(`The folder is no longer registered as this task's worktree: ${path}`);
  if (
    entry &&
    input.gitDir &&
    (await readFile(ownerFile(input.gitDir), "utf8").catch(missingPath)) !== input.owner
  )
    throw new Error(`The worktree registration no longer belongs to this task: ${path}`);

  const tip = input.deleteBranch ? await branchCommit(main.path, input.branch) : null;
  if (entry)
    await git(main.path, [
      ...internal,
      "worktree",
      "remove",
      ...(input.preserveChanges ? [] : ["--force"]),
      path,
    ]);
  // A different checkout can have taken the branch while the folder was being removed.
  if (tip && !(await registeredWorktrees(main.path)).some((worktree) => worktree.branch === ref))
    await git(main.path, [...internal, "update-ref", "-d", ref, tip]);
}

export async function assertWorktreeOwner(
  path: string,
  gitDir: string,
  owner: string,
): Promise<void> {
  if (
    (await worktreeGitDir(path)) !== gitDir ||
    (await readFile(ownerFile(gitDir), "utf8").catch(missingPath)) !== owner
  )
    throw new Error("The folder no longer belongs to this task's worktree.");
}

/**
 * Deletes a worktree's folder, and its branch when asked. Missing parts are ignored.
 * `folder` is any folder in the repository, including the worktree itself.
 */
export function removeWorktree(folder: string, input: OwnedWorktree): Promise<void> {
  return locked(folder, () => removeRegisteredWorktree(folder, input));
}

/** Copies Git-ignored files into a worktree. Returns the listed paths that don't exist. */
export async function copyIgnored(
  from: string,
  to: string,
  paths: readonly string[],
): Promise<{ missing: string[]; copied: string[] }> {
  const missing: string[] = [];
  const copied: string[] = [];
  for (const path of paths) {
    const source = resolve(from, path);
    if (isAbsolute(path) || normalize(path).split(/[\\/]/).includes(".."))
      throw new Error(`Files to copy must be inside the project folder: ${path}`);
    if (!existsSync(source)) {
      missing.push(path);
      continue;
    }
    if (!inside(source, from))
      throw new Error(`Files to copy must be inside the project folder: ${path}`);
    const destination = resolve(to, path);
    if (!inside(destination, to))
      throw new Error(`Files to copy must stay inside the worktree: ${path}`);
    // The source checkout can have local ignore rules the new checkout does not inherit.
    for (const folder of [from, to]) {
      if ((await tryGit(folder, ["check-ignore", "--quiet", "--", path])).code !== 0)
        throw new Error(
          `${path} is not ignored by Git in ${folder}. Only ignored files can be copied.`,
        );
    }
    const relativePath = relative(to, destination).split(sep).join("/");
    if (await git(to, ["ls-files", "--", `:(literal)${relativePath}`]))
      throw new Error(`${path} contains tracked files in the worktree.`);
    await mkdir(dirname(destination), { recursive: true });
    await cp(source, destination, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    copied.push(relativePath);
  }
  return { missing, copied };
}

const unmergedPaths = async (worktree: string) =>
  pathsIn(await gitOutput(worktree, ["diff", "--name-only", "--diff-filter=U", "-z"]));

/** ORT records its initial result, including files with no textual conflict markers. */
async function unresolved(top: string): Promise<string[]> {
  const files = await unmergedPaths(top);
  if (files.length === 0) return [];
  const snapshot = await tryGit(top, ["rev-parse", "--verify", "--quiet", "AUTO_MERGE^{tree}"]);
  // Older Git versions and other merge strategies require explicit staging.
  if (snapshot.code !== 0) return files;
  const edited = new Set(
    pathsIn(await gitOutput(top, ["diff", "--name-only", "-z", snapshot.stdout.trim(), "--"])),
  );
  const found: string[] = [];
  for (const file of files) {
    if (!edited.has(file)) {
      found.push(file);
      continue;
    }
    const path = join(top, file);
    if (
      (await lstat(path).catch(missingPath))?.isFile() &&
      /^(<{2,}|>{2,})( |$)/m.test(await readFile(path, "utf8"))
    )
      found.push(file);
  }
  return found;
}

/** A merge, or a task's changes being moved onto another branch, waits for its conflicts. */
export const mergeOpen = async (worktree: string) =>
  (await commitOf(worktree, "MERGE_HEAD")) !== null ||
  (await commitOf(worktree, "CHERRY_PICK_HEAD")) !== null;

/** Files a merge or move left in conflict that nobody has resolved yet. */
export async function openConflicts(worktree: string): Promise<string[]> {
  const top = await git(worktree, ["rev-parse", "--show-toplevel"]);
  return (await mergeOpen(top)) ? unresolved(top) : [];
}

/**
 * Saves task changes outside the copied paths. An open merge with unresolved
 * conflicts is returned to the caller without staging or committing.
 */
export async function commitAll(
  worktree: string,
  branch: string,
  message: string,
  protectedPaths: readonly string[] = [],
): Promise<{ conflicts: string[]; commit: string }> {
  const head = await tryGit(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (head.stdout.trim() !== branch)
    throw new Error(
      `The task's worktree is not on its branch. Check out ${branch} there, then try again.`,
    );
  const top = await git(worktree, ["rev-parse", "--show-toplevel"]);
  const merging = await mergeOpen(top);
  if (merging) {
    const conflicts = await unresolved(top);
    if (conflicts.length > 0)
      return { conflicts, commit: await git(worktree, ["rev-parse", "HEAD"]) };
  }
  // From the top, so a project in a subfolder still saves changes made elsewhere.
  if (protectedPaths.length > 0) {
    const tracked = await gitOutput(top, [
      "ls-files",
      "-z",
      "--",
      ...protectedPaths.map(literalPath),
    ]);
    if (tracked)
      throw new Error(
        `Copied worktree files are in the Git index. Remove these paths from the index before continuing: ${pathsIn(tracked).join(", ")}.`,
      );
    const changed = await gitOutput(top, [
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=all",
      "--",
      ".",
      ...protectedPaths.map((path) => `:(top,literal,exclude)${path}`),
    ]);
    // Passing an ignored path through an exclude pathspec to git add can itself fail.
    // Stage the changed paths from status instead, without applying pathspec magic to filenames.
    const paths = pathsIn(changed).map((entry) => entry.slice(3));
    if (paths.length > 0) {
      const result = await tryGit(
        top,
        ["--literal-pathspecs", "add", "--all", "--pathspec-from-file=-", "--pathspec-file-nul"],
        {},
        `${paths.join("\0")}\0`,
      );
      if (result.code !== 0)
        throw new Error(result.stderr.trim() || "Could not stage worktree changes.");
    }
  } else {
    await git(top, ["add", "--all"]);
  }
  if (merging || (await tryGit(top, ["diff", "--cached", "--quiet"])).code !== 0)
    await git(top, [...internal, "commit", "--no-verify", "--allow-empty", "-m", message]);
  return { conflicts: [], commit: await git(top, ["rev-parse", "HEAD"]) };
}

/** Merges the target's latest commit into the task branch. Conflicts are left in the files. */
export async function mergeTarget(
  worktree: string,
  target: string,
): Promise<{ targetCommit: string; conflicts: string[] }> {
  const targetCommit = await branchCommit(worktree, target);
  if (!targetCommit) throw new Error(`The branch ${target} no longer exists.`);
  return { targetCommit, conflicts: await mergeInto(worktree, targetCommit, `Merge ${target}`) };
}

/** Merges a commit into the task's branch. Returns files left with conflicts. */
export async function mergeInto(
  worktree: string,
  commit: string,
  message: string,
): Promise<string[]> {
  const { code, stdout, stderr } = await tryGit(worktree, [
    ...internal,
    "merge",
    "--ff",
    "--no-overwrite-ignore",
    "--no-autostash",
    "--no-edit",
    "--no-squash",
    "-m",
    message,
    commit,
  ]);
  if (code === 0) return [];
  const conflicts = await unmergedPaths(worktree);
  if (conflicts.length === 0) throw new Error(stderr.trim() || stdout.trim() || "Git merge failed");
  return conflicts;
}

/** Undoes a merge that `mergeTarget` left with conflicts, back to the task's last commit. */
export async function abortMerge(worktree: string): Promise<void> {
  await git(worktree, [...internal, "merge", "--abort"]);
}

/** Read both local tips in one process, including when one branch has disappeared. */
export async function mergeTips(folder: string, branch: string, target: string) {
  const ours = branchRef(branch);
  const theirs = branchRef(target);
  const refs = await gitOutput(folder, [
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    ours,
    theirs,
  ]);
  const tips = new Map(
    lines(refs).map((line) => {
      const space = line.indexOf(" ");
      return [line.slice(0, space), line.slice(space + 1)] as const;
    }),
  );
  return { ours: tips.get(ours), theirs: tips.get(theirs) };
}

/**
 * Files that would conflict if `theirs` were merged into `ours`, found without touching a
 * worktree, the index, or any ref. Null when Git can't tell, such as before version 2.38.
 */
export async function previewConflicts(
  folder: string,
  ours: string,
  theirs: string,
): Promise<string[] | null> {
  // merge-tree can run configured merge drivers. Only proceed when Git confirms
  // none are configured. A failed or slow preview must not block line counts.
  const preview = (args: string[]) => tryGit(folder, args, {}, undefined, 3000);
  try {
    const drivers = await preview([
      "config",
      "--name-only",
      "--get-regexp",
      "^merge[.].*[.]driver$",
    ]);
    if (drivers.code !== 1 || drivers.stderr) return null;
    const { code, stdout } = await preview([
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "-z",
      ours,
      theirs,
    ]);
    if (code === 0) return [];
    // Exit 1 also means the merge could not run at all; only a conflict prints a tree and files.
    const [tree, ...files] = pathsIn(stdout);
    return code === 1 && tree && files.length > 0 ? files : null;
  } catch {
    return null;
  }
}

/** Where a task's own changes go when they move to another branch. */
export interface Move {
  /** The task branch's commit, which holds its changes. */
  tip: string;
  /** Where its own changes start: everything before came from its target. */
  fork: string;
  /** The new target's commit, which the changes go on top of. */
  onto: string;
}

/**
 * Files that would conflict if `moveChanges` replayed a task's own changes onto another branch,
 * found like `previewConflicts`, without touching a worktree, the index, or any ref.
 */
export async function previewMove(folder: string, { tip, fork, onto }: Move) {
  try {
    // Starting both sides at the fork leaves out the commits only the old target has.
    const side = (commit: string) =>
      git(folder, ["commit-tree", `${commit}^{tree}`, "-p", fork, "-m", "Preview"]);
    return await previewConflicts(folder, await side(onto), await side(tip));
  } catch {
    return null;
  }
}

/**
 * Rebuilds a task branch on `onto` with one commit holding only the changes the task made after
 * `fork`. The worktree must be on the branch with its work saved. A conflict puts everything
 * back unless `keepConflicts`; then the files keep their markers, the branch points at `onto`,
 * and `commitAll` finishes the move once they are resolved.
 */
export function moveChanges(
  worktree: string,
  input: Move & { branch: string; message: string; keepConflicts: boolean },
): Promise<{ commit: string; conflicts: string[] }> {
  const { branch, tip, fork, onto, message, keepConflicts } = input;
  const ref = branchRef(branch);
  return locked(worktree, async () => {
    const head = await tryGit(worktree, ["symbolic-ref", "--quiet", "HEAD"]);
    if (head.stdout.trim() !== ref || (await commitOf(worktree, "HEAD")) !== tip)
      throw new Error("The task's branch changed. Try again.");
    const changes = await git(worktree, [
      "commit-tree",
      `${tip}^{tree}`,
      "-p",
      fork,
      "-m",
      message,
    ]);
    // The branch moves last, so an interruption leaves it, and the work, where it was.
    await git(worktree, [
      ...internal,
      "switch",
      "--quiet",
      "--no-overwrite-ignore",
      "--detach",
      onto,
    ]);
    const attach = async (commit: string) => {
      await git(worktree, [
        ...internal,
        "update-ref",
        "-m",
        "bottleneck: move task",
        ref,
        commit,
        tip,
      ]);
      await git(worktree, ["symbolic-ref", "HEAD", ref]);
    };
    async function restore() {
      if (await mergeOpen(worktree)) await git(worktree, [...internal, "cherry-pick", "--abort"]);
      await git(worktree, [...internal, "update-ref", ref, tip]);
      await git(worktree, [...internal, "switch", "--quiet", "--no-overwrite-ignore", branch]);
    }
    try {
      const picked = await tryGit(worktree, [
        ...internal,
        "cherry-pick",
        "--allow-empty",
        "--keep-redundant-commits",
        changes,
      ]);
      if (picked.code === 0) {
        const commit = await git(worktree, ["rev-parse", "HEAD"]);
        await attach(commit);
        return { commit, conflicts: [] };
      }
      const conflicts = await unmergedPaths(worktree);
      if (conflicts.length === 0)
        throw new Error(picked.stderr.trim() || picked.stdout.trim() || "Git cherry-pick failed");
      if (!keepConflicts) {
        await restore();
        return { commit: tip, conflicts };
      }
      await attach(onto);
      return { commit: onto, conflicts };
    } catch (error) {
      await restore().catch(() => {});
      throw error;
    }
  });
}

/** The folder, in any worktree of this repository, that has a branch checked out. */
async function checkedOutAt(worktree: string, branch: string): Promise<string | null> {
  for (const entry of await registeredWorktrees(worktree)) {
    if (entry.branch === branchRef(branch) && existsSync(entry.path)) return entry.path;
  }
  return null;
}

// Git has the actual refs locked at this point. A same-tip checkout or a rewind
// between discovery and merge must never advance a different ref or parent.
export const guardFastForward = `#!/bin/sh
[ "$1" = prepared ] || exit 0
head=0
branch=0
while read -r old new ref; do
  case "$ref" in
    HEAD)
      head=1
      # Git 2.46 and 2.47 give no old value here. The branch's line has it.
      case "$old" in *[!0]*) ;; *) old=$BOTTLENECK_LAND_PARENT ;; esac ;;
    refs/heads/*)
      [ "$ref" = "$BOTTLENECK_LAND_REF" ] || exit 1
      branch=1 ;;
    *) continue ;;
  esac
  [ "$old" = "$BOTTLENECK_LAND_PARENT" ] && [ "$new" = "$BOTTLENECK_LAND_COMMIT" ] || exit 1
done
[ "$head" = 0 ] || [ "$branch" = 1 ]
`;

async function fastForward(folder: string, target: string, parent: string, commit: string) {
  const hookRoot = await mkdtemp(join(tmpdir(), "bottleneck-git-"));
  try {
    await writeFile(join(hookRoot, "reference-transaction"), guardFastForward, { mode: 0o700 });
    const head = await tryGit(folder, ["symbolic-ref", "--quiet", "HEAD"]);
    if (head.stdout.trim() !== branchRef(target) || (await commitOf(folder, "HEAD")) !== parent)
      return null;
    return await tryGit(
      folder,
      [
        "-c",
        `core.hooksPath=${hookRoot}`,
        "merge",
        "--ff-only",
        "--no-overwrite-ignore",
        "--no-autostash",
        commit,
      ],
      {
        BOTTLENECK_LAND_REF: branchRef(target),
        BOTTLENECK_LAND_PARENT: parent,
        BOTTLENECK_LAND_COMMIT: commit,
      },
    );
  } finally {
    await rm(hookRoot, { recursive: true, force: true });
  }
}

/**
 * Names a commit of uncommitted edits. Once one is merged into a task's branch, the edits it
 * holds are part of the task, so landing the task over them loses nothing.
 */
const editsCommit = "Bottleneck: uncommitted edits";

/** How landing deals with uncommitted edits to files it also changes. */
interface LandingPlan {
  folder: string;
  /**
   * Edits the user has to decide about, or null when the landed files already have them all.
   * With a conflict, there is nothing to carry.
   */
  edits: LocalEdits | null;
  /** A commit with the edits on top of the target, for `mergeInto`. */
  commit: string;
  /** The edited files, merged with the landed changes. */
  files: { path: string; before: Buffer; beforeMode: number; merged: Buffer; mergedMode: number }[];
  /** `update-index --index-info` input that stages the landed, or the original, versions. */
  landed: string;
  original: string;
}

/**
 * Tests whether `folder`, which has the target checked out, can move from `parent` to `head`.
 * `head` is the commit with the merged result. Git refuses when a file it must update has
 * uncommitted edits, even to other lines, so those are merged here. Rejects if anything else is
 * in the way. Changes nothing there. Returns null when Git can update the folder by itself.
 */
async function planLanding(
  folder: string,
  target: string,
  parent: string,
  head: string,
): Promise<LandingPlan | null> {
  const tree = await git(folder, ["rev-parse", `${head}^{tree}`]);
  const update = ["read-tree", "--dry-run", "-m", "-u", parent, tree];
  // Files whose times changed but not their contents would otherwise look edited.
  await tryGit(folder, ["update-index", "-q", "--refresh"]);
  const { code, stderr } = await tryGit(folder, update);
  if (code === 0) return null;
  const refused = (reason = stderr) =>
    new Error(`Git can't update ${target} in ${folder}:\n${reason.trim()}`);

  // Each entry is ":<old mode> <new mode> <old id> <new id> <status>", then its path.
  const raw = pathsIn(
    await gitOutput(folder, ["diff-tree", "-r", "--raw", "-z", "--no-renames", parent, tree]),
  );
  const changes = new Map<string, string[]>();
  for (let at = 0; at + 1 < raw.length; at += 2)
    changes.set(raw[at + 1]!, raw[at]!.slice(1).split(" "));
  const changedHere = async (args: string[]) =>
    pathsIn(await gitOutput(folder, [...args, "--name-only", "-z"])).filter((path) =>
      changes.has(path),
    );
  const staged = await changedHere(["diff-index", "--cached", "--no-renames", parent]);
  if (staged.length > 0)
    throw new Error(
      `${staged.join(", ")} in ${folder} has staged changes, and this task changes it too. Commit or unstage them, then merge again.`,
    );
  // Git restores a file that is only missing, so that is never in the way.
  const edited = await changedHere(["diff-files", "--diff-filter=d"]);
  // A new file that the landed changes also add is an edit too. Ignored files stay in the way.
  edited.push(...(await untrackedPaths(folder, [])).filter((path) => changes.has(path)));
  if (edited.length === 0) throw refused();

  const scratch = await mkdtemp(join(tmpdir(), "bottleneck-git-"));
  try {
    const before = [];
    for (const path of edited) {
      const info = await lstat(join(folder, path));
      if (!info.isFile()) throw refused();
      before.push({ content: await readFile(join(folder, path)), mode: info.mode & 0o777 });
    }
    const paths = edited.map((path) => `${path}\0`).join("");
    const index = { GIT_INDEX_FILE: join(scratch, "index") };
    // Edits the task's branch already has are where both sides start from.
    const known = await git(folder, [
      "rev-list",
      "--topo-order",
      "-n",
      "1",
      `--grep=^${editsCommit}$`,
      `${parent}..${head}`,
    ]);
    const parents = [parent, known].filter(Boolean).flatMap((id) => ["-p", id]);
    const commitTree = (id: string) =>
      git(folder, [...internal, "commit-tree", id, ...parents, "-m", editsCommit]);
    await gitOutput(folder, ["read-tree", parent], index);
    await gitOutput(folder, ["update-index", "--add", "-z", "--stdin"], index, paths);
    const ours = await commitTree((await gitOutput(folder, ["write-tree"], index)).trim());
    const result = await tryGit(folder, [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "-z",
      ours,
      await commitTree(tree),
    ]);
    const [merged, ...conflicts] = pathsIn(result.stdout);
    if (result.code === 1 && merged && conflicts.length > 0)
      return {
        folder,
        edits: { files: conflicts, conflict: true },
        commit: ours,
        files: [],
        landed: "",
        original: "",
      };
    // Git before 2.38 can't merge without a worktree.
    if (result.code !== 0 || !merged) throw refused();
    // Git can follow a rename and move the edits to a file that isn't theirs.
    const differs = pathsIn(
      await gitOutput(folder, [
        "diff-tree",
        "-r",
        "--name-only",
        "-z",
        "--no-renames",
        tree,
        merged,
      ]),
    );
    if (differs.some((path) => !edited.includes(path))) throw refused();
    await gitOutput(folder, ["read-tree", merged], index);
    const output = join(scratch, "merged");
    await gitOutput(
      folder,
      ["checkout-index", "-z", "--stdin", `--prefix=${output}/`],
      index,
      paths,
    );

    const entries = (side: 0 | 1) =>
      edited
        .map((path) => {
          const fields = changes.get(path)!;
          return `${fields[side]} ${fields[side + 2]}\t${path}\0`;
        })
        .join("");
    const plan: LandingPlan = {
      folder,
      edits: differs.length > 0 ? { files: differs, conflict: false } : null,
      commit: ours,
      files: [],
      landed: entries(1),
      original: entries(0),
    };
    for (const [at, path] of edited.entries()) {
      const { content, mode } = before[at]!;
      plan.files.push({
        path,
        before: content,
        beforeMode: mode,
        merged: await readFile(join(output, path)),
        mergedMode: (await lstat(join(output, path))).mode & 0o777,
      });
    }

    // With those files out of the way, nothing else may be.
    const next = { GIT_INDEX_FILE: join(scratch, "next") };
    const current = await git(folder, ["rev-parse", "--git-path", "index"]);
    await copyFile(resolve(folder, current), next.GIT_INDEX_FILE);
    await gitOutput(folder, ["update-index", "-z", "--index-info"], next, plan.landed);
    const rest = await tryGit(folder, update, next);
    if (rest.code !== 0) throw refused(rest.stderr);
    return plan;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Puts merged edits in place while `land` moves the branch, leaving them uncommitted. Git keeps
 * a file whose index entry already matches the new commit. Undone unless `land` returns a commit.
 */
async function carryEdits(
  { folder, files, landed, original }: LandingPlan,
  land: () => Promise<string | null>,
): Promise<string | null> {
  const stage = (entries: string) =>
    gitOutput(folder, ["update-index", "-z", "--index-info"], {}, entries);
  const written: typeof files = [];
  let commit: string | null = null;
  try {
    for (const file of files) {
      const path = join(folder, file.path);
      // Someone may still be working here, so never replace an edit the merge didn't include.
      if (!(await readFile(path)).equals(file.before))
        throw new Error(`${file.path} in ${folder} changed during the merge. Merge again.`);
      try {
        await writeFile(path, file.merged);
      } catch (error) {
        await writeFile(path, file.before);
        throw error;
      }
      written.push(file);
      await chmod(path, file.mergedMode);
    }
    await stage(landed);
    commit = await land();
    return commit;
  } finally {
    if (commit === null) {
      for (const file of written) {
        const path = join(folder, file.path);
        const now = await readFile(path).catch(() => null);
        if (!now?.equals(file.merged)) continue;
        await writeFile(path, file.before);
        await chmod(path, file.beforeMode);
      }
      if (written.length === files.length) await stage(original);
    }
  }
}

/** Edits made or changed since the user chose are theirs to look at again. */
export function assertCombinable({ files, conflict }: LocalEdits, combine: readonly string[]) {
  const fresh = conflict ? files : files.filter((file) => !combine.includes(file));
  if (fresh.length > 0)
    throw new Error(
      `${fresh.join(", ")} ${fresh.length === 1 ? "has" : "have"} uncommitted edits in the target's folder, and this task changes ${fresh.length === 1 ? "it" : "them"} too. Merge again to choose what to do.`,
    );
}

/**
 * Finds uncommitted edits the user has to decide about before `landSquashed`, with a commit of
 * them. Rejects if anything else in the target's checkout is in the way. Changes nothing there,
 * so several repositories can be tested before any of them lands.
 */
export async function editsInTheWay(
  worktree: string,
  target: string,
  targetCommit: string,
  head: string,
): Promise<{ edits: LocalEdits; commit: string } | null> {
  const folder = await checkedOutAt(worktree, target);
  const plan = folder && (await planLanding(folder, target, targetCommit, head));
  return plan && plan.edits ? { edits: plan.edits, commit: plan.commit } : null;
}

/** Like `editsInTheWay`, for a task's saved commits before they are merged with the target. */
export async function previewEdits(
  folder: string,
  target: string,
  ours: string,
  theirs: string,
): Promise<LocalEdits | null> {
  try {
    const tree = await git(folder, ["merge-tree", "--write-tree", "--no-messages", ours, theirs]);
    const head = await git(folder, [
      ...internal,
      "commit-tree",
      tree,
      "-p",
      ours,
      "-p",
      theirs,
      "-m",
      "Preview",
    ]);
    return (await editsInTheWay(folder, target, theirs, head))?.edits ?? null;
  } catch {
    // The merge itself explains anything else in the way.
    return null;
  }
}

/**
 * Adds a task's merged result to its target as one commit. Returns null when the target moved
 * past `targetCommit`, so the caller can merge again. With nothing to add, returns the target.
 * Rejects if uncommitted edits are in the way, unless they are all to files in `combine` and
 * can be left uncommitted beside the merged changes.
 */
export function landSquashed(
  worktree: string,
  input: {
    target: string;
    targetCommit: string;
    taskCommit: string;
    message: string;
    combine: readonly string[];
  },
): Promise<string | null> {
  const { target, targetCommit, taskCommit, message, combine } = input;
  return locked(worktree, async () => {
    if ((await branchCommit(worktree, target)) !== targetCommit) return null;
    const tree = await git(worktree, ["rev-parse", `${taskCommit}^{tree}`]);
    if (tree === (await git(worktree, ["rev-parse", `${targetCommit}^{tree}`])))
      return targetCommit;
    const commit = await git(worktree, ["commit-tree", tree, "-p", targetCommit, "-m", message]);
    const folder = await checkedOutAt(worktree, target);
    if (folder) {
      let plan: LandingPlan | null;
      try {
        plan = await planLanding(folder, target, targetCommit, taskCommit);
        if (plan?.edits) assertCombinable(plan.edits, combine);
      } catch (error) {
        if ((await branchCommit(worktree, target)) !== targetCommit) return null;
        throw error;
      }
      // Git updates the files there too, and refuses if that would overwrite local changes.
      const land = async () => {
        const result = await fastForward(folder, target, targetCommit, commit);
        if (!result) return null;
        const now = await branchCommit(worktree, target);
        if (result.code !== 0 && now === targetCommit)
          throw new Error(
            `Git could not update ${target} in ${folder}:\n${result.stderr.trim() || result.stdout.trim()}`,
          );
        return now === commit ? commit : null;
      };
      return plan ? await carryEdits(plan, land) : await land();
    }
    const updated = await tryGit(worktree, [
      ...internal,
      "update-ref",
      "-m",
      "bottleneck: merge task",
      branchRef(target),
      commit,
      targetCommit,
    ]);
    return updated.code === 0 ? commit : null;
  });
}

/** Whether a branch has changes its target does not, ignoring how they were committed. */
export async function hasChanges(folder: string, branch: string, base: string): Promise<boolean> {
  return hasCommitChanges(folder, branchRef(branch), base);
}

export async function hasCommitChanges(
  folder: string,
  tip: string,
  base: string,
): Promise<boolean> {
  return (await tryGit(folder, ["diff", "--quiet", `${base}...${tip}`, "--"])).code !== 0;
}

export interface LineChanges {
  additions: number;
  deletions: number;
}

/** The branch a folder has checked out, or null outside Git or with a detached HEAD. */
export async function checkedOutBranch(folder: string): Promise<string | null> {
  if (!(await isRepository(folder))) return null;
  const { code, stdout } = await tryGit(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return code === 0 ? stdout.trim() : null;
}

/** The top folder of a folder's checkout, or null outside Git. */
export const checkoutTop = async (folder: string) =>
  (await isRepository(folder)) ? git(folder, ["rev-parse", "--show-toplevel"]) : null;

/** The Git data all of a repository's worktrees share, which tells two repositories apart. */
export const sharedGitDir = (folder: string) =>
  git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);

/** Local branches, newest commit first. */
export async function localBranches(folder: string): Promise<string[]> {
  if (!(await isRepository(folder))) return [];
  return lines(
    await git(folder, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname:lstrip=2)",
      "refs/heads/",
    ]),
  );
}

/** Local and remote-tracking branches, newest commit first. Skips aliases such as origin/HEAD. */
export async function comparableBranches(folder: string): Promise<string[]> {
  const names = lines(
    await git(folder, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(if)%(symref)%(then)%(else)%(refname:lstrip=2)%(end)",
      "refs/heads/",
      "refs/remotes/",
    ]),
  );
  return [...new Set(names)];
}

/** The commit of a name from `comparableBranches`. A local branch wins over a remote one. */
export const comparableCommit = async (folder: string, name: string) =>
  (await branchCommit(folder, name)) ?? (await commitOf(folder, `refs/remotes/${name}`));

/** A branch's commit in this repository, or on its remote when there is no local copy. */
export const namedBranchCommit = async (folder: string, name: string) =>
  (await comparableCommit(folder, name)) ?? (await commitOf(folder, `refs/remotes/origin/${name}`));

/**
 * The local branch for a name `namedBranchCommit` accepts, created from the remote's copy when
 * there is none. `origin/main` means the local `main`. Null when the repository has no such branch.
 */
export async function ensureLocalBranch(folder: string, name: string): Promise<string | null> {
  if (await branchCommit(folder, name)) return name;
  const commit = await namedBranchCommit(folder, name);
  if (!commit) return null;
  const local = (await commitOf(folder, `refs/remotes/${name}`))
    ? name.slice(name.indexOf("/") + 1)
    : name;
  await ensureBranch(folder, local, commit);
  return local;
}

/**
 * A repository's default branch, whatever is checked out: the one its remote names, or else `main`
 * or `master`. Null when it has none of them.
 */
export async function repositoryDefault(
  folder: string,
): Promise<{ name: string; commit: string } | null> {
  const prefix = "refs/remotes/origin/";
  const { code, stdout } = await tryGit(folder, ["symbolic-ref", "--quiet", `${prefix}HEAD`]);
  const remote = code === 0 && stdout.startsWith(prefix) ? stdout.trim().slice(prefix.length) : "";
  for (const name of [remote, "main", "master"]) {
    const commit = name && (await namedBranchCommit(folder, name));
    if (commit) return { name, commit };
  }
  return null;
}

/** Whether a full commit ID is still in the repository, even if no branch has it. */
export const hasCommit = async (folder: string, commit: string) =>
  (await commitOf(folder, commit)) === commit;

/** Where two commits' histories split, or null when they share none. */
export async function mergeBase(folder: string, a: string, b: string): Promise<string | null> {
  const { code, stdout } = await tryGit(folder, ["merge-base", a, b]);
  return code === 0 ? stdout.trim() : null;
}

export const isAncestor = async (folder: string, commit: string, tip: string) =>
  (await tryGit(folder, ["merge-base", "--is-ancestor", commit, tip])).code === 0;

/** A full commit ID visible in the project's local history, including detached HEAD. */
export async function historyContainsCommit(folder: string, commit: string): Promise<boolean> {
  if ((await commitOf(folder, commit)) !== commit) return false;
  if (await isAncestor(folder, commit, "HEAD")) return true;
  const { code, stdout } = await tryGit(folder, [
    "for-each-ref",
    "--count=1",
    `--contains=${commit}`,
    "--format=%(refname)",
  ]);
  if (code === 0 && stdout.length > 0) return true;
  // git log --all includes detached HEADs in linked worktrees as well.
  for (const { branch, head } of await registeredWorktrees(folder)) {
    if (!branch && head && (await isAncestor(folder, commit, head))) return true;
  }
  return false;
}

/** Whether every commit is in the history of `tips`, or of any ref or HEAD without them. */
export async function historyContainsAll(
  folder: string,
  commits: readonly string[],
  tips: readonly string[] = ["--all"],
): Promise<boolean> {
  const { code, stdout } = await tryGit(folder, [
    "rev-list",
    "--max-count=1",
    ...commits,
    "--not",
    ...tips,
    "--",
  ]);
  return code === 0 && !stdout.trim();
}

/** The newest commits on `tip`, without those on `base` or brought in by merging it. */
export async function recentCommits(folder: string, tip: string, base: string | null) {
  if (!(await commitOf(folder, tip))) return [];
  const output = await gitOutput(folder, [
    "log",
    "-z",
    "--first-parent",
    "--no-show-signature",
    "--max-count=100",
    "--format=%H %ct %s",
    base ? `${base}..${tip}` : tip,
    "--",
  ]);
  return pathsIn(output).map((entry) => {
    const [commit = "", seconds = "", ...message] = entry.trimEnd().split(" ");
    return { commit, message: message.join(" "), committedAt: Number(seconds) * 1000 };
  });
}

/** The newest merge after `from` on the way to `to`, or `from` when there is none. */
export async function afterMerges(folder: string, from: string, to: string): Promise<string> {
  const range = `${from}..${to}`;
  const { stdout } = await tryGit(folder, ["rev-list", "--first-parent", "--merges", "-1", range]);
  return stdout.trim() || from;
}

/** Switches a folder's branch. Git refuses when that would overwrite local or ignored files. */
export function switchBranch(folder: string, branch: string): Promise<void> {
  return locked(folder, async () => {
    await git(folder, [
      ...internal,
      "switch",
      "--quiet",
      "--no-guess",
      "--no-overwrite-ignore",
      branch,
    ]);
  });
}

/** Creates a branch at a commit. Call it while holding the repository's lock. */
async function addBranch(folder: string, branch: string, commit: string): Promise<void> {
  await assertBranchName(folder, branch);
  await git(folder, [...internal, "branch", "--no-track", "--", branch, commit]);
}

async function assertBranchName(folder: string, branch: string): Promise<void> {
  // Check the literal ref so branch-name shortcuts such as @{-1} can't select another name.
  const { code } = await tryGit(folder, ["check-ref-format", branchRef(branch)]);
  if (code !== 0) throw new Error(`“${branch}” is not a valid Git branch name.`);
}

/** Deletes a branch Bottleneck just created, only while it is still unused. */
async function dropBranch(folder: string, branch: string, commit: string): Promise<void> {
  if (!(await checkedOutAt(folder, branch)))
    await git(folder, [...internal, "update-ref", "--no-deref", "-d", branchRef(branch), commit]);
}

/** Creates a local branch unless there is one. Returns how to undo that, or null if there was. */
export function ensureBranch(
  folder: string,
  branch: string,
  commit: string,
): Promise<(() => Promise<void>) | null> {
  return locked(folder, async () => {
    if (await branchCommit(folder, branch)) return null;
    await addBranch(folder, branch, commit);
    return () => locked(folder, () => dropBranch(folder, branch, commit));
  });
}

/** Renames a local branch, including in any folder that has it checked out. */
export function renameBranch(folder: string, from: string, to: string): Promise<void> {
  return locked(folder, async () => {
    await assertBranchName(folder, to);
    await git(folder, [...internal, "branch", "-m", "--", from, to]);
  });
}

/** Creates a local branch and saves its association with a task before releasing the repo lock. */
export function createTargetBranch(
  folder: string,
  branch: string,
  from: string,
  commit: string,
  saveTarget: () => void,
): Promise<void> {
  return locked(folder, async () => {
    if ((await branchCommit(folder, from)) !== commit)
      throw new Error(`The target branch ${from} changed. Try again.`);
    await addBranch(folder, branch, commit);
    try {
      saveTarget();
    } catch (error) {
      await dropBranch(folder, branch, commit);
      throw error;
    }
  });
}

export const shareHistory = async (folder: string, a: string, b: string) =>
  (await tryGit(folder, ["merge-base", branchRef(a), branchRef(b)])).code === 0;

async function diffLines(folder: string, range: string): Promise<LineChanges> {
  const { code, stdout, stderr } = await tryGit(
    folder,
    ["diff", "--shortstat", "--no-relative", "--no-ext-diff", "--no-textconv", range, "--"],
    // Refreshing the index here could block a commit made at the same time.
    { GIT_OPTIONAL_LOCKS: "0" },
  );
  if (code !== 0) throw new Error(stderr.trim() || `Git failed (${code}).`);
  return {
    additions: Number(/(\d+) insertion/.exec(stdout)?.[1] ?? 0),
    deletions: Number(/(\d+) deletion/.exec(stdout)?.[1] ?? 0),
  };
}

/** Larger untracked files are unlikely to be source, and are not worth reading repeatedly. */
const maxCountedBytes = 5 * 1024 * 1024;

/** Lines `git diff` would report if an untracked file were added. */
async function newFileLines(path: string): Promise<number> {
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size === 0 || stats.size > maxCountedBytes) return 0;
    const content = await readFile(path);
    // Git's own test for a binary file.
    if (content.subarray(0, 8_000).includes(0)) return 0;
    let count = content.at(-1) === 10 ? 0 : 1;
    for (let at = content.indexOf(10); at !== -1; at = content.indexOf(10, at + 1)) count++;
    return count;
  } catch {
    // It was removed since Git listed it, or can't be read.
    return 0;
  }
}

async function workingTreeLines(
  folder: string,
  base: string,
  ignoredPaths: readonly string[] = [],
): Promise<LineChanges> {
  const top = await git(folder, ["rev-parse", "--show-toplevel"]);
  const { additions, deletions } = await diffLines(top, base);
  const untracked = await untrackedPaths(top, ignoredPaths);
  let added = additions;
  for (const path of untracked) added += await newFileLines(join(top, path));
  return { additions: added, deletions };
}

async function untrackedPaths(top: string, ignoredPaths: readonly string[], only?: string) {
  const output = await gitOutput(top, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
    "--",
    only === undefined ? "." : literalPath(only),
    ...ignoredPaths.map((path) => `:(top,literal,exclude)${path}`),
  ]);
  return pathsIn(output);
}

const emptyTree = async (folder: string) =>
  (await tryGit(folder, ["hash-object", "-t", "tree", "--stdin"], {}, "")).stdout.trim();

/** Before the first commit, everything is new compared with an empty tree. */
export const uncommittedBase = async (folder: string) =>
  (await commitOf(folder, "HEAD")) ?? (await emptyTree(folder));

export async function worktreeBase(worktree: string, target: string) {
  // While a merge of the target is being resolved, its own changes are not the task's.
  return (
    (await commitOf(worktree, "MERGE_HEAD")) ??
    (await git(worktree, ["merge-base", target, "HEAD"]))
  );
}

/** Whether a folder's repository has uncommitted changes, or null when Git can't tell. */
export async function hasUncommitted(
  folder: string,
  copiedPaths: readonly string[] = [],
): Promise<boolean | null> {
  if (!(await isRepository(folder))) return null;
  return (
    (await git(folder, [
      "status",
      "--porcelain",
      "--untracked-files=normal",
      "--ignore-submodules=none",
      "--",
      ...copiedPaths.map((path) => `:(top,literal,exclude)${path}`),
    ])) !== ""
  );
}

/** Every uncommitted change in a folder's repository, including untracked files. */
export async function uncommittedLines(folder: string): Promise<LineChanges> {
  return workingTreeLines(folder, await uncommittedBase(folder));
}

/** What a worktree would add to `target`, including work that is not committed yet. */
export async function worktreeLines(
  worktree: string,
  target: string,
  ignoredPaths: readonly string[],
): Promise<LineChanges> {
  return workingTreeLines(worktree, await worktreeBase(worktree, target), ignoredPaths);
}

/** What a branch has committed that `target` does not. */
export const branchLines = (folder: string, branch: string, target: string) =>
  diffLines(folder, `${target}...${branchRef(branch)}`);

interface PatchFile {
  path: string;
  previousPath: string | null;
  patch: string | null;
}

const maxPatchBytes = 2 * 1024 * 1024;
const maxPatchFiles = 500;
const maxPatchLines = 20_000;
// Git's raw records and patch headers also count toward the subprocess output limit.
const maxPatchOutput = 2 * maxPatchBytes;
const diffOptions = ["--no-ext-diff", "--no-textconv", "--no-relative", "--ignore-submodules=none"];
const patchOptions = [
  "--patch",
  "--no-color",
  ...diffOptions,
  "--output-indicator-new=+",
  "--output-indicator-old=-",
  "--output-indicator-context= ",
  "--submodule=short",
];

function patchBody(patch: string) {
  const hunk = patch.indexOf("\n@@ ");
  if (hunk >= 0) return patch.slice(hunk + 1);
  if (/^Binary files /m.test(patch)) return "Binary file changed.";
  return patch.split("\n").slice(1).join("\n").trimEnd();
}

/** Lists paths and rename/copy pairs without generating any patch output. */
async function trackedFiles(top: string, range: readonly string[]): Promise<PatchFile[]> {
  const { code, stdout, stderr } = await tryGit(
    top,
    ["diff", "--name-status", "-z", ...diffOptions, ...range, "--"],
    { GIT_OPTIONAL_LOCKS: "0" },
  );
  if (code !== 0) throw new Error(stderr.trim() || `Git failed (${code}).`);
  const fields = pathsIn(stdout);
  const files: PatchFile[] = [];
  for (let index = 0; index < fields.length;) {
    const status = fields[index++]!;
    const first = fields[index++]!;
    const moved = /^[RC]/.test(status);
    files.push({
      path: moved ? fields[index++]! : first,
      previousPath: moved ? first : null,
      patch: null,
    });
  }
  return files;
}

/** Git emits NUL-delimited paths before the patch, so filenames need no unquoting. */
async function trackedPatches(
  top: string,
  range: readonly string[],
  context: number,
  only: readonly string[],
): Promise<Map<string, string | null> | null> {
  const result = await tryGit(
    top,
    [
      "-c",
      "diff.suppressBlankEmpty=false",
      "diff",
      "--raw",
      "-z",
      `--unified=${context}`,
      ...patchOptions,
      ...range,
      "--",
      ...only.map(literalPath),
    ],
    { GIT_OPTIONAL_LOCKS: "0" },
    undefined,
    undefined,
    maxPatchOutput,
  ).catch((error: unknown) => {
    if (error instanceof GitOutputLimitError) return null;
    throw error;
  });
  if (!result) return null;
  const { code, stdout, stderr } = result;
  if (code !== 0) throw new Error(stderr.trim() || `Git failed (${code}).`);
  const files = new Map<string, string | null>();
  if (!stdout) return files;
  const separator = stdout.indexOf("\0\0");
  if (separator === -1) throw new Error("Git did not return a patch.");
  const fields = stdout.slice(0, separator).split("\0");
  const patches = stdout.slice(separator + 2).split(/(?<=\n)(?=diff --git )/);
  let patchIndex = 0;
  for (let index = 0; index < fields.length;) {
    const info = fields[index++]!;
    const firstPath = fields[index++]!;
    const hasPrevious = / [RC]\d+$/.test(info);
    const path = hasPrevious ? fields[index++]! : firstPath;
    const patch = patches[patchIndex++];
    let body = patch ? patchBody(patch) : null;
    // A file type change can be emitted as a deletion followed by a creation.
    const next = patches[patchIndex];
    if (
      info.endsWith(" T") &&
      patch &&
      next &&
      next.split("\n", 1)[0] === patch.split("\n", 1)[0]
    ) {
      patchIndex++;
      body = [body, patchBody(next)].filter(Boolean).join(body?.endsWith("\n") ? "" : "\n");
    }
    files.set(path, body);
  }
  return files;
}

async function untrackedPatch(top: string, path: string): Promise<string | null> {
  const file = join(top, path);
  try {
    const stats = await lstat(file);
    if ((!stats.isFile() && !stats.isSymbolicLink()) || stats.size > maxCountedBytes) return null;
    // Git lists symlinks as entries. Refuse to traverse a parent directory replaced by one.
    if (!inside(await realpath(dirname(file)), await realpath(top))) return null;
  } catch {
    return null;
  }
  const { code, stdout, stderr } = await tryGit(top, [
    "diff",
    "--no-index",
    ...patchOptions,
    "--",
    process.platform === "win32" ? "NUL" : "/dev/null",
    `./${path}`,
  ]);
  // `diff --no-index` exits 1 when it finds changes.
  if (code > 1) throw new Error(stderr.trim() || `Git failed (${code}).`);
  return patchBody(stdout);
}

/** The staged files, as the newer state in a `DiffView`. Never a commit ID. */
export const staged = "staged";

/** Two states of a repository to compare. */
export interface DiffView {
  folder: string;
  /** A commit, an empty tree, or null for the staged files. */
  from: string | null;
  /** A commit, `staged`, or null for the files on disk, including untracked ones. */
  to: string | null;
  /** Untracked paths to leave out. */
  ignored: readonly string[];
  /** Introduces this view's part of a file's patch when several views change the file. */
  label?: string;
}

/** Git's default, set so a user's own configuration can't change what mods receive. */
const contextLines = 3;
/** More lines than a patch within the size limit can have. */
const everyLine = 10_000_000;

/**
 * What `git diff` compares. While a merge is being resolved, a conflicted file has nothing staged,
 * so the files on disk are compared with this side's version of it. Git's records for conflicts
 * have no patch, so they are left out.
 */
function diffRange({ from, to }: DiffView): string[] {
  if (from === null) return ["--ours", "--diff-filter=u"];
  if (to === staged) return ["--cached", "--diff-filter=u", from];
  return [to === null ? from : `${from}..${to}`];
}

/** Conflicted files on disk that this side of the merge does not have, so all of each is new. */
async function newInConflict(top: string): Promise<string[]> {
  const ours = new Map<string, boolean>();
  for (const entry of pathsIn(await gitOutput(top, ["ls-files", "--unmerged", "-z"]))) {
    const tab = entry.indexOf("\t");
    const path = entry.slice(tab + 1);
    ours.set(path, ours.get(path) || entry.slice(0, tab).endsWith(" 2"));
  }
  const found: string[] = [];
  for (const [path, has] of ours) {
    if (has) continue;
    const exists = await lstat(join(top, path)).then(
      () => true,
      () => false,
    );
    if (exists) found.push(path);
  }
  return found;
}

/** The checkout a view reads. Commit-to-commit diffs can also be read in a bare repository. */
async function diffFolder({ folder, to }: DiffView): Promise<string> {
  const root = await tryGit(folder, ["rev-parse", "--show-toplevel"]);
  if (root.code === 0) return root.stdout.trim();
  if (to !== null && (await git(folder, ["rev-parse", "--is-bare-repository"])) === "true")
    return folder;
  throw new Error(root.stderr.trim() || "This project has no Git checkout.");
}

/** The paths a view's changes touch, without reading any patch. */
export async function changedPaths(view: DiffView): Promise<string[]> {
  const top = await diffFolder(view);
  const paths = (await trackedFiles(top, diffRange(view))).map(({ path }) => path);
  if (view.to === null) paths.push(...(await untrackedPaths(top, view.ignored)));
  return [...new Set(paths)];
}

/** Every changed file, or `only` one of them with all of its unchanged lines as context. */
async function readPatches(
  view: DiffView,
  only?: string,
): Promise<{ files: PatchFile[]; truncated: boolean }> {
  const { from, to, ignored } = view;
  const top = await diffFolder(view);
  const range = diffRange(view);
  const tracked = (await trackedFiles(top, range)).filter(
    ({ path }) => only === undefined || path === only,
  );
  // Read ordinary previews in one subprocess. If the batch overflows, retry each
  // listed file independently so a large patch doesn't hide smaller ones.
  const batch =
    only === undefined && tracked.length > 0
      ? await trackedPatches(top, range, contextLines, [])
      : null;
  const files = new Map<string, PatchFile>();
  let remaining = maxPatchBytes;
  let truncated = tracked.length > maxPatchFiles;
  function add({ path, previousPath, patch }: PatchFile) {
    const previous = files.get(path);
    if (!previous && files.size >= maxPatchFiles) {
      truncated = true;
      return;
    }
    const bytes = Buffer.byteLength(patch ?? "");
    if (
      bytes > remaining ||
      (only === undefined && patch && patch.split("\n", maxPatchLines + 1).length > maxPatchLines)
    ) {
      patch = null;
      truncated = true;
    } else {
      remaining -= bytes;
    }
    if (previous?.patch && patch) {
      patch = `${previous.patch}${previous.patch.endsWith("\n") ? "" : "\n"}${patch}`;
    }
    files.set(path, { path, previousPath: previous?.previousPath ?? previousPath, patch });
  }
  for (const file of tracked.slice(0, maxPatchFiles)) {
    let patches = batch;
    if (!patches && remaining) {
      // Git only recognizes a rename when it can see both paths.
      const paths = file.previousPath === null ? [file.path] : [file.previousPath, file.path];
      patches = await trackedPatches(
        top,
        range,
        only === undefined ? contextLines : everyLine,
        paths,
      );
    }
    if (!patches) truncated = true;
    add({ ...file, patch: patches?.get(file.path) ?? null });
  }
  if (to === null) {
    const conflicts = from === null ? await newInConflict(top) : [];
    for (const path of [
      ...conflicts.filter((path) => only === undefined || path === only),
      ...(await untrackedPaths(top, ignored, only)),
    ]) {
      if (files.size >= maxPatchFiles) {
        truncated = true;
        break;
      }
      if (!remaining) truncated = true;
      add({ path, previousPath: null, patch: remaining ? await untrackedPatch(top, path) : null });
    }
  }
  return { files: [...files.values()], truncated };
}

/** Several views as one list of files, reading `only` one file when given. */
async function combinePatches(views: readonly DiffView[], only?: string) {
  if (views.length === 1) return readPatches(views[0]!, only);
  const files = new Map<string, PatchFile & { label: string }>();
  let remaining = maxPatchBytes;
  let truncated = false;
  for (const view of views) {
    const read = await readPatches(view, only);
    truncated ||= read.truncated;
    const label = view.label ?? "";
    for (const { path, previousPath, patch } of read.files) {
      const previous = files.get(path);
      if (!previous) {
        if (files.size >= maxPatchFiles) {
          truncated = true;
          continue;
        }
        const bytes = Buffer.byteLength(patch ?? "");
        const fits = bytes <= remaining;
        if (fits) remaining -= bytes;
        else truncated = true;
        files.set(path, { path, previousPath, patch: fits ? patch : null, label });
        continue;
      }
      previous.previousPath ??= previousPath;
      // Part of a file's changes would look like all of them.
      if (previous.patch === null) continue;
      const start = previous.label ? `${previous.label}\n${previous.patch}` : previous.patch;
      const combined = `${start}${start.endsWith("\n") ? "" : "\n"}${label}\n${patch ?? ""}`;
      const bytes = Buffer.byteLength(combined) - Buffer.byteLength(previous.patch);
      if (
        patch === null ||
        bytes > remaining ||
        (only === undefined && combined.split("\n", maxPatchLines + 1).length > maxPatchLines)
      ) {
        remaining += Buffer.byteLength(previous.patch);
        previous.patch = null;
        truncated = true;
        continue;
      }
      remaining -= bytes;
      previous.patch = combined;
      previous.label = "";
    }
  }
  return {
    files: Array.from(files.values(), ({ path, previousPath, patch }) => ({
      path,
      previousPath,
      patch,
    })),
    truncated,
  };
}

export const diffPatches = (views: readonly DiffView[]) => combinePatches(views);

/**
 * One changed file with every unchanged line, or null when the file did not change. Reading it as
 * a diff means unchanged and ignored files can never be read this way.
 */
export async function diffFile(
  views: readonly DiffView[],
  path: string,
): Promise<PatchFile | null> {
  // Git's own error for these includes the repository's location.
  if (isAbsolute(path) || path.split("/").includes("..")) return null;
  return (await combinePatches(views, path)).files.find((file) => file.path === path) ?? null;
}

/** What a commit is compared with: its first parent, or nothing for the first commit. */
export const commitBase = async (folder: string, commit: string) =>
  (await commitOf(folder, `${commit}^`)) ?? (await emptyTree(folder));

/**
 * What only these commits changed, oldest first. Each run of commits joined by first parents is
 * one view, so a line changed twice in a run shows once. Null when one of them is not a commit.
 */
export async function commitViews(
  folder: string,
  commits: readonly string[],
): Promise<DiffView[] | null> {
  const output = await gitOutput(folder, [
    "rev-list",
    "--no-walk=sorted",
    "--parents",
    ...commits,
    "--",
  ]);
  const parents = new Map(
    lines(output).map((line) => {
      const [id = "", ...ids] = line.split(" ");
      return [id, ids] as const;
    }),
  );
  if (!commits.every((commit) => parents.has(commit))) return null;
  const views: DiffView[] = [];
  const remaining = new Map(parents);
  while (remaining.size) {
    const inner = new Set([...remaining.values()].flat());
    const tip = [...remaining.keys()].find((id) => !inner.has(id))!;
    let oldest = tip;
    let base: string | undefined = tip;
    let merged = false;
    while (base !== undefined && remaining.has(base)) {
      const ids: string[] = remaining.get(base)!;
      remaining.delete(base);
      oldest = base;
      merged ||= ids.length > 1;
      base = ids[0];
    }
    // A merge's diff already has the commits it brought in.
    if (merged) {
      const range = base === undefined ? [tip] : [tip, `^${base}`];
      for (const id of lines(await gitOutput(folder, ["rev-list", ...range, "--"])))
        remaining.delete(id);
    }
    const short = (id: string) => id.slice(0, 8);
    views.push({
      folder,
      from: base ?? (await emptyTree(folder)),
      to: tip,
      ignored: [],
      label: oldest === tip ? `Commit ${short(tip)}` : `Commits ${short(oldest)} to ${short(tip)}`,
    });
  }
  return views.reverse();
}

const outputLimit = 12_000;

/**
 * Runs a project's setup or check command in the user's shell, outside any agent sandbox.
 * Aborting stops the whole process group. Output is limited to its end.
 */
export function runCommand(
  command: string,
  input: { cwd: string; env: Record<string, string>; signal: AbortSignal; timeout?: number },
): Promise<{ ok: boolean; output: string }> {
  return new Promise((done) => {
    const env = {
      ...process.env,
      // Apps opened from Finder start with a short PATH; a login shell restores most of it.
      PATH: [
        process.env["PATH"],
        join(homedir(), ".local/bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
      ]
        .filter(Boolean)
        .join(delimiter),
      ...input.env,
    };
    const windows = process.platform === "win32";
    const child = windows
      ? spawn(command, {
          cwd: input.cwd,
          env,
          stdio: ["ignore", "pipe", "pipe"],
          shell: true,
        })
      : spawn(process.env["SHELL"] || "/bin/sh", ["-l", "-c", command], {
          cwd: input.cwd,
          env,
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });
    let output = "";
    let stopped = "";
    const collect = (data: Buffer) => {
      output = (output + data.toString("utf8")).slice(-outputLimit);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (windows || child.pid === undefined) child.kill(signal);
        else process.kill(-child.pid, signal);
      } catch {
        /* It already exited. */
      }
    };
    let force: ReturnType<typeof setTimeout> | undefined;
    const stop = (reason: string) => {
      if (stopped) return;
      stopped = reason;
      kill("SIGTERM");
      force = setTimeout(() => kill("SIGKILL"), 3_000);
    };
    const abort = () => stop("Stopped.");
    const timer = setTimeout(
      () => stop("The command took longer than 30 minutes and was stopped."),
      input.timeout ?? 30 * 60_000,
    );
    if (input.signal.aborted) abort();
    else input.signal.addEventListener("abort", abort, { once: true });
    let finished = false;
    const finish = (ok: boolean, extra = "") => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(force);
      input.signal.removeEventListener("abort", abort);
      done({
        ok: ok && !stopped,
        output: [cleanOutput(output), extra, stopped].filter(Boolean).join("\n"),
      });
    };
    child.on("error", (error) => finish(false, error.message));
    child.on("close", (code) => finish(code === 0));
    // A background process the command left running can hold its output open.
    child.on("exit", (code) => setTimeout(() => finish(code === 0), 1_000).unref());
  });
}

/** Drops terminal colors and progress-line rewrites, which are noise in activity. */
function cleanOutput(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
      .replace(/\r\n/g, "\n")
      .replace(/[^\n]*\r/g, "")
      .trim()
  );
}
