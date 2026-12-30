import { existsSync } from "node:fs";
import { rmdir } from "node:fs/promises";
import { basename, dirname, join, normalize, relative, resolve, sep } from "node:path";

import type { TaskBranchConflicts, TaskBranches, TaskChanges, WorkspaceState } from "#api";
import {
  artifactSchema,
  GENERAL_PROJECT_ID,
  uuidv7,
  type Artifact,
  type Epic,
  type Task,
} from "#schema";

import type { TurnOutcome } from "../../shared/board-layout.js";
import {
  canMergeWorktree,
  directoryBranch,
  readWorktreeConfig,
  slug,
  taskBranchPrefix,
  taskWorktreeKey,
  worktreeConfigKey,
  worktreeSetup,
  type WorktreeConfig,
} from "../../shared/worktrees.js";
import type {
  DirectoryDefaultBranch,
  LocalEdits,
  MergeAnswer,
  ResolveTurn,
  MergeDirectory,
} from "../../shared/ipc.js";
import { inside } from "../agents/boundary.js";
import { transaction, type Database } from "../db/connection.js";
import type { MovedFolder } from "../file-links.js";
import { ApiError } from "../ipc/router.js";
import { projectDirectories, projectDirectoryPath } from "../project-directories.js";
import { createEpicsRepository } from "../repositories/epics.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { taskArchived } from "../repositories/task-archive.js";
import type { SettingsService } from "../services/settings.js";
import type { TaskRepliesService } from "../services/task-replies.js";
import type { TasksService } from "../services/tasks.js";
import {
  abortMerge,
  addWorktree,
  assertCombinable,
  assertWorktreeOwner,
  branchCommit,
  branchLines,
  branchRef,
  checkedOutBranch,
  checkoutTop,
  commitAll,
  copyIgnored,
  createTargetBranch,
  editsInTheWay,
  ensureBranch,
  ensureLocalBranch,
  hasChanges,
  hasCommitChanges,
  hasCommit,
  hasRepository,
  hasUncommitted,
  isAncestor,
  landSquashed,
  localBranches,
  mergeBase,
  mergeInto,
  mergeOpen,
  mergeTarget,
  mergeTips,
  moveChanges,
  namedBranchCommit,
  repositoryDefault,
  openConflicts,
  previewConflicts,
  previewEdits,
  previewMove,
  readCheckout,
  removeWorktree,
  renameBranch,
  runCommand,
  shareHistory,
  sharedGitDir,
  switchBranch,
  uncommittedLines,
  worktreeLines,
  type Move,
} from "./git.js";
import { cleanCommitMessage, fallbackCommitMessage, type FolderCopy } from "./commit-message.js";
import { conventionalBranch } from "./task-branch.js";
import { replyCitations, replyComments } from "./reply-prompt.js";
import { pendingReplies } from "./task-turn.js";

type WorktreeArtifact = Extract<Artifact, { kind: "worktree" }>;

interface Workspace {
  artifact: WorktreeArtifact;
  /** The worktree's top folder on this device. */
  path: string;
  /** The extra directory it was made from; null for the project folder. */
  source: string | null;
  /** The original folder's path inside its repository; the project's agent starts there. */
  prefix: string;
  projectId: string;
  baseCommit: string;
  gitDir?: string;
  copied: string[];
  ready: boolean;
  cleaned: boolean;
}

/** Where a task's or project folder's changes can be read. Paths stay in main; mods only see diffs. */
export interface ChangeSource {
  /** A folder in the repository; with `checkedOut`, the one holding the task's files. */
  folder: string;
  /** The files are on disk, so they can have uncommitted changes. */
  checkedOut: boolean;
  /** The newest commit of the task's branch, or of the project folder. */
  tip: string;
  branch: string;
  /** The commit a worktree's changes are compared with; null in the project folder. */
  target: string | null;
  /** Copied files, which are never part of the task's changes. */
  ignored: string[];
  /**
   * The commit a worktree started from, those saved after its last two turns that changed files,
   * newest first, and whether a turn is running. Null in the project folder.
   */
  turns: { start: string; saved: string[]; active: boolean } | null;
}

/** The branch changes go to or are on, and where to read them unless there is nowhere yet. */
export interface FoundChanges {
  branch: string | null;
  source?: ChangeSource;
  preview?: { id: string; ours: string; theirs: string };
}

/** One directory's part of a merge, as it was when the user approved it. */
interface MergePart extends Omit<MergeDirectory, "conflicts" | "localEdits"> {
  artifactId: string;
}

interface MergeOptions {
  /** Each worktree's commit, by artifact, when every target has it, so nothing needs merging. */
  emptyTips?: ReadonlyMap<string, string>;
  /**
   * What the user chose for uncommitted edits in the way: the files to combine, by artifact, or
   * to have the agent reconcile them. Any others stop the merge.
   */
  edits?: ReadonlyMap<string, readonly string[]> | "agent";
  /** How the turn that resolves conflicts or edits runs, when not as usual. */
  resolve?: ResolveTurn;
  /**
   * Settles the task once its changes are on their targets, instead of leaving it in review. Runs
   * in the transaction that records the merge.
   */
  onLanded?: (() => void) | undefined;
  /** Called once the task is finished, before its worktree is removed, or when merging stops. */
  onSettled?: () => void;
}

interface Operation {
  kind: "preparing" | "saving" | "moving" | "merging" | "checking" | "cleaning";
  controller: AbortController;
  done: Promise<unknown>;
}

export interface MergeApproval {
  taskId: string;
  title: string;
  target: string;
  projectPath: string;
  checkCommand: string;
  /** The commit message: suggested when asking, approved when merging. */
  message: string;
  /**
   * Files a test merge says will conflict, or null when Git can't test one. Approving a merge
   * with any, or untested, lets the agent spend a turn resolving conflicts; otherwise conflicts
   * stop the merge instead.
   */
  conflicts: string[] | null;
  /** Every directory that would change, with the project folder first. The fields above are the first one's. */
  directories: MergeDirectory[];
}

/** Files in one of the task's worktrees. */
interface WorkspaceFiles {
  workspace: Workspace;
  files: string[];
}

/** What a turn's agent gets besides the project folder's worktree. */
interface ExtraFolders {
  /** The project's extra directories when this was worked out; a change to them redoes it. */
  key: string;
  directories: string[];
  copies: FolderCopy[];
}

/** A merge that stopped after some directories landed. Its message already says which. */
class PartialMergeError extends Error {}

const maxMergeAttempts = 5;
const firstLine = (text: string) => text.split("\n").find((line) => line.trim()) ?? "";
const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const filesText = (count: number) => `${count} ${count === 1 ? "file" : "files"}`;
/** Where work in a worktree happens: the original folder's place in it. */
const folderIn = ({ path, prefix }: Pick<Workspace, "path" | "prefix">) => join(path, prefix);
/** How messages name a worktree's directory. */
const nameOf = ({ artifact }: Workspace) => artifact.directory ?? "the project folder";
/** Adds an extra directory's name to a message; the project folder's need none. */
const inDirectory = ({ artifact }: Workspace) =>
  artifact.directory === undefined ? "" : ` in ${artifact.directory}`;
/** Conflicted files for a message, saying which extra directory they are in. */
const listFiles = (groups: readonly WorkspaceFiles[]) =>
  groups.map(({ workspace, files }) => `${files.join(", ")}${inDirectory(workspace)}`).join("; ");
/** Worktrees made before tasks had their own folder are directly in the project's. */
const inTaskFolder = ({ path, artifact }: Workspace) =>
  basename(dirname(path)).endsWith(`-${artifact.taskId.slice(-8)}`);

interface MadeWorktree {
  workspace: Workspace;
  /** Absent for a restored worktree. */
  uncommitted?: number;
  /** The original task's commit that a fork starts from. */
  forkedCommit?: string;
}

/**
 * Gives a task its own Git worktree, saves each turn as a commit, and merges the result.
 * Bottleneck runs every Git command here; agents only edit files. One operation per task runs
 * at a time, and the dispatcher waits for it.
 */
export function createWorkspaces({
  db,
  deviceId,
  tasks,
  settings,
  replies,
  root,
  onChange = () => {},
  report = console.error,
  now = Date.now,
}: {
  db: Database;
  deviceId: string;
  tasks: TasksService;
  settings: SettingsService;
  replies: TaskRepliesService;
  /** Where worktrees go. Agents load CLAUDE.md from its parent folders, so keep those free of it. */
  root: string;
  /** An operation ended, so queued work may be able to start. */
  onChange?: () => void;
  report?: (error: unknown) => void;
  now?: () => number;
}) {
  const events = createEventsRepository(db);
  const projects = createProjectsRepository(db);
  const epics = createEpicsRepository(db);
  const operations = new Map<string, Operation>();
  const errors = new Map<string, string>();
  /** Checks that failed during a merge, until the user sends them to the agent or dismisses them. */
  const failedChecks = new Map<
    string,
    { command: string; output: string; target: string; directory?: string }
  >();
  /** Tasks whose error says they couldn't move to their epic's branch, until their target changes. */
  const keptTargets = new Set<string>();
  /** Worked out before each turn of a task with extra directories, and kept until it is saved. */
  const extraFolders = new Map<string, ExtraFolders>();
  /** Commit messages the user wrote for merges that have not landed, to suggest again. */
  const editedMessages = new Map<string, string>();
  const directoryKey = (artifactId: string) => `worktree-git-dir:${artifactId}`;
  const readDirectory = db.prepare("SELECT value FROM meta WHERE key = ?");
  const writeDirectory = db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)");
  const removeDirectory = db.prepare("DELETE FROM meta WHERE key = ?");
  let confirmingMerge = false;
  /** The last test merge for each worktree, until its branch or target gets a new commit. */
  const previews = new Map<string, { commits: string; conflicts: string[] | null }>();
  /** A project folder is switching branches, so no agent may start until it ends. */
  let switching: Promise<unknown> | null = null;
  /** An epic's branch is being created or renamed, so no merge or target change may start either. */
  let placingBranch = false;
  /** Tasks being moved to their epic's branch, which can wait for a setup or merge to end. */
  const following = new Set<Promise<unknown>>();
  let stopping = false;

  function log(entity: string, id: string, timestamp: number) {
    db.prepare("INSERT INTO change_log (entity, entity_id, changed_at) VALUES (?, ?, ?)").run(
      entity,
      id,
      timestamp,
    );
  }
  function record(
    taskId: string,
    kind: string,
    message: string,
    data: Record<string, string | boolean | string[]> = {},
  ) {
    const timestamp = now();
    const event = events.insert({
      id: uuidv7(),
      taskId,
      runId: null,
      kind,
      message,
      data,
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
      deviceId,
    });
    log("event", event.id, timestamp);
  }

  function artifactFrom(row: Record<string, unknown>): WorktreeArtifact {
    const artifact = artifactSchema.parse({
      ...(JSON.parse(String(row["extra"])) as object),
      ...(JSON.parse(String(row["data"])) as object),
      id: row["id"],
      taskId: row["task_id"],
      runId: row["run_id"],
      kind: row["kind"],
      createdAt: row["created_at"],
      updatedAt: row["updated_at"],
      deletedAt: row["deleted_at"],
      deviceId: row["device_id"],
    });
    if (artifact.kind !== "worktree") throw new Error("Expected a worktree artifact");
    return artifact;
  }
  function workspaceFrom(row: Record<string, unknown>): Workspace {
    const artifact = artifactFrom(row);
    const { prefix, projectId, baseCommit, copied, preparing } = eventData(
      artifact,
      "workspace.created",
      "workspace.staged",
      "workspace.restored",
    );
    const gitDir = readDirectory.get(directoryKey(artifact.id))?.["value"];
    // Moving the task's changes to another branch gives them a new starting point.
    const moved = eventData(artifact, "workspace.moved")["baseCommit"];
    return {
      artifact,
      path: String(row["worktree_path"]),
      source: row["source_path"] === null ? null : String(row["source_path"]),
      prefix: String(prefix ?? ""),
      projectId: String(projectId ?? ""),
      baseCommit: String(moved ?? baseCommit ?? ""),
      ...(typeof gitDir === "string" && gitDir ? { gitDir } : {}),
      // Older worktrees did not store what was copied. Protect the configured paths.
      copied: Array.isArray(copied)
        ? (copied as string[])
        : worktreeSetup(config(String(projectId ?? "")), artifact.directory).copyFiles,
      ready: preparing !== true,
      cleaned: gitDir === "",
    };
  }
  /** The newest event of a kind about one worktree; each worktree has its own history. */
  function eventData(artifact: WorktreeArtifact, ...kinds: string[]): Record<string, unknown> {
    const row = db
      .prepare(
        `SELECT data FROM events WHERE task_id = ? AND kind IN (${kinds.map(() => "?").join(",")}) AND deleted_at IS NULL
         AND json_extract(data, '$.artifactId') = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(artifact.taskId, ...kinds, artifact.id);
    return row ? (JSON.parse(String(row["data"])) as Record<string, unknown>) : {};
  }
  /** Includes discarded worktrees, whose paths old links still name. */
  const worktreeRecords = `SELECT a.*, l.worktree_path, l.source_path FROM artifacts a
    JOIN artifact_device_local l ON l.artifact_id = a.id AND l.device_id = ?
    WHERE a.kind = 'worktree'`;
  const worktreeRows = `${worktreeRecords} AND a.deleted_at IS NULL`;
  /**
   * The task's newest worktree on this device for one original folder, including one already
   * merged. Leave `source` out for the project folder's, where the agent starts.
   */
  function latest(taskId: string, source: string | null = null): Workspace | null {
    const row = db
      .prepare(
        `${worktreeRows} AND a.task_id = ? AND l.source_path IS ? ORDER BY a.id DESC LIMIT 1`,
      )
      .get(deviceId, taskId, source);
    return row ? workspaceFrom(row) : null;
  }
  /**
   * For a forked task that hasn't started, the original's work in one folder as of the response it
   * was forked from. Null when there was none, or it has since landed on the target.
   */
  async function forkedWork(task: Task, source: string | null, folder: string) {
    if (!task.forkedFrom || hasStarted(task.id)) return null;
    const { taskId, eventId } = task.forkedFrom;
    const row = db
      .prepare(
        `${worktreeRows} AND a.task_id = ? AND l.source_path IS ? AND a.id < ? ORDER BY a.id DESC LIMIT 1`,
      )
      .get(deviceId, taskId, source, eventId);
    const original = row && workspaceFrom(row);
    if (!original || original.artifact.mergedCommit !== null) return null;
    if (original.projectId !== task.projectId) return null;
    const saved = db.prepare(
      `SELECT id, json_extract(data, '$.commit') AS saved FROM events WHERE task_id = ? AND deleted_at IS NULL
       AND kind IN ('workspace.committed', 'workspace.moved') AND id < ?
       AND json_extract(data, '$.artifactId') = ? ORDER BY id DESC LIMIT 1`,
    );
    // Its changes were rebuilt on another branch since, so the earlier commits no longer fit it.
    const moved = db
      .prepare(
        `SELECT 1 FROM events WHERE task_id = ? AND deleted_at IS NULL AND kind = 'workspace.moved'
         AND id > ? AND json_extract(data, '$.artifactId') = ? LIMIT 1`,
      )
      .get(taskId, eventId, original.artifact.id);
    const commit = saved.get(taskId, moved ? "~" : eventId, original.artifact.id)?.["saved"];
    if (typeof commit !== "string" || !(await hasCommit(folder, commit))) return null;
    return { commit, baseBranch: original.artifact.baseBranch, baseCommit: original.baseCommit };
  }
  /** The task's newest worktree for each original folder, the project folder's first. */
  function worktrees(taskId: string): Workspace[] {
    const rows = db
      .prepare(`${worktreeRows} AND a.task_id = ? ORDER BY l.source_path IS NOT NULL, a.id`)
      .all(deviceId, taskId);
    return [...new Map(rows.map((row) => [row["source_path"], row])).values()].map(workspaceFrom);
  }
  /** The worktrees with work that has not landed. */
  const unlanded = (taskId: string) =>
    worktrees(taskId).filter(({ artifact }) => artifact.mergedCommit === null);
  /**
   * Worktrees whose changes landed. After a merge they are removed, unless another directory's
   * changes could not land and still need them.
   */
  const kept = (taskId: string) =>
    worktrees(taskId).filter(({ artifact, cleaned }) => artifact.mergedCommit !== null && !cleaned);
  /** One of a task's worktrees by its extra directory's name, or the project folder's. */
  function find(taskId: string, directory: string | undefined): Workspace | null {
    if (directory === undefined) return latest(taskId);
    return worktrees(taskId).find(({ artifact }) => artifact.directory === directory) ?? null;
  }
  /** The project folder's worktree the task works in now. */
  function current(taskId: string): Workspace | null {
    const workspace = latest(taskId);
    return workspace?.artifact.mergedCommit === null ? workspace : null;
  }
  const artifactData = ({ branchName, baseBranch, mergedCommit, directory }: WorktreeArtifact) =>
    JSON.stringify({ branchName, baseBranch, mergedCommit, directory });
  function saveArtifact(artifact: WorktreeArtifact) {
    const updated = { ...artifact, updatedAt: Math.max(now(), artifact.updatedAt + 1) };
    db.prepare("UPDATE artifacts SET data = ?, updated_at = ?, deleted_at = ? WHERE id = ?").run(
      artifactData(updated),
      updated.updatedAt,
      updated.deletedAt,
      updated.id,
    );
    log("artifact", updated.id, updated.updatedAt);
  }

  const started = db.prepare(
    "SELECT 1 FROM runs WHERE task_id = ? AND started_at IS NOT NULL AND deleted_at IS NULL LIMIT 1",
  );
  const active = db.prepare(
    "SELECT 1 FROM runs WHERE task_id = ? AND status != 'exited' AND deleted_at IS NULL LIMIT 1",
  );
  const hasStarted = (taskId: string) => Boolean(started.get(taskId));
  /** Includes discarded worktrees, so a reply gets a new one instead of the project folder. */
  const everMade = db.prepare(
    `SELECT 1 FROM artifacts a JOIN artifact_device_local l ON l.artifact_id = a.id AND l.device_id = ?
     WHERE a.task_id = ? AND a.kind = 'worktree' AND l.source_path IS NULL LIMIT 1`,
  );
  const hadWorktree = (taskId: string) => Boolean(everMade.get(deviceId, taskId));
  const hasActiveRun = (taskId: string) => Boolean(active.get(taskId));
  function config(projectId: string): WorktreeConfig {
    if (projectId === GENERAL_PROJECT_ID) return readWorktreeConfig(null);
    const identity = { scope: "project" as const, projectId, key: worktreeConfigKey };
    return readWorktreeConfig(settings.get(identity)?.value);
  }
  function requested(task: Task): boolean {
    if (task.projectId === GENERAL_PROJECT_ID) return false;
    const key = taskWorktreeKey(task.id);
    const choice = settings.get({ scope: "project", projectId: task.projectId, key })?.value;
    if (typeof choice === "boolean") return choice;
    return epicBranch(task) !== null || config(task.projectId).enabled;
  }
  const taskBranches = db.prepare(
    `SELECT DISTINCT json_extract(data, '$.branchName') AS name FROM artifacts WHERE kind = 'worktree'`,
  );
  /** The branches a user can pick, leaving out the ones Bottleneck made for tasks. */
  function withoutTaskBranches(names: readonly string[]): string[] {
    // Conventional names don't have the prefix, so the worktrees they were made for identify them.
    const made = new Set(taskBranches.all().map((row) => row["name"]));
    return names.filter((name) => !name.startsWith(taskBranchPrefix) && !made.has(name));
  }
  function refuseTaskBranch(name: string) {
    if (name.startsWith(taskBranchPrefix))
      throw new ApiError(
        "invalid_input",
        `The ${taskBranchPrefix} prefix is reserved for task branches.`,
      );
    if (withoutTaskBranches([name]).length === 0)
      throw new ApiError("invalid_input", `${name} is a task's own branch.`);
  }
  const nextTargetKey = (task: Task, directory?: string) => ({
    scope: "project" as const,
    projectId: task.projectId,
    key: `tasks.${task.id}.worktreeTarget${directory === undefined ? "" : `.${directory}`}`,
  });
  function nextTarget(task: Task, directory?: string): string | null {
    const branch = settings.get(nextTargetKey(task, directory))?.value;
    return typeof branch === "string" && branch ? branch : null;
  }
  /** The branch that all of the task's epic shares, if it has one. */
  function epicBranch(task: Task): string | null {
    return (task.epicId && epics.get(task.epicId)?.branch) || null;
  }
  /** The default branch this project's settings give its folder or an extra directory, if any. */
  const projectDefault = (projectId: string, directory?: string): string | null =>
    directory === undefined
      ? (projects.get(projectId)?.defaultBranch ?? null)
      : directoryBranch(config(projectId), directory);
  /** What the task's next worktree starts from: its own selection, or else its epic's branch. */
  const chosenTarget = (task: Task, directory?: string) =>
    nextTarget(task, directory) ?? epicBranch(task);

  /** Fixed once work starts: tasks that began in the project folder stay there. */
  function usesWorktree(task: Task): boolean {
    return hasStarted(task.id) ? hadWorktree(task.id) : requested(task);
  }
  /** A project's folder, or the extra directory with this name from `projectDirectories`. */
  function localFolder(projectId: string, directory?: string): string | undefined {
    const local = projects.getLocal(projectId, deviceId);
    const folder = local ? projectDirectoryPath(local, directory) : undefined;
    if (!folder && directory !== undefined)
      throw new ApiError("not_found", `This project has no directory named ${directory}.`);
    return folder;
  }
  function projectFolder(projectId: string, directory?: string): string {
    const folder = localFolder(projectId, directory);
    if (!folder) throw new Error("This project has no repository folder on this device.");
    return folder;
  }
  /** The folder a worktree was made from. */
  const originalFolder = (workspace: Workspace) =>
    workspace.source ?? projectFolder(workspace.projectId);
  /** Any folder in the worktree's repository that still exists. */
  const repository = (workspace: Workspace) =>
    existsSync(workspace.path) ? workspace.path : originalFolder(workspace);

  /** Runs one operation for a task, so a merge, a commit, and a setup can never overlap. */
  function operate<T>(
    taskId: string,
    kind: Operation["kind"],
    work: (operation: Operation) => Promise<T>,
  ): Promise<T> {
    if (stopping) return Promise.reject(new Error("Bottleneck is closing."));
    if (operations.has(taskId))
      return Promise.reject(new Error("Bottleneck is still working on this task's worktree."));
    const operation: Operation = {
      kind,
      controller: new AbortController(),
      done: Promise.resolve(),
    };
    operations.set(taskId, operation);
    const result = Promise.resolve()
      .then(() => work(operation))
      .finally(() => operations.delete(taskId));
    operation.done = result.catch(() => {});
    return result;
  }

  /** Copies ignored files into a new worktree. */
  async function copyFiles(workspace: Workspace): Promise<string[]> {
    const { artifact, projectId } = workspace;
    const cwd = folderIn(workspace);
    if (!existsSync(cwd))
      throw new Error(
        `${artifact.directory ?? "The project folder"} has no committed files, so a worktree would be empty.`,
      );
    const { missing, copied } = await copyIgnored(
      originalFolder(workspace),
      cwd,
      worktreeSetup(config(projectId), artifact.directory).copyFiles,
    );
    if (missing.length > 0)
      record(
        artifact.taskId,
        "workspace.files_missing",
        `Not in ${nameOf(workspace)}, so not copied: ${missing.join(", ")}`,
      );
    return copied;
  }
  async function runSetup(workspace: Workspace, signal: AbortSignal): Promise<void> {
    const { artifact, projectId } = workspace;
    const { setupCommand } = worktreeSetup(config(projectId), artifact.directory);
    if (!setupCommand) return;
    signal.throwIfAborted();
    record(
      artifact.taskId,
      "workspace.setup",
      `Running setup${inDirectory(workspace)}: ${setupCommand}`,
    );
    const { ok, output } = await runCommand(setupCommand, {
      cwd: folderIn(workspace),
      env: commandEnvironment(workspace),
      signal,
    });
    signal.throwIfAborted();
    if (!ok)
      throw new Error(
        `Setup failed${inDirectory(workspace)}, so the agent did not start.\n\n$ ${setupCommand}\n${output}`,
      );
  }
  const commandEnvironment = (workspace: Workspace) => ({
    BOTTLENECK_PROJECT_PATH: originalFolder(workspace),
    BOTTLENECK_WORKTREE_PATH: folderIn(workspace),
    // Holds the task's other worktrees, so a command can reach them.
    ...(inTaskFolder(workspace) ? { BOTTLENECK_TASK_PATH: dirname(workspace.path) } : {}),
  });

  /**
   * Which repository each of the project's extra directories is in. One with its own repository
   * gets a worktree. One that shares a checkout with the project folder or an earlier directory
   * is part of that worktree. The rest stay shared: folders outside Git, and a second checkout of
   * a repository already here, whose copy of the task's branch would clash.
   */
  async function survey(projectId: string, known: readonly Workspace[]) {
    const sites: { source: string | null; top: string | null; shared: string }[] = [];
    async function add(source: string | null, folder: string) {
      const top = await checkoutTop(folder);
      const site = top ? { source, top, shared: await sharedGitDir(folder) } : null;
      if (site) sites.push(site);
      return site;
    }
    await add(null, projectFolder(projectId));
    // A worktree keeps the directory it was made from, whatever order they are listed in now.
    for (const { source } of known) if (source !== null) await add(source, source);
    const places: { path: string; source?: string | null; within: string }[] = [];
    for (const path of projects.getLocal(projectId, deviceId)?.extraDirectoryPaths ?? []) {
      const top = await checkoutTop(path);
      let site = sites.find((candidate) => top !== null && candidate.top === top);
      if (!site && top) {
        const shared = await sharedGitDir(path);
        if (!sites.some((candidate) => candidate.shared === shared))
          site = (await add(path, path)) ?? undefined;
      }
      places.push({
        path,
        within: top ? relative(top, path) : "",
        ...(site ? { source: site.source } : {}),
      });
    }
    return { places, sources: [...new Set(places.flatMap(({ source }) => source ?? []))] };
  }
  /** The extra directories that preparing the task will add a worktree for. */
  async function plannedSources(task: Task): Promise<string[]> {
    if (!usesWorktree(task)) return [];
    const found = worktrees(task.id);
    const project = found.find(({ source }) => source === null);
    // A directory added since the last turn waits for the next one, so a merge doesn't cover it.
    if (found.length > 0 && operations.get(task.id)?.kind !== "preparing") return [];
    if (project && !isolatesExtras(project)) return [];
    const { sources } = await survey(task.projectId, found);
    // Read again, because preparing can have made some during the survey.
    const made = new Set(worktrees(task.id).map(({ source }) => source));
    return sources.filter((path) => !made.has(path));
  }
  /** The original folder of an extra directory that will get a worktree in this task. */
  async function plannedSource(task: Task, directory: string): Promise<string> {
    const source = (await plannedSources(task)).find((path) => basename(path) === directory);
    if (!source)
      throw new ApiError(
        "not_found",
        `This task has no worktree for a directory named ${directory}.`,
      );
    return source;
  }
  /** Worktrees and their setup go by folder name, so a project can't have two with the same one. */
  function assertDistinct(sources: string[]) {
    const names = sources.map((source) => basename(source).toLowerCase());
    const repeated = names.find((name, index) => names.indexOf(name) !== index);
    if (repeated)
      throw new Error(
        `Two of this project's extra directories are named ${repeated}. Rename one, or remove it from the project, so that each can have a worktree.`,
      );
  }

  const extraKey = (projectId: string) =>
    JSON.stringify(projects.getLocal(projectId, deviceId)?.extraDirectoryPaths ?? []);
  /** Tasks from before the current layout have nowhere to put more worktrees. */
  const isolatesExtras = inTaskFolder;

  /** Puts back a worktree whose folder was deleted, or whose setup never finished. */
  async function restore(workspace: Workspace): Promise<Workspace> {
    const { artifact, path } = workspace;
    const { branchName, id: owner, taskId } = artifact;
    const folder = originalFolder(workspace);
    // The branch still holds every saved turn.
    if (!(await branchCommit(folder, branchName)))
      throw new Error(
        `This task's worktree and its branch ${branchName} are both gone${inDirectory(workspace)}, so it can't continue.`,
      );
    if (!workspace.ready && existsSync(path))
      await removeWorktree(folder, {
        path,
        branch: branchName,
        owner,
        ...(workspace.gitDir ? { gitDir: workspace.gitDir } : {}),
        deleteBranch: false,
      });
    const gitDir = await addWorktree(folder, {
      path,
      branch: branchName,
      owner,
      ...(workspace.gitDir ? { previousGitDir: workspace.gitDir } : {}),
    });
    transaction(db, () => {
      writeDirectory.run(directoryKey(owner), gitDir);
      record(taskId, "workspace.staged", `Preparing ${branchName}`, {
        ...metadataOf(workspace),
        preparing: true,
      });
    });
    return { ...workspace, gitDir, ready: false };
  }
  const metadataOf = ({ artifact, projectId, prefix, baseCommit }: Workspace) => ({
    artifactId: artifact.id,
    projectId,
    prefix,
    baseCommit,
  });

  /** Adds a worktree for the project folder, or for an extra directory beside it. */
  async function create(
    task: Task,
    source: string | null,
    project: Workspace | null,
    signal: AbortSignal,
  ): Promise<MadeWorktree> {
    const folder = source ?? projectFolder(task.projectId);
    const checkout = await readCheckout(folder, source === null ? undefined : basename(source));
    let { branch: baseBranch, commit: baseCommit } = checkout;
    // Prefer an explicit selection, then the epic's branch. Otherwise replies continue from the
    // last merge target, and new tasks start from the default branch in the project's settings.
    const merged = latest(task.id, source);
    const selected = nextTarget(task, source === null ? undefined : basename(source));
    const shared = selected ? null : epicBranch(task);
    // It can be missing here: the directory was added since, or the branch was deleted in Git.
    if (shared) await ensureEpicBranch(task.projectId, folder, shared);
    const preset =
      selected || shared || merged
        ? null
        : projectDefault(task.projectId, source === null ? undefined : basename(source));
    const fallback = preset && (await ensureLocalBranch(folder, preset));
    if (preset && !fallback)
      throw new Error(missingDefault(folder, preset, projects.get(task.projectId)?.name ?? ""));
    const targetBranch = selected ?? shared ?? merged?.artifact.baseBranch ?? fallback;
    const target = targetBranch && (await branchCommit(folder, targetBranch));
    if (selected && !target) throw new Error(`There is no local branch named ${selected}.`);
    if (target && targetBranch) [baseBranch, baseCommit] = [targetBranch, target];
    // Its commits belong on their own target. Another one, picked for the fork or shared by its
    // epic, starts clean.
    const work = await forkedWork(task, source, folder);
    const chosen = selected ?? shared;
    const forked = work && (!chosen || chosen === work.baseBranch) ? work : null;
    if (forked) ({ baseBranch, baseCommit } = forked);
    // Still there when another directory's changes could not land.
    if (merged && !merged.cleaned) await remove(merged, true);
    const name = `${slug(task.title, 40)}-${task.id.slice(-8)}`;
    const branch =
      project?.artifact.branchName ??
      merged?.artifact.branchName ??
      (config(task.projectId).conventionalBranches
        ? conventionalBranch(task)
        : `${taskBranchPrefix}${name}`);
    // Providers look up saved sessions by folder, so a task keeps the same one. The task's own
    // folder holds its worktrees, each named after its repository's folder.
    const path =
      merged?.path ??
      (await freePath(
        project
          ? dirname(project.path)
          : join(
              root,
              `${slug(projects.get(task.projectId)?.name ?? basename(folder), 32)}-${task.projectId.slice(-6)}`,
              name,
            ),
        basename((await checkoutTop(folder)) ?? folder),
        project !== null,
      ));
    signal.throwIfAborted();
    const timestamp = now();
    const artifact: WorktreeArtifact = {
      id: uuidv7(),
      taskId: task.id,
      runId: null,
      kind: "worktree",
      branchName: branch,
      baseBranch,
      mergedCommit: null,
      ...(source === null ? {} : { directory: basename(source) }),
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
      deviceId,
    };
    const gitDir = await addWorktree(folder, {
      path,
      branch,
      owner: artifact.id,
      from: forked?.commit ?? baseCommit,
    });
    const workspace: Workspace = {
      artifact,
      path,
      source,
      prefix: checkout.prefix,
      projectId: task.projectId,
      baseCommit,
      gitDir,
      copied: [],
      ready: false,
      cleaned: false,
    };
    transaction(db, () => {
      db.prepare(
        `INSERT INTO artifacts (id, task_id, run_id, kind, data, created_at, updated_at, deleted_at, device_id)
         VALUES (?, ?, NULL, 'worktree', ?, ?, ?, NULL, ?)`,
      ).run(artifact.id, task.id, artifactData(artifact), timestamp, timestamp, deviceId);
      db.prepare(
        `INSERT INTO artifact_device_local (artifact_id, device_id, worktree_path, source_path, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(artifact.id, deviceId, path, source, timestamp);
      writeDirectory.run(directoryKey(artifact.id), gitDir);
      log("artifact", artifact.id, timestamp);
      record(task.id, "workspace.staged", `Preparing ${branch}${inDirectory(workspace)}`, {
        ...metadataOf(workspace),
        preparing: true,
      });
    });
    return {
      workspace,
      uncommitted: checkout.uncommitted,
      ...(forked && { forkedCommit: forked.commit }),
    };
  }
  /** Two repositories can have folders with the same name, such as `web/app` and `api/app`. */
  async function freePath(parent: string, name: string, beside: boolean): Promise<string> {
    let path = join(parent, name);
    for (let count = 2; beside && existsSync(path); count++)
      path = join(parent, `${name}-${count}`);
    return path;
  }

  /** Creates or restores what the task's next turn needs. All of it is ready, or none is kept. */
  async function prepare(task: Task, signal: AbortSignal): Promise<void> {
    const missing = (workspace: Workspace) => !workspace.ready || !existsSync(workspace.path);
    extraFolders.delete(task.id);
    let open = unlanded(task.id);
    if (
      !hasStarted(task.id) &&
      (!usesWorktree(task) ||
        open.some((workspace) => workspace.projectId !== task.projectId || missing(workspace)))
    ) {
      // Prepared, but never used, and its project or choice has changed since.
      for (const workspace of open) await remove(workspace, true);
      open = [];
    }
    if (!usesWorktree(task)) return;

    const made: MadeWorktree[] = [];
    try {
      const bring = async (source: string | null, project: Workspace | null) => {
        const existing = open.find((workspace) => workspace.source === source);
        if (existing && !missing(existing)) return existing;
        signal.throwIfAborted();
        const next = existing
          ? { workspace: await restore(existing) }
          : await create(task, source, project, signal);
        made.push(next);
        return next.workspace;
      };
      const project = await bring(null, null);
      const used = new Map<string | null, Workspace>([[null, project]]);
      const isolates = isolatesExtras(project);
      const { places, sources } = isolates
        ? await survey(task.projectId, worktrees(task.id))
        : { places: [], sources: [] };
      assertDistinct(sources);
      // One removed from the project stays while it has work that has not landed.
      const orphans = open.flatMap(({ source }) => (source === null ? [] : [source]));
      for (const source of new Set([...sources, ...orphans]))
        used.set(source, await bring(source, project));

      for (const { workspace } of made) workspace.copied = await copyFiles(workspace);
      // The project folder's setup comes last, because it usually depends on the others.
      for (const workspace of made.map((entry) => entry.workspace).sort(projectLast))
        await runSetup(workspace, signal);
      signal.throwIfAborted();
      const saved = tasks.get(task.id);
      if (
        made.some(({ uncommitted }) => uncommitted !== undefined) &&
        (saved.status !== "queued" || saved.projectId !== task.projectId)
      )
        throw new Error("The task changed while its worktree was being prepared.");
      transaction(db, () => {
        for (const { workspace, uncommitted, forkedCommit } of made) {
          recordReady(workspace, uncommitted);
          // The fork's own turns are compared with this, and it is unmerged work until they land.
          if (forkedCommit !== undefined)
            record(
              task.id,
              "workspace.committed",
              `Started from the original task's changes${inDirectory(workspace)}`,
              { artifactId: workspace.artifact.id, commit: forkedCommit, changes: true },
            );
          const { directory } = workspace.artifact;
          if (uncommitted !== undefined && nextTarget(task, directory))
            settings.update({ ...nextTargetKey(task, directory), value: null });
        }
      });
      if (isolates) extraFolders.set(task.id, placeExtras(task.projectId, places, used));
    } catch (error) {
      for (const { workspace, uncommitted } of made.reverse())
        await (
          uncommitted === undefined
            ? removeWorktree(originalFolder(workspace), {
                path: workspace.path,
                branch: workspace.artifact.branchName,
                owner: workspace.artifact.id,
                ...(workspace.gitDir ? { gitDir: workspace.gitDir } : {}),
                deleteBranch: false,
              })
            : remove(workspace, true)
        ).catch(report);
      throw error;
    }
  }
  const projectLast = (a: Workspace, b: Workspace) =>
    Number(a.source === null) - Number(b.source === null);

  /** `uncommitted` is absent for a restored worktree. */
  function recordReady(workspace: Workspace, uncommitted?: number) {
    const { taskId, branchName, baseBranch } = workspace.artifact;
    const data = { ...metadataOf(workspace), copied: workspace.copied };
    if (uncommitted === undefined)
      return record(
        taskId,
        "workspace.restored",
        `Restored the worktree${inDirectory(workspace)} from ${branchName}`,
        data,
      );
    record(
      taskId,
      "workspace.created",
      `Created ${branchName}${inDirectory(workspace)} from ${baseBranch}` +
        (uncommitted > 0
          ? `. ${uncommitted} uncommitted ${uncommitted === 1 ? "change" : "changes"} in ${nameOf(workspace)} ${uncommitted === 1 ? "is" : "are"} not included.`
          : ""),
      data,
    );
  }

  /** Swaps each extra directory for its place in a worktree. The others keep their own paths. */
  function placeExtras(
    projectId: string,
    places: Awaited<ReturnType<typeof survey>>["places"],
    used: ReadonlyMap<string | null, Workspace>,
  ): ExtraFolders {
    const copies = [...used.values()].map((workspace) => ({
      from: originalFolder(workspace),
      to: folderIn(workspace),
    }));
    const directories = copies.slice(1).map(({ to }) => to);
    for (const { path, source, within } of places) {
      const workspace = source === undefined ? undefined : used.get(source);
      const copy = workspace && join(workspace.path, within);
      // A folder Git ignores exists only in the original checkout.
      const place = copy && existsSync(copy) ? copy : path;
      if (place !== path && !copies.some(({ from }) => from === path))
        copies.push({ from: path, to: place });
      if (!directories.includes(place)) directories.push(place);
    }
    return {
      key: extraKey(projectId),
      directories,
      // With only the project folder's worktree, the agent already starts in it.
      copies: copies.length > 1 ? copies : [],
    };
  }

  /** Copied files, relative to the repository. They are never part of the task's changes. */
  const copiedPaths = (workspace: Workspace) =>
    workspace.copied.map((file) => normalize(join(workspace.prefix, file)).split(sep).join("/"));

  /** Commits what the task has done so far. Returns files with unresolved conflicts. */
  async function save(workspace: Workspace): Promise<string[]> {
    const { artifact, path } = workspace;
    if (!workspace.ready) return [];
    if (!existsSync(path)) throw new Error("The task's worktree folder disappeared.");
    if (workspace.gitDir) await assertWorktreeOwner(path, workspace.gitDir, artifact.id);
    const { branchName, baseBranch, taskId } = artifact;
    const reply = db
      .prepare(
        "SELECT message, data FROM events WHERE task_id = ? AND kind = 'user.message' AND deleted_at IS NULL ORDER BY id DESC LIMIT 1",
      )
      .get(taskId);
    // A reply can be only diff comments or citations, so the first one describes it.
    const request =
      firstLine(String(reply?.["message"] ?? "")) ||
      firstLine(replyComments(reply?.["data"])[0]?.text ?? "") ||
      firstLine(replyCitations(reply?.["data"])[0]?.comment ?? "");
    const title = db.prepare("SELECT title FROM tasks WHERE id = ?").get(taskId)?.["title"];
    const message = clip(request || String(title), 100);
    const { conflicts, commit } = await commitAll(
      path,
      branchName,
      message,
      copiedPaths(workspace),
    );
    if (conflicts.length > 0) return conflicts;
    errors.delete(taskId);
    failedChecks.delete(taskId);
    keptTargets.delete(taskId);
    const previous =
      eventData(artifact, "workspace.committed", "workspace.moved")["commit"] ??
      workspace.baseCommit;
    if (commit !== previous) {
      // Compare with where the task started if its target has since been deleted.
      const base = (await branchCommit(path, baseBranch)) ? baseBranch : workspace.baseCommit;
      const changes = await hasChanges(path, branchName, base);
      record(
        taskId,
        "workspace.committed",
        `Saved changes to ${branchName}${inDirectory(workspace)}`,
        {
          artifactId: artifact.id,
          commit,
          changes,
        },
      );
    }
    return [];
  }

  async function remove(
    workspace: Workspace,
    deleteBranch: boolean,
    discard = false,
  ): Promise<void> {
    await removeWorktree(workspace.gitDir ? repository(workspace) : originalFolder(workspace), {
      path: workspace.path,
      branch: workspace.artifact.branchName,
      owner: workspace.artifact.id,
      ...(workspace.gitDir ? { gitDir: workspace.gitDir } : {}),
      deleteBranch,
      discard,
      preserveChanges: !discard && workspace.artifact.mergedCommit !== null,
    });
    // Fails while anything else is in it, such as the task's other worktrees, which must stay.
    if (inTaskFolder(workspace)) await rmdir(dirname(workspace.path)).catch(() => {});
    transaction(db, () => {
      const key = directoryKey(workspace.artifact.id);
      if (workspace.artifact.mergedCommit === null) {
        removeDirectory.run(key);
        saveArtifact({ ...workspace.artifact, deletedAt: now() });
      } else {
        writeDirectory.run(key, "");
      }
    });
  }

  /** Queues a reply so the task's own agent, which knows its changes, fixes the problem. */
  function sendBack(taskId: string, summary: string, message: string, turn?: ResolveTurn) {
    errors.set(taskId, summary);
    transaction(db, () => {
      record(taskId, "workspace.merge_failed", summary);
      replies.submit(
        { id: taskId, message },
        { fromBottleneck: true, ...(turn && { turn: { ...turn } }) },
      );
    });
  }
  const fileList = (files: readonly string[]) => files.map((file) => `- ${file}`).join("\n");
  /** The folder a reply's file paths are relative to, when it isn't the one the agent starts in. */
  const inFolder = ({ artifact, path }: Workspace) =>
    artifact.directory === undefined ? "" : ` in \`${path}\``;
  const resolveInstructions =
    "Resolve each conflict and remove any markers. Bottleneck saves edited or deleted files. If the correct resolution leaves the merge result exactly as it is, that file must be explicitly staged.";
  const conflictReply = (groups: readonly WorkspaceFiles[]) =>
    [
      ...groups.map(
        ({ workspace, files }) =>
          `Merging the latest \`${workspace.artifact.baseBranch}\` into this task's branch${inFolder(workspace)} caused conflicts in these files:\n\n${fileList(files)}`,
      ),
      resolveInstructions,
    ].join("\n\n");
  const editsReply = (groups: readonly (WorkspaceFiles & { conflicts: string[] })[]) =>
    [
      ...groups.map(
        ({ workspace, files }) =>
          `Someone else has uncommitted edits to files this task also changes, in the folder that has \`${workspace.artifact.baseBranch}\` checked out. Bottleneck merged those edits into this task's branch${inFolder(workspace)}:\n\n${fileList(files)}`,
      ),
      ...groups
        .filter(({ conflicts }) => conflicts.length > 0)
        .map(
          ({ workspace, conflicts }) =>
            `These files have conflicts${inFolder(workspace)}:\n\n${fileList(conflicts)}\n\n${resolveInstructions}`,
        ),
      "Keep what both sides intended. Check that the edits and this task's changes work together, including where one relies on code the other changed, and fix anything that doesn't. Work only in this task's folders; don't change the folder the edits came from. The edits become part of this task's commit.",
    ].join("\n\n");

  const moveReply = (workspace: Workspace, to: string, files: string[]) =>
    [
      `Bottleneck moved this task's changes${inFolder(workspace)} from \`${workspace.artifact.baseBranch}\` to \`${to}\`, which the task's branch now starts from. Applying them there caused conflicts in these files:`,
      fileList(files),
      `Resolve each conflict and remove any markers, so the task's changes work on \`${to}\`. Bottleneck saves edited or deleted files. If the correct resolution leaves the result exactly as it is, that file must be explicitly staged.`,
    ].join("\n\n");

  /** Files that would conflict if the task merged now, from its saved commits. */
  async function predictConflicts(
    folder: string,
    id: string,
    { ours, theirs }: Awaited<ReturnType<typeof mergeTips>>,
  ): Promise<string[] | null> {
    if (!ours || !theirs) return null;
    const commits = `${ours} ${theirs}`;
    const cached = previews.get(id);
    if (cached?.commits === commits) return cached.conflicts;
    const conflicts = await previewConflicts(folder, ours, theirs);
    previews.set(id, { commits, conflicts });
    return conflicts;
  }

  /**
   * Merges every directory's changes. Git can't update several repositories at once, so
   * everything that can fail happens before the first one lands. If a later one still fails, the
   * landed ones stay, and merging again continues with the rest.
   */
  async function merge(
    task: Task,
    {
      parts,
      message,
      resolveConflicts,
      emptyTips,
      edits,
      resolve,
      onLanded,
      onSettled,
    }: { parts: MergePart[]; message: string; resolveConflicts: boolean } & MergeOptions,
    operation: Operation,
  ): Promise<void> {
    const { signal } = operation.controller;
    /** Extra directories land first, because the project folder usually depends on them. */
    let waiting = unlanded(task.id).sort(projectLast);
    const landed: string[] = [];
    // An earlier merge of the same changes can have landed some directories.
    const partlyLanded = kept(task.id).length > 0;
    for (const workspace of waiting)
      if (!existsSync(workspace.path))
        throw new Error(
          `The task's worktree folder is missing${inDirectory(workspace)}. Its work is still on the branch ${workspace.artifact.branchName}. Reply to the task to restore the folder.`,
        );
    function assertUnchanged() {
      signal.throwIfAborted();
      const status = db
        .prepare("SELECT status FROM tasks WHERE id = ? AND deleted_at IS NULL")
        .get(task.id)?.["status"];
      if (status !== task.status || hasActiveRun(task.id) || pendingReplies(db, task.id).length > 0)
        throw new Error(
          landed.length > 0
            ? "The task changed while it was merging."
            : "The task changed while it was merging, so nothing was merged.",
        );
    }
    /** Only the user can choose to spend an agent turn on conflicts they were shown. */
    const conflicted = (groups: WorkspaceFiles[]) => {
      const targets = [...new Set(groups.map(({ workspace }) => workspace.artifact.baseBranch))];
      const count = filesText(groups.reduce((total, { files }) => total + files.length, 0));
      const extra = groups.some(({ workspace }) => workspace.source !== null);
      const where = `${count}${extra ? ` in ${groups.map(({ workspace }) => nameOf(workspace)).join(" and ")}` : ""}`;
      const merging = `Merging ${targets.join(" and ")}`;
      if (!resolveConflicts)
        throw new Error(
          `${merging} now conflicts in ${where}. Merge again to choose whether the agent resolves them.`,
        );
      sendBack(
        task.id,
        `${merging} caused conflicts in ${where}. The agent is resolving them.`,
        conflictReply(groups),
        resolve,
      );
    };
    const combinedIn = ({ artifact }: Workspace) =>
      (edits !== "agent" && edits?.get(artifact.id)) || [];
    type Prepared = { workspace: Workspace; targetCommit: string; taskCommit: string };
    async function localEdits(changed: Prepared[]) {
      const found: { workspace: Workspace; edits: LocalEdits; commit: string }[] = [];
      for (const { workspace, targetCommit, taskCommit } of changed) {
        const { path, artifact } = workspace;
        const inTheWay = await editsInTheWay(path, artifact.baseBranch, targetCommit, taskCommit);
        if (inTheWay) found.push({ workspace, ...inTheWay });
      }
      return found;
    }
    function assertCombined(found: Awaited<ReturnType<typeof localEdits>>) {
      for (const { workspace, edits } of found) assertCombinable(edits, combinedIn(workspace));
    }
    /** Adds the edits to the task's branch, so its agent can make both work together. */
    async function reconcile(found: Awaited<ReturnType<typeof localEdits>>) {
      assertUnchanged();
      const groups = [];
      for (const { workspace, edits, commit } of found) {
        const conflicts = await mergeInto(workspace.path, commit, "Merge uncommitted edits");
        groups.push({ workspace, files: edits.files, conflicts });
      }
      const count = filesText(groups.reduce((total, { files }) => total + files.length, 0));
      sendBack(
        task.id,
        `${count} had uncommitted edits in the target's folder. The agent is combining them with this task's changes.`,
        editsReply(groups),
        resolve,
      );
    }
    function recordLanded(workspace: Workspace, commit: string) {
      const { artifact } = workspace;
      saveArtifact({ ...artifact, mergedCommit: commit });
      record(
        task.id,
        "workspace.merged",
        `Merged${inDirectory(workspace)} into ${artifact.baseBranch} as ${commit.slice(0, 8)}`,
        { artifactId: artifact.id, commit },
      );
    }

    /** Ends the merge: the last directory landed, and `unchanged` had nothing to land. */
    async function finish(
      unchanged: { workspace: Workspace; targetCommit: string }[],
      last?: { workspace: Workspace; commit: string },
    ) {
      errors.delete(task.id);
      editedMessages.delete(task.id);
      const changed = last !== undefined || landed.length > 0 || partlyLanded;
      transaction(db, () => {
        if (last) recordLanded(last.workspace, last.commit);
        for (const { workspace, targetCommit } of unchanged) {
          const { artifact, source } = workspace;
          saveArtifact({ ...artifact, mergedCommit: targetCommit });
          // Finishing a task that has no changes isn't a merge, so activity doesn't mention one.
          if (!changed && !emptyTips && source === null)
            record(task.id, "workspace.merged", `Nothing to merge into ${artifact.baseBranch}`, {
              artifactId: artifact.id,
              commit: targetCommit,
            });
        }
        // A reply sent in the last moments queued the task to continue in a new worktree.
        const status = db.prepare("SELECT status FROM tasks WHERE id = ?").get(task.id)?.["status"];
        if (status !== task.status) return;
        if (onLanded) return onLanded();
        // Landed changes wait in review for the user to verify. With none, the task is finished.
        const reviewed = task.status === "pending_approval" || task.status === "done";
        if (changed && reviewed) return;
        tasks.update({ id: task.id, status: changed ? "pending_approval" : "done" });
      });
      onSettled?.();
      // The work is safe now, so a cleanup problem is retried later rather than reported here.
      for (const workspace of kept(task.id)) await remove(workspace, true).catch(report);
    }

    // Also finds a merge that was left open when Bottleneck closed. It may hold a partial
    // resolution, so it is never aborted here.
    const open: WorkspaceFiles[] = [];
    for (const workspace of waiting) {
      const files = await save(workspace);
      if (files.length > 0) open.push({ workspace, files });
    }
    assertUnchanged();
    if (emptyTips) {
      const unchanged: { workspace: Workspace; targetCommit: string }[] = [];
      for (const workspace of waiting) {
        const { path, artifact } = workspace;
        const { ours, theirs } = await mergeTips(path, artifact.branchName, artifact.baseBranch);
        if (
          open.length ||
          !ours ||
          ours !== emptyTips.get(artifact.id) ||
          !theirs ||
          !(await isAncestor(path, ours, theirs))
        )
          throw new Error("The worktree or target changed. Finish the task again to review it.");
        unchanged.push({ workspace, targetCommit: theirs });
      }
      assertUnchanged();
      return finish(unchanged);
    }
    if (open.length > 0) return conflicted(open);
    let landing: Workspace | undefined;
    try {
      attempts: for (let attempt = 0; attempt < maxMergeAttempts; attempt++) {
        operation.kind = "merging";
        const conflicts: WorkspaceFiles[] = [];
        const changed: Prepared[] = [];
        const unchanged: Prepared[] = [];
        for (const workspace of waiting) {
          const { path, artifact } = workspace;
          const { targetCommit, conflicts: files } = await mergeTarget(path, artifact.baseBranch);
          if (files.length > 0) {
            conflicts.push({ workspace, files });
            // The merge started from the task's saved commit, so aborting loses nothing.
            if (!resolveConflicts) await abortMerge(path);
          } else {
            const taskCommit = await branchCommit(path, artifact.branchName);
            if (!taskCommit) throw new Error(`The branch ${artifact.branchName} no longer exists.`);
            const pending = await hasCommitChanges(path, taskCommit, targetCommit);
            (pending ? changed : unchanged).push({ workspace, targetCommit, taskCommit });
          }
        }
        if (conflicts.length > 0 && !resolveConflicts) return conflicted(conflicts);
        assertUnchanged();
        if (conflicts.length > 0) return conflicted(conflicts);
        const found = await localEdits(changed);
        if (edits === "agent") {
          if (found.length === 0)
            throw new Error("The uncommitted edits are gone. Merge again to review what's left.");
          return await reconcile(found);
        }
        assertCombined(found);
        // Every worktree now has its merged result, so a check can use the others.
        for (const { workspace } of changed) {
          const { artifact } = workspace;
          const checkCommand = parts.find(
            ({ artifactId }) => artifactId === artifact.id,
          )?.checkCommand;
          if (!checkCommand) continue;
          operation.kind = "checking";
          const { ok, output } = await runCommand(checkCommand, {
            cwd: folderIn(workspace),
            env: commandEnvironment(workspace),
            signal,
          });
          assertUnchanged();
          if (!ok) {
            // Fixing it costs an agent turn, so the user decides; see `resolveCheck`.
            const target = artifact.baseBranch;
            const summary = `${landed.length > 0 ? `Merged ${landed.join(" and ")}. ` : ""}The check${inDirectory(workspace)} failed after merging ${target}.`;
            errors.set(task.id, summary);
            failedChecks.set(task.id, {
              command: checkCommand,
              output,
              target,
              ...(artifact.directory === undefined ? {} : { directory: artifact.directory }),
            });
            record(task.id, "workspace.merge_failed", summary);
            return;
          }
          operation.kind = "merging";
        }
        assertUnchanged();
        if (changed.length > 1) assertCombined(await localEdits(changed));
        for (const { workspace, taskCommit } of [...changed, ...unchanged]) {
          const { path, artifact, copied } = workspace;
          if (
            (await checkedOutBranch(path)) !== artifact.branchName ||
            (await branchCommit(path, artifact.branchName)) !== taskCommit ||
            (await hasUncommitted(path, copied)) !== false
          )
            throw new Error(
              `The task's worktree changed during the merge${inDirectory(workspace)}. Check its files and merge again.`,
            );
        }
        const final = changed.at(-1);
        for (const { workspace, targetCommit, taskCommit } of changed) {
          assertUnchanged();
          landing = workspace;
          const target = workspace.artifact.baseBranch;
          const commit = await landSquashed(workspace.path, {
            target,
            targetCommit,
            taskCommit,
            message,
            combine: combinedIn(workspace),
          });
          // Another task or a commit of yours got there first, so include it and check again.
          if (commit === null) continue attempts;
          if (workspace === final?.workspace) return await finish(unchanged, { workspace, commit });
          transaction(db, () => recordLanded(workspace, commit));
          landed.push(nameOf(workspace));
          waiting = waiting.filter((candidate) => candidate !== workspace);
        }
        return await finish(unchanged);
      }
      const target = (landing ?? waiting[0]!).artifact.baseBranch;
      throw new Error(`${target} kept changing during the merge. Try again.`);
    } catch (error) {
      if (landed.length === 0 || signal.aborted) throw error;
      throw new PartialMergeError(
        `Merged ${landed.join(" and ")}. Could not merge ${landing ? nameOf(landing) : "the rest"}: ${messageOf(error)}`,
      );
    }
  }

  /**
   * The task was marked done without merging, so its unmerged work goes. Marked per worktree,
   * which leaves alone those kept by tasks finished before this.
   */
  function discard(taskId: string): void {
    const open = unlanded(taskId);
    if (open.length === 0) return;
    transaction(db, () => {
      for (const workspace of open)
        record(
          taskId,
          "workspace.discarded",
          `Discarding ${workspace.artifact.branchName}${inDirectory(workspace)} without merging`,
          { artifactId: workspace.artifact.id },
        );
    });
    operations.get(taskId)?.controller.abort();
    void sweep().catch(report);
  }

  /**
   * Removes merged worktrees and worktrees whose task was deleted by an older version or
   * marked done without merging. Archived tasks keep their remaining worktrees.
   */
  async function sweep(): Promise<void> {
    const rows = db
      .prepare(
        `${worktreeRows} AND (json_extract(a.data, '$.mergedCommit') IS NOT NULL
          OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = a.task_id AND (t.deleted_at IS NOT NULL
            OR (t.status = 'done' AND EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id
              AND e.kind = 'workspace.discarded' AND e.deleted_at IS NULL
              AND json_extract(e.data, '$.artifactId') = a.id)))))
          AND NOT ${taskArchived("a.task_id")}
          ORDER BY json_extract(a.data, '$.mergedCommit') IS NOT NULL`,
      )
      .all(deviceId);
    const taskState = db.prepare(
      `SELECT deleted_at, ${taskArchived("tasks.id")} AS archived FROM tasks WHERE id = ?`,
    );
    for (const row of rows) {
      if (stopping) return;
      const workspace = workspaceFrom(row);
      const { taskId, mergedCommit, id } = workspace.artifact;
      // A merged task that continued has a newer worktree in the same folder.
      if (
        latest(taskId, workspace.source)?.artifact.id !== id ||
        hasActiveRun(taskId) ||
        operations.has(taskId)
      )
        continue;
      const task = taskState.get(taskId);
      if (task?.["archived"]) continue;
      const deleted = task?.["deleted_at"] !== null;
      if (mergedCommit !== null) {
        if (workspace.cleaned || (!deleted && !existsSync(workspace.path))) continue;
        // Kept until the task's other directories land too, unless the task was deleted.
        if (!deleted && unlanded(taskId).length > 0) continue;
      }
      // Only a deleted or discarded task's worktree gets here without being merged.
      const discarding = deleted || mergedCommit === null;
      await operate(taskId, "cleaning", () => remove(workspace, true, discarding)).catch(report);
    }
  }

  function hasSavedChanges(workspace: Workspace): boolean {
    return (
      eventData(
        workspace.artifact,
        "workspace.committed",
        "workspace.retargeted",
        "workspace.moved",
      )["changes"] === true || changedOutside(workspace)
    );
  }
  /**
   * Whether the last turn ran outside the app, such as from the CLI, and nothing was saved since.
   * Nobody committed what it did, so assume there are changes. Merging saves them first.
   */
  function changedOutside({ artifact }: Workspace): boolean {
    const run = db
      .prepare(
        `SELECT id, json_extract(extra, '$.origin') AS origin FROM runs
         WHERE task_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1`,
      )
      .get(artifact.taskId);
    if (run?.["origin"] !== "external") return false;
    return !db
      .prepare(
        `SELECT 1 FROM events WHERE task_id = ? AND deleted_at IS NULL AND id > ?
         AND kind IN ('workspace.created', 'workspace.committed')
         AND json_extract(data, '$.artifactId') = ?`,
      )
      .get(artifact.taskId, String(run["id"]), artifact.id);
  }

  /** Whether any of the task's directories has saved changes that have not landed. */
  const isUnmerged = (taskId: string) => unlanded(taskId).some(hasSavedChanges);

  function state(taskId: string): WorkspaceState {
    const task = tasks.get(taskId);
    const worktree = usesWorktree(task);
    const found = worktrees(taskId);
    const project = found.find(({ source }) => source === null);
    const active = operations.get(taskId)?.kind;
    const directories = found.map((workspace) => {
      const { directory = null, branchName, baseBranch, mergedCommit } = workspace.artifact;
      const merged = mergedCommit !== null;
      return {
        directory,
        branch: branchName,
        targetBranch: (merged ? chosenTarget(task, directory ?? undefined) : null) ?? baseBranch,
        merged,
        unmerged: !merged && hasSavedChanges(workspace),
      };
    });
    const unmerged = directories.some((entry) => entry.unmerged);
    const open = found.filter(({ artifact }) => artifact.mergedCommit === null);
    return {
      taskId,
      worktree,
      directories,
      branch: project?.artifact.branchName ?? null,
      targetBranch:
        directories.find(({ directory }) => directory === null)?.targetBranch ??
        (worktree ? (chosenTarget(task) ?? projectDefault(task.projectId)) : null),
      phase:
        active === "preparing" || active === "merging" || active === "checking"
          ? active
          : found.length === 0
            ? "none"
            : open.length === 0
              ? "merged"
              : open.every(({ ready }) => ready)
                ? "ready"
                : "none",
      unmerged,
      error: errors.get(taskId) ?? null,
      failedCheck:
        // A reply or a new turn answers it too.
        canMergeWorktree(task.status, unmerged) && !active ? pick(failedChecks.get(taskId)) : null,
    };
  }
  const pick = (failed?: { command: string; output: string; directory?: string }) =>
    failed
      ? {
          command: failed.command,
          output: failed.output,
          ...(failed.directory === undefined ? {} : { directory: failed.directory }),
        }
      : null;

  /** Sends a failed check to the task's agent to fix, or dismisses it. */
  function resolveCheck(taskId: string, action: "fix" | "dismiss"): WorkspaceState {
    const failed = failedChecks.get(taskId);
    if (!failed || state(taskId).failedCheck === null)
      throw new ApiError("invalid_input", "This task has no failed check waiting.");
    if (action === "fix") {
      if (hasActiveRun(taskId) || operations.has(taskId))
        throw new ApiError("invalid_input", "This task is busy. Try again shortly.");
      const { command, output, target, directory } = failed;
      const where = directory === undefined ? "" : ` in ${directory}`;
      replies.submit(
        {
          id: taskId,
          message: `Bottleneck merged the latest \`${target}\` into this task's branch${where}, then ${directory === undefined ? "this project's" : "its"} check failed. Fix the cause so it passes.\n\n\`\`\`\n$ ${command}\n${output}\n\`\`\``,
        },
        { fromBottleneck: true },
      );
      errors.set(
        taskId,
        `The check${where} failed after merging ${target}. The agent is fixing it.`,
      );
    } else {
      errors.delete(taskId);
    }
    failedChecks.delete(taskId);
    onChange();
    return state(taskId);
  }

  /**
   * The commits saved after the last two turns that changed files, newest first. Turns before
   * the task's changes moved to another branch are on the old one, so they no longer count.
   */
  function savedTurns({ id, taskId }: WorktreeArtifact): string[] {
    return db
      .prepare(
        `SELECT json_extract(data, '$.commit') AS saved FROM events
         WHERE task_id = ? AND kind = 'workspace.committed' AND deleted_at IS NULL
         AND json_extract(data, '$.artifactId') = ?
         AND id > COALESCE((SELECT MAX(id) FROM events WHERE task_id = ?
           AND kind = 'workspace.moved' AND deleted_at IS NULL
           AND json_extract(data, '$.artifactId') = ?), '')
         ORDER BY id DESC LIMIT 2`,
      )
      .all(taskId, id, taskId, id)
      .map((row) => String(row["saved"]));
  }

  async function firstRepository(folders: (string | null | undefined)[]): Promise<string | null> {
    for (const folder of folders) if (folder && (await hasRepository(folder))) return folder;
    return null;
  }
  /** A folder where a project's branches can be read, or null outside Git. */
  const projectRepository = async (projectId: string, directory?: string) =>
    firstRepository([localFolder(projectId, directory)]);
  /** The Git checkouts among a project's folders. Two folders in one checkout count once. */
  async function projectCheckouts(projectId: string) {
    const local = projects.getLocal(projectId, deviceId);
    const found = await Promise.all(
      (local ? projectDirectories(local) : []).map(async ({ directory, name, path }) => ({
        directory,
        name,
        // One folder that was moved or deleted must not hide the others.
        top: await checkoutTop(path).catch(() => null),
      })),
    );
    return found
      .filter(
        ({ top }, index) => top !== null && found.findIndex((other) => other.top === top) === index,
      )
      .map(({ directory, name }) => ({ directory, name }));
  }
  /**
   * A folder where the branches of a task's repository can be read, or null outside Git. The
   * folder a worktree was made from comes first, because it is still there after a merge.
   */
  async function taskRepository(taskId: string, directory?: string): Promise<string | null> {
    const task = tasks.get(taskId);
    const workspace =
      directory !== undefined || usesWorktree(task) ? find(taskId, directory) : null;
    if (!workspace)
      return directory === undefined
        ? projectRepository(task.projectId)
        : firstRepository([await plannedSource(task, directory)]);
    const original = workspace.source ?? projects.getLocal(workspace.projectId, deviceId)?.repoPath;
    return firstRepository([original, workspace.path]);
  }

  /** Where a project folder's uncommitted changes can be read, and the branch they are on. */
  async function projectSource(projectId: string, directory?: string): Promise<FoundChanges> {
    const folder = localFolder(projectId, directory);
    const branch = folder ? await checkedOutBranch(folder) : null;
    if (!folder || !branch) return { branch };
    const source = { folder, checkedOut: true, tip: "HEAD", branch, target: null, ignored: [] };
    return { branch, source: { ...source, turns: null } };
  }

  /** The branch an extra directory's worktree will start from and merge into. */
  const plannedBranch = async (task: Task, source: string): Promise<string | null> =>
    chosenTarget(task, basename(source)) ??
    projectDefault(task.projectId, basename(source)) ??
    (await checkedOutBranch(source));

  /** Where a task's changes can be read, and the branch they go to. */
  async function changeSource(
    taskId: string,
    { preview = false, directory }: { preview?: boolean; directory?: string | undefined } = {},
  ): Promise<FoundChanges> {
    const task = tasks.get(taskId);
    const worktree = usesWorktree(task);
    const workspace = worktree || directory !== undefined ? find(taskId, directory) : null;
    if (!workspace && directory !== undefined)
      return { branch: await plannedBranch(task, await plannedSource(task, directory)) };
    if (!workspace) {
      if (worktree) {
        const branch = chosenTarget(task) ?? projectDefault(task.projectId);
        if (branch) return { branch };
      }
      const found = await projectSource(task.projectId);
      // A worktree starts from this branch, without the folder's uncommitted changes.
      return worktree ? { branch: found.branch } : found;
    }
    const { branchName, baseBranch, mergedCommit } = workspace.artifact;
    if (mergedCommit !== null) return { branch: chosenTarget(task, directory) ?? baseBranch };
    if (!workspace.ready) return { branch: baseBranch };
    const folder = repository(workspace);
    const active = hasActiveRun(taskId);
    const eligible =
      preview &&
      !active &&
      !operations.has(taskId) &&
      canMergeWorktree(task.status, isUnmerged(taskId)) &&
      !pendingReplies(db, taskId).length;
    const { ours, theirs } = eligible
      ? await mergeTips(folder, branchName, baseBranch)
      : { ours: undefined, theirs: await branchCommit(folder, baseBranch) };
    return {
      branch: baseBranch,
      ...(ours && theirs && { preview: { id: workspace.artifact.id, ours, theirs } }),
      source: {
        folder,
        checkedOut: existsSync(workspace.path),
        tip: branchRef(branchName),
        branch: branchName,
        // Compare with where the task started if its target has since been deleted.
        target: theirs ?? workspace.baseCommit,
        ignored: copiedPaths(workspace),
        turns: {
          start: workspace.baseCommit,
          saved: savedTurns(workspace.artifact),
          active,
        },
      },
    };
  }

  /** Where the task's work goes, how many changed lines are not there yet, and what conflicts. */
  async function changes(taskId: string): Promise<TaskChanges> {
    const task = tasks.get(taskId);
    // Preparing reports a folder that can't be read. Until then, the others still show.
    const sources = await plannedSources(task).catch(() => []);
    const [project, ...extra] = await Promise.all([
      directoryChanges(taskId),
      ...worktrees(taskId).flatMap(({ artifact: { directory } }) =>
        directory === undefined ? [] : [directoryChanges(taskId, directory)],
      ),
      ...sources.map(async (source) => ({
        directory: basename(source),
        branch: await plannedBranch(task, source),
        additions: 0,
        deletions: 0,
        conflicts: null,
      })),
    ]);
    const { branch, additions, deletions, conflicts } = project;
    return {
      taskId,
      branch,
      additions,
      deletions,
      conflicts,
      directories: latest(taskId) || extra.length > 0 ? [project, ...extra] : [],
    };
  }
  async function directoryChanges(taskId: string, directory?: string) {
    const { branch, source, preview } = await changeSource(taskId, { preview: true, directory });
    const found = { directory: directory ?? null, branch };
    if (!source) return { ...found, additions: 0, deletions: 0, conflicts: null };
    const { folder, target } = source;
    const lines =
      target === null
        ? uncommittedLines(folder)
        : source.checkedOut
          ? worktreeLines(folder, target, source.ignored)
          : branchLines(folder, source.branch, target);
    const [counts, conflicts] = await Promise.all([
      lines,
      preview ? predictConflicts(folder, preview.id, preview) : null,
    ]);
    return { ...found, ...counts, conflicts };
  }

  async function branches(taskId: string, directory?: string): Promise<TaskBranches> {
    const task = tasks.get(taskId);
    const workspace = directory === undefined ? null : find(taskId, directory);
    const folder = workspace
      ? repository(workspace)
      : directory === undefined
        ? projects.getLocal(task.projectId, deviceId)?.repoPath
        : await plannedSource(task, directory);
    const found = folder ? await localBranches(folder) : [];
    return { taskId, branches: withoutTaskBranches(found) };
  }

  /** Changes where a worktree task merges, or switches the project folder for other tasks. */
  async function setBranch(
    taskId: string,
    branch: string,
    {
      resolveConflicts = false,
      directory,
    }: { resolveConflicts?: boolean | undefined; directory?: string | undefined } = {},
  ): Promise<TaskChanges> {
    if ((await changeSource(taskId, { directory })).branch === branch) return changes(taskId);
    await assertBranch(taskId, branch, directory);
    const task = tasks.get(taskId);
    if (directory !== undefined || usesWorktree(task)) {
      const workspace = retargetableWorkspace(task, directory);
      if (workspace?.artifact.mergedCommit === null) {
        await retarget(taskId, branch, resolveConflicts, directory);
      } else {
        saveNextTarget(task, branch, directory);
      }
    } else await switchFolder(taskId, branch);
    return changes(taskId);
  }

  async function assertBranch(taskId: string, branch: string, directory?: string) {
    if (!(await branches(taskId, directory)).branches.includes(branch))
      throw new ApiError("invalid_input", `There is no local branch named ${branch}.`);
  }

  /**
   * What moving a worktree task to `branch` would replay: its own changes since it last had its
   * target's commits. Null when nothing has to move, because `branch` already has those commits.
   */
  async function movePlan(workspace: Workspace, branch: string): Promise<Move | null> {
    const folder = repository(workspace);
    const { branchName, baseBranch } = workspace.artifact;
    const [tip, onto, target] = await Promise.all([
      branchCommit(folder, branchName),
      branchCommit(folder, branch),
      branchCommit(folder, baseBranch),
    ]);
    if (!tip || !onto) return null;
    // Compare with where the task started if its target has since been deleted.
    const fork = await mergeBase(folder, tip, target ?? workspace.baseCommit);
    if (!fork || (await isAncestor(folder, fork, onto))) return null;
    return { tip, fork, onto };
  }

  /** Files that moving a worktree task's own changes onto `branch` would conflict in. */
  async function branchConflicts(
    taskId: string,
    branch: string,
    directory?: string,
  ): Promise<TaskBranchConflicts> {
    await assertBranch(taskId, branch, directory);
    const workspace = usesWorktree(tasks.get(taskId)) ? find(taskId, directory) : null;
    const plan =
      workspace?.ready && workspace.artifact.mergedCommit === null
        ? await movePlan(workspace, branch)
        : null;
    const conflicts = plan ? await previewMove(repository(workspace!), plan) : [];
    return { taskId, branch, conflicts };
  }

  function retargetableWorkspace(
    task: Task,
    directory?: string,
    duringTurn = false,
  ): Workspace | null {
    if (!usesWorktree(task))
      throw new ApiError("invalid_input", "This task does not use Git worktrees.");
    if (!duringTurn) assertNoTurn(task.id);
    if (operations.has(task.id) || placingBranch)
      throw new ApiError("invalid_input", "This task's worktree is busy. Try again shortly.");
    const workspace = find(task.id, directory);
    if (workspace && !workspace.ready)
      throw new ApiError("invalid_input", "This task's worktree is still being prepared.");
    return workspace;
  }

  function assertNoTurn(taskId: string) {
    if (hasActiveRun(taskId))
      throw new ApiError("invalid_input", "Wait for the agent to finish, then try again.");
  }

  function saveNextTarget(task: Task, branch: string, directory?: string) {
    const current = tasks.get(task.id);
    if (current.projectId !== task.projectId || !usesWorktree(current))
      throw new ApiError("invalid_input", "The task changed. Try again.");
    transaction(db, () => {
      settings.update({ ...nextTargetKey(task, directory), value: branch });
      record(
        task.id,
        "workspace.target_selected",
        `Selected ${branch} for the next worktree${directory === undefined ? "" : ` in ${directory}`}`,
      );
    });
  }

  function clearRetargetedCheck(taskId: string) {
    const kept = keptTargets.delete(taskId);
    if (failedChecks.delete(taskId) || kept) errors.delete(taskId);
  }

  function saveRetarget(
    artifact: WorktreeArtifact,
    branch: string,
    changes: boolean,
    message: string,
  ) {
    transaction(db, () => {
      saveArtifact({ ...artifact, baseBranch: branch });
      record(artifact.taskId, "workspace.retargeted", message, {
        artifactId: artifact.id,
        changes,
      });
    });
    if (branch !== artifact.baseBranch) clearRetargetedCheck(artifact.taskId);
  }

  /** Copies the existing target ref and switches the task's merge destination without a replay. */
  async function createBranch(
    taskId: string,
    branch: string,
    from: string,
    directory?: string,
  ): Promise<TaskChanges> {
    const task = tasks.get(taskId);
    const planned =
      directory === undefined || find(taskId, directory)
        ? null
        : await plannedSource(task, directory);
    const workspace = retargetableWorkspace(task, directory);
    refuseTaskBranch(branch);
    const folder = workspace
      ? repository(workspace)
      : (planned ?? projectFolder(task.projectId, directory));
    try {
      await operate(taskId, "moving", async () => {
        const open = workspace?.artifact.mergedCommit === null ? workspace : null;
        const target =
          open?.artifact.baseBranch ??
          chosenTarget(task, directory) ??
          workspace?.artifact.baseBranch ??
          projectDefault(task.projectId, directory) ??
          (await checkedOutBranch(folder));
        if (target !== from)
          throw new ApiError(
            "invalid_input",
            "The task's target branch changed. Reopen the branch list.",
          );
        if (open && existsSync(open.path) && (await mergeOpen(open.path)))
          throw new ApiError(
            "invalid_input",
            `Finish resolving the conflicts with ${from} before creating a branch.`,
          );
        const commit = await branchCommit(folder, from);
        if (!commit) throw new ApiError("invalid_input", `There is no local branch named ${from}.`);
        const pending = open ? await hasChanges(folder, open.artifact.branchName, commit) : false;
        await createTargetBranch(folder, branch, from, commit, () => {
          if (!open) return saveNextTarget(task, branch, directory);
          tasks.get(taskId);
          saveRetarget(
            open.artifact,
            branch,
            pending,
            `Created ${branch} from ${from} as the merge target${inDirectory(open)}`,
          );
        });
      });
    } finally {
      onChange();
    }
    return changes(taskId);
  }

  async function retarget(
    taskId: string,
    branch: string,
    resolveConflicts: boolean,
    directory?: string,
    /** Allows it while an agent works, as long as none of the worktree's files have to change. */
    duringTurn = false,
  ) {
    function ready(): Workspace {
      const workspace = retargetableWorkspace(tasks.get(taskId), directory, duringTurn);
      if (workspace?.artifact.mergedCommit !== null)
        throw new ApiError("invalid_input", "The task's worktree changed. Try again.");
      return workspace;
    }
    function unchanged(artifact: WorktreeArtifact): WorktreeArtifact {
      const found = ready().artifact;
      if (found.id !== artifact.id || found.updatedAt !== artifact.updatedAt)
        throw new ApiError("invalid_input", "The task changed. Try again.");
      return found;
    }
    const workspace = ready();
    const { artifact, path } = workspace;
    const { branchName, baseBranch } = artifact;
    const folder = repository(workspace);
    if (existsSync(path) && (await mergeOpen(path)))
      throw new ApiError(
        "invalid_input",
        `Finish resolving the conflicts with ${baseBranch} before changing the branch.`,
      );
    if (!(await shareHistory(folder, branchName, branch)))
      throw new ApiError("invalid_input", `${branch} shares no history with this task's branch.`);
    if (!(await movePlan(workspace, branch))) {
      const pending = await hasChanges(folder, branchName, branch);
      // Nothing below waits, so a merge or a turn can't start in between.
      const fresh = unchanged(artifact);
      saveRetarget(
        fresh,
        branch,
        pending,
        `Changed the branch ${directory === undefined ? "to merge into" : `${directory} merges into`} from ${baseBranch} to ${branch}`,
      );
      return;
    }

    // The branch lacks commits the task got from its old target, so only the task's own changes
    // go. Merging would otherwise add those commits to the new branch too.
    assertNoTurn(taskId);
    if (!existsSync(path))
      throw new ApiError(
        "invalid_input",
        `The task's worktree folder is missing. Reply to the task to restore it, then change the branch.`,
      );
    unchanged(artifact);
    // Holding the task's operation keeps merges and agents out while files change.
    await operate(taskId, "moving", async () => {
      const open = await save(workspace);
      if (open.length > 0)
        throw new ApiError(
          "invalid_input",
          "Resolve the task's conflicts before changing the branch.",
        );
      const plan = await movePlan(workspace, branch);
      if (!plan) throw new ApiError("invalid_input", `${branch} changed. Try again.`);
      const moved = await moveChanges(path, {
        ...plan,
        branch: branchName,
        message: suggestedMessage(tasks.get(taskId)),
        // Only a task with a conversation can take the reply that resolves them.
        keepConflicts: resolveConflicts && hasStarted(taskId),
      });
      const { conflicts } = moved;
      const files = filesText(conflicts.length);
      // Conflicts that weren't kept were undone.
      if (conflicts.length > 0 && moved.commit === plan.tip)
        throw new ApiError(
          "invalid_input",
          `Moving this task's changes onto ${branch} now conflicts in ${files}: ${conflicts.join(", ")}. Pick the branch again to choose whether the agent resolves them.`,
        );
      const pending = conflicts.length > 0 || (await hasChanges(path, branchName, branch));
      // The task's operation kept everything else out, so only the branch name changes here.
      const fresh = find(taskId, directory)?.artifact;
      if (fresh?.id !== artifact.id) throw new Error("The task's worktree changed while moving.");
      transaction(db, () => {
        saveArtifact({ ...fresh, baseBranch: branch });
        record(
          taskId,
          "workspace.moved",
          conflicts.length > 0
            ? `Moved this task's changes${inDirectory(workspace)} from ${baseBranch} to ${branch}, with conflicts in ${files}`
            : `Moved this task's changes${inDirectory(workspace)} from ${baseBranch} to ${branch}`,
          {
            artifactId: artifact.id,
            changes: pending,
            // The old branch tip stays in Git's reflog; this keeps it findable too.
            from: plan.tip,
            commit: moved.commit,
            baseCommit: plan.onto,
            conflicts,
          },
        );
        if (conflicts.length === 0) return;
        errors.set(
          taskId,
          `Moving the changes to ${branch} caused conflicts in ${files}. The agent is resolving them.`,
        );
        replies.submit(
          { id: taskId, message: moveReply(workspace, branch, conflicts) },
          { fromBottleneck: true },
        );
      });
      if (branch !== baseBranch) clearRetargetedCheck(taskId);
    });
  }

  async function switchFolder(taskId: string, branch: string): Promise<void> {
    if (stopping) throw new Error("Bottleneck is closing.");
    if (switching)
      throw new ApiError("invalid_input", "A project folder is already switching branches.");
    const work = async () => {
      const folder = projectFolder(tasks.get(taskId).projectId);
      const top = await checkoutTop(folder);
      const running = db
        .prepare(
          `SELECT DISTINCT t.id, t.project_id, t.title FROM runs r JOIN tasks t ON t.id = r.task_id
           WHERE r.status != 'exited' AND r.deleted_at IS NULL`,
        )
        .all();
      for (const row of running) {
        const id = String(row["id"]);
        const local = projects.getLocal(String(row["project_id"]), deviceId);
        if (!local) continue;
        const shared = current(id) ? [] : [local.repoPath];
        // Extra directories without a worktree are shared, even when the project folder has one.
        const extra = extraFolders.get(id)?.directories ?? local.extraDirectoryPaths;
        for (const other of [...shared, ...extra]) {
          // Projects can be subfolders of one checkout, and an extra directory can contain it.
          if ((await checkoutTop(other)) === top || inside(top ?? folder, other))
            throw new ApiError(
              "invalid_input",
              `An agent is working in this folder on “${String(row["title"])}”. Wait for it to finish, then try again.`,
            );
        }
      }
      try {
        await switchBranch(folder, branch);
      } catch (error) {
        throw new ApiError("invalid_input", messageOf(error));
      }
      record(taskId, "workspace.switched", `Switched the project folder to ${branch}`);
    };
    const result = work();
    switching = result.catch(() => {});
    try {
      await result;
    } finally {
      switching = null;
    }
  }

  /**
   * Sets the branch that an epic's tasks start from and merge into. An epic without one uses the
   * named branch, or creates it. An epic with one has it renamed in Git, along with everything
   * here that names it. Null stops using it, which leaves the branch and open worktrees alone.
   */
  async function setEpicBranch(epicId: string, branch: string | null): Promise<Epic> {
    if (stopping) throw new Error("Bottleneck is closing.");
    if (switching)
      throw new ApiError("invalid_input", "Another branch is being changed. Try again shortly.");
    const { branch: previous = null } = liveEpic(epicId);
    if (branch === previous) return liveEpic(epicId);
    if (branch === null) return saveEpicBranch(epicId, null);
    refuseTaskBranch(branch);
    placingBranch = true;
    const work = placeEpicBranch(epicId, previous, branch);
    switching = work.catch(() => {});
    try {
      await work;
    } finally {
      switching = null;
      placingBranch = false;
      onChange();
    }
    const epic = liveEpic(epicId);
    // Renaming keeps every relation as it was, including tasks the user pointed elsewhere.
    if (previous === null)
      for (const task of tasks.list({ projectId: epic.projectId }))
        if (task.epicId === epicId) followEpic(task.id);
    return epic;
  }

  function liveEpic(id: string): Epic {
    const epic = epics.get(id);
    if (!epic) throw new ApiError("not_found", "Epic not found");
    return epic;
  }
  function saveEpicBranch(id: string, branch: string | null): Epic {
    const epic = liveEpic(id);
    epic.updatedAt = Math.max(now(), epic.updatedAt + 1);
    if (branch === null) delete epic.branch;
    else epic.branch = branch;
    return epics.save(epic);
  }

  /** Creates or renames an epic's branch in each of its project's repositories, or in none. */
  async function placeEpicBranch(epicId: string, previous: string | null, branch: string) {
    const { projectId } = liveEpic(epicId);
    if (!(await checkoutTop(projectFolder(projectId))))
      throw new ApiError(
        "invalid_input",
        "This project's folder is not a Git repository, so its epics can't have a branch.",
      );
    /** One folder in each repository, by the Git data that identifies it. */
    const repositories = await projectRepositories(projectId);
    const renamed = [epicId];
    if (previous !== null)
      for (const other of epics.list()) {
        if (other.id === epicId || other.branch !== previous) continue;
        // A project whose folder is gone can't be sharing the branch.
        const found = await projectRepositories(other.projectId).catch(
          () => new Map<string, string>(),
        );
        if (![...found.keys()].some((key) => repositories.has(key))) continue;
        renamed.push(other.id);
        for (const [key, folder] of found) repositories.set(key, folder);
      }

    // Setups, merges, and moves already under way hold on to the branch they started with.
    for (const task of previous === null ? [] : tasks.list()) {
      const kind = operations.get(task.id)?.kind;
      if (!kind || kind === "saving" || kind === "cleaning") continue;
      if (
        (task.epicId && renamed.includes(task.epicId)) ||
        unlanded(task.id).some(({ artifact }) => artifact.baseBranch === previous)
      )
        throw new ApiError(
          "invalid_input",
          `“${task.title}” is setting up or merging its worktree. Wait for it to finish, then try again.`,
        );
    }

    const steps: { folder: string; exists: boolean; commit: string | null }[] = [];
    for (const folder of repositories.values()) {
      const current = previous === null ? null : await branchCommit(folder, previous);
      const exists = (await branchCommit(folder, branch)) !== null;
      if (current && exists)
        throw new ApiError(
          "invalid_input",
          `${basename(folder)} already has a branch named ${branch}. Choose another name.`,
        );
      const commit = current || exists ? null : await epicBase(projectId, folder);
      steps.push({ folder, exists, commit });
    }
    const undo: (() => Promise<void>)[] = [];
    try {
      for (const { folder, exists, commit } of steps) {
        if (exists) continue;
        if (commit !== null) {
          const drop = await ensureBranch(folder, branch, commit);
          if (drop) undo.push(drop);
        } else {
          await renameBranch(folder, previous!, branch);
          undo.push(() => renameBranch(folder, branch, previous!));
        }
      }
      const relations =
        previous === null ? [] : await branchRelations(previous, branch, repositories);
      transaction(db, () => {
        for (const id of renamed) saveEpicBranch(id, branch);
        for (const update of relations) update();
      });
    } catch (error) {
      for (const revert of undo.reverse()) await revert().catch(report);
      throw error;
    }
  }

  const missingDefault = (folder: string, branch: string, projectName: string) =>
    `${basename(folder)} has no branch named ${branch}, which is the default branch in ${projectName}’s settings. Correct it there, then try again.`;
  /** The default branch another project's settings give a folder, where it is that project's own. */
  const ownerDefault = (projectId: string, folder: string) =>
    projects
      .list()
      .find(
        ({ id, defaultBranch }) =>
          id !== projectId &&
          defaultBranch !== null &&
          projects.getLocal(id, deviceId)?.repoPath === folder,
      );
  /** The default branch this project's settings give a folder, if it is one of the project's. */
  function folderDefault(projectId: string, folder: string): string | null {
    const local = projects.getLocal(projectId, deviceId);
    if (local?.repoPath === folder) return projectDefault(projectId);
    return local?.extraDirectoryPaths.includes(folder)
      ? projectDefault(projectId, basename(folder))
      : null;
  }
  /**
   * Where a new epic branch starts: the directory's default branch, not what it has checked out.
   * This project's setting for it wins, then that of a project whose own folder it is, then Git's.
   */
  async function epicBase(projectId: string, folder: string): Promise<string> {
    const own = folderDefault(projectId, folder);
    const project = own ? projects.get(projectId) : ownerDefault(projectId, folder);
    const branch = own ?? project?.defaultBranch;
    if (project && branch) {
      const commit = await namedBranchCommit(folder, branch);
      if (commit) return commit;
      throw new ApiError("invalid_input", missingDefault(folder, branch, project.name));
    }
    // Without a recognizable default, the checked-out branch is all there is to go by.
    return (
      (await repositoryDefault(folder))?.commit ??
      (await readCheckout(folder, basename(folder))).commit
    );
  }
  /** The name of the branch `epicBase` uses when this project's settings have none. */
  const detectedBranch = async (projectId: string, folder: string): Promise<string | null> =>
    ownerDefault(projectId, folder)?.defaultBranch ??
    (await repositoryDefault(folder))?.name ??
    (await checkedOutBranch(folder));
  async function ensureEpicBranch(
    projectId: string,
    folder: string,
    branch: string,
  ): Promise<void> {
    if (!(await branchCommit(folder, branch)))
      await ensureBranch(folder, branch, await epicBase(projectId, folder));
  }

  async function projectRepositories(projectId: string): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const folder of [projectFolder(projectId), ...(await survey(projectId, [])).sources])
      found.set(await sharedGitDir(folder), folder);
    return found;
  }

  /** Updates for every worktree and saved selection that names a renamed branch, to run at once. */
  async function branchRelations(
    previous: string,
    branch: string,
    repositories: ReadonlyMap<string, string>,
  ): Promise<(() => void)[]> {
    const isRenamed = async (folder: string | undefined) =>
      folder !== undefined &&
      (await checkoutTop(folder).catch(() => null)) !== null &&
      repositories.has(await sharedGitDir(folder));
    const updates: (() => void)[] = [];
    // Merged worktrees too, because a reply continues from where the last merge went.
    const rows = db
      .prepare(`${worktreeRows} AND json_extract(a.data, '$.baseBranch') = ?`)
      .all(deviceId, previous);
    const reread = db.prepare("SELECT * FROM artifacts WHERE id = ? AND deleted_at IS NULL");
    for (const row of rows) {
      const { artifact, source, projectId } = workspaceFrom(row);
      if (!(await isRenamed(source ?? projects.getLocal(projectId, deviceId)?.repoPath))) continue;
      updates.push(() => {
        const saved = reread.get(artifact.id);
        if (!saved) return;
        saveArtifact({ ...artifactFrom(saved), baseBranch: branch });
        if (artifact.mergedCommit === null)
          record(
            artifact.taskId,
            "workspace.target_renamed",
            `Renamed the branch to merge into${artifact.directory === undefined ? "" : ` in ${artifact.directory}`} from ${previous} to ${branch}`,
          );
      });
    }
    const selections = db
      .prepare(
        `SELECT project_id, key FROM settings WHERE scope = 'project' AND deleted_at IS NULL
         AND key LIKE 'tasks.%.worktreeTarget%' AND value = ?`,
      )
      .all(JSON.stringify(previous));
    for (const row of selections) {
      const [projectId, key] = [String(row["project_id"]), String(row["key"])];
      const local = projects.getLocal(projectId, deviceId);
      const directory = key.split(".worktreeTarget.")[1];
      const folder =
        directory === undefined
          ? local?.repoPath
          : local?.extraDirectoryPaths.find((path) => basename(path) === directory);
      if (await isRenamed(folder))
        updates.push(() => settings.update({ scope: "project", projectId, key, value: branch }));
    }
    return updates;
  }

  /**
   * Points a task that joined an epic, or whose epic got a branch, at that branch. Its open
   * worktrees move once any setup or merge ends. One that can't move keeps its target, and says so.
   */
  function followEpic(taskId: string): void {
    const task = tasks.get(taskId);
    if (epicBranch(task) === null) return;
    // Selections from before would otherwise win over the epic's branch.
    const chosen = nextTargetKey(task).key;
    const selections = db
      .prepare(
        `SELECT key FROM settings WHERE scope = 'project' AND project_id = ? AND deleted_at IS NULL
         AND value != 'null' AND (key = ? OR substr(key, 1, ?) = ?)`,
      )
      .all(task.projectId, chosen, chosen.length + 1, `${chosen}.`);
    transaction(db, () => {
      for (const { key } of selections)
        settings.update({
          scope: "project",
          projectId: task.projectId,
          key: String(key),
          value: null,
        });
    });
    if (unlanded(taskId).length === 0 && !operations.has(taskId)) return;
    const work = moveToEpicBranch(taskId)
      .catch(report)
      .finally(() => {
        following.delete(work);
        onChange();
      });
    following.add(work);
  }

  async function moveToEpicBranch(taskId: string): Promise<void> {
    const idle = async () => {
      while (!stopping) {
        const current = operations.get(taskId)?.done ?? switching;
        if (!current) return;
        await current;
      }
    };
    await idle();
    for (const workspace of unlanded(taskId)) {
      const { directory, baseBranch } = workspace.artifact;
      await idle();
      if (stopping) return;
      // Read again, because the epic or its branch can have changed during the wait.
      const branch = epicBranch(tasks.get(taskId));
      if (branch === null || branch === baseBranch) continue;
      try {
        const folder = originalFolder(workspace);
        // Its repository can lack the branch, as when a worktree is made.
        await ensureEpicBranch(workspace.projectId, folder, branch);
        await retarget(taskId, branch, false, directory, true);
      } catch (error) {
        if (stopping) return;
        const message = `This task still merges${directory === undefined ? "" : ` ${directory}`} into ${baseBranch} instead of its epic’s branch, ${branch}. ${messageOf(error)}`;
        errors.set(taskId, message);
        keptTargets.add(taskId);
        record(taskId, "workspace.target_kept", message);
      }
    }
  }

  /** What to call the task's merge: the user's own words, then its agent's, then its prompt's. */
  function suggestedMessage(task: Task): string {
    const edited = editedMessages.get(task.id);
    if (edited) return edited;
    // Only from turns in these worktrees; a task that continued after merging had others before.
    const [first = ""] = unlanded(task.id)
      .map(({ artifact }) => artifact.id)
      .sort();
    // Prefer turns driven by the user. A merge-recovery reply can describe only the cleanup.
    // Find the last reply batch before each turn, including retries with no new reply.
    const named = db
      .prepare(
        `SELECT json_extract(exited.data, '$.commitMessage') AS message
         FROM events AS exited
         LEFT JOIN events AS started ON started.run_id = exited.run_id
           AND started.kind = 'run.started' AND started.deleted_at IS NULL
         LEFT JOIN events AS last_reply ON last_reply.id = (
           SELECT max(id) FROM events WHERE task_id = :taskId AND kind = 'user.message'
             AND run_id IS NULL AND deleted_at IS NULL AND id > :firstArtifactId AND id < started.id
         )
         WHERE exited.task_id = :taskId AND exited.kind = 'run.exited'
           AND exited.deleted_at IS NULL AND exited.id > :firstArtifactId
           AND json_extract(exited.data, '$.commitMessage') IS NOT NULL
         ORDER BY CASE WHEN json_extract(last_reply.data, '$.fromBottleneck') = 1
           AND NOT EXISTS (
             SELECT 1 FROM events AS reply
             WHERE reply.task_id = :taskId AND reply.kind = 'user.message'
               AND reply.run_id IS NULL AND reply.deleted_at IS NULL
               AND reply.id <= last_reply.id
               AND coalesce(json_extract(reply.data, '$.fromBottleneck'), 0) = 0
               AND reply.id > coalesce((
                 SELECT max(id) FROM events WHERE task_id = :taskId AND kind = 'run.started'
                   AND deleted_at IS NULL AND id > :firstArtifactId AND id < last_reply.id
               ), :firstArtifactId)
           ) THEN 1 ELSE 0 END, exited.id DESC LIMIT 1`,
      )
      .get({ ":taskId": task.id, ":firstArtifactId": first })?.["message"];
    if (typeof named === "string") return named;
    const subject = fallbackCommitMessage(task);
    return config(task.projectId).conventionalCommits
      ? `chore: ${subject}`.slice(0, 72).trimEnd()
      : subject;
  }

  function mergeDetails(taskId: string) {
    const task = tasks.get(taskId);
    const open = unlanded(taskId);
    const [first] = open;
    if (!first || !open.every(({ ready }) => ready))
      throw new ApiError("invalid_input", "This task has no worktree to merge.");
    if (!canMergeWorktree(task.status, open.some(hasSavedChanges)))
      throw new ApiError("invalid_input", "This task has no finished changes to merge.");
    if (hasActiveRun(taskId) || pendingReplies(db, taskId).length > 0)
      throw new ApiError("invalid_input", "Wait for the agent to finish before merging.");
    if (operations.has(taskId) || placingBranch)
      throw new ApiError("invalid_input", "This task's worktree is busy. Try again shortly.");
    const parts = open.map((workspace): MergePart => {
      const { id, directory, baseBranch } = workspace.artifact;
      return {
        artifactId: id,
        directory: directory ?? null,
        target: baseBranch,
        projectPath: originalFolder(workspace),
        checkCommand: worktreeSetup(config(task.projectId), directory).checkCommand,
      };
    });
    return { task, parts, message: suggestedMessage(task) };
  }

  /**
   * Starts merging an approved task. Progress and failures appear in state. Conflicts go to the
   * agent only with `resolveConflicts`; otherwise the merge is undone and reported.
   */
  function startMerge(
    taskId: string,
    resolveConflicts: boolean,
    options: { message?: string } & MergeOptions = {},
  ): WorkspaceState {
    const suggested = mergeDetails(taskId);
    const details = { ...suggested, ...options, resolveConflicts };
    if (details.message !== suggested.message) editedMessages.set(taskId, details.message);
    const { task } = details;
    errors.delete(taskId);
    failedChecks.delete(taskId);
    // With nothing to merge, the task is only being finished, so it never shows as merging.
    const kind = options.emptyTips ? "cleaning" : "merging";
    void operate(taskId, kind, (operation) => merge(task, details, operation))
      .catch((error: unknown) => {
        if (stopping) return;
        const message =
          error instanceof PartialMergeError
            ? error.message
            : `Could not merge: ${messageOf(error)}`;
        errors.set(taskId, message);
        if (db.prepare("SELECT 1 FROM tasks WHERE id = ? AND deleted_at IS NULL").get(taskId))
          record(taskId, "workspace.merge_failed", message);
      })
      .catch(report)
      .finally(() => {
        const live = db
          .prepare("SELECT status FROM tasks WHERE id = ? AND deleted_at IS NULL")
          .get(taskId);
        // Deleted or marked done while merging, so cleanup had to wait for this.
        if (!live || live["status"] === "done") void sweep().catch(report);
        onChange();
        options.onSettled?.();
      });
    return state(taskId);
  }

  /** A worktree's commit when its target already has it and no edits are waiting, or null. */
  async function emptyTip(
    { path }: Workspace,
    folder: string,
    { ours, theirs }: Awaited<ReturnType<typeof mergeTips>>,
  ): Promise<string | null> {
    const empty =
      ours &&
      theirs &&
      existsSync(path) &&
      (await isAncestor(folder, ours, theirs)) &&
      (await readCheckout(path)).uncommitted === 0 &&
      !(await mergeOpen(path));
    return empty ? ours : null;
  }

  function assertSameMerge(before: ReturnType<typeof mergeDetails>) {
    const after = mergeDetails(before.task.id);
    if (
      after.task.updatedAt !== before.task.updatedAt ||
      JSON.stringify(after.parts) !== JSON.stringify(before.parts)
    )
      throw new ApiError("invalid_input", "The task or project changed. Review the merge again.");
  }

  /** Finishes a task whose worktrees are all empty. Quick, so the caller can wait for the result. */
  const settleEmpty = (
    taskId: string,
    emptyTips: ReadonlyMap<string, string>,
    onLanded?: () => void,
  ) =>
    new Promise<void>((onSettled) => {
      startMerge(taskId, false, { emptyTips, onLanded, onSettled });
    }).then(() => state(taskId));

  return {
    state,
    changes,
    changeSource,
    projectSource,
    projectFolder,
    projectCheckouts,
    taskRepository,
    projectRepository,
    branches,
    withoutTaskBranches,
    branchConflicts,
    setBranch,
    createBranch,
    setEpicBranch,
    followEpic,
    /** Whether a worktree operation is running, so no agent may start. */
    busy: (taskId: string) => operations.has(taskId) || switching !== null,
    isIdle: () => operations.size === 0 && switching === null && following.size === 0,
    /** The names of the extra directories that have their own worktree in this task. */
    directories: (taskId: string): string[] =>
      worktrees(taskId).flatMap(({ artifact: { directory } }) => directory ?? []),
    /** Where the task's agent starts, or null for the project folder. */
    /** The task's worktrees that are gone, and the folders that have their files now. */
    removedFolders(taskId: string): MovedFolder[] {
      return db
        .prepare(`${worktreeRecords} AND a.task_id = ? ORDER BY a.id DESC`)
        .all(deviceId, taskId)
        .map(workspaceFrom)
        .filter(({ path }) => !existsSync(path))
        .flatMap((workspace) => {
          const source = workspace.source ?? localFolder(workspace.projectId);
          if (!source) return [];
          // A project folder below its repository's root is as far below the worktree's.
          const root = resolve(source, relative(folderIn(workspace), workspace.path));
          return [{ from: workspace.path, to: root }];
        });
    },
    folder(taskId: string): string | null {
      const workspace = latest(taskId);
      // One that landed is still the agent's folder while other directories wait to land.
      const usable =
        workspace &&
        (workspace.artifact.mergedCommit === null ||
          (!workspace.cleaned && unlanded(taskId).length > 0));
      return usable && workspace.ready && existsSync(workspace.path) ? folderIn(workspace) : null;
    },
    /** The project's extra directories that get their own worktree in a task that uses one. */
    worktreeDirectories: async (projectId: string): Promise<string[]> =>
      (await survey(projectId, [])).sources,
    /** The default branch of the project's folder and of each of these extra directories. */
    defaultBranches(
      projectId: string,
      directories: readonly string[],
    ): Promise<DirectoryDefaultBranch[]> {
      const chosen = (path: string, directory?: string) =>
        detectedBranch(projectId, path)
          // One unreadable folder must not hide the others.
          .catch(() => null)
          .then((detected) => ({ path, chosen: projectDefault(projectId, directory), detected }));
      return Promise.all([
        chosen(projectFolder(projectId)),
        ...directories.map((path) => chosen(path, basename(path))),
      ]);
    },
    /** What replaces the project's extra directories, or null to use them as they are. */
    extraFolders: (taskId: string): ExtraFolders | null => extraFolders.get(taskId) ?? null,
    /** Has a new fork work where the original did, in a worktree of its own or the project folder. */
    inheritChoice(task: Task) {
      if (!task.forkedFrom || task.projectId === GENERAL_PROJECT_ID) return;
      const original = tasks.get(task.forkedFrom.taskId);
      if (original.projectId !== task.projectId) return;
      // Without a saved choice, a fork can still follow an epic that it joins later.
      const value = usesWorktree(original);
      if (value === requested(task)) return;
      settings.update({
        scope: "project",
        projectId: task.projectId,
        key: taskWorktreeKey(task.id),
        value,
      });
    },
    needsPreparing(task: Task): boolean {
      const project = current(task.id);
      if (!project) return usesWorktree(task);
      const open = unlanded(task.id);
      if (open.some(({ ready, path }) => !ready || !existsSync(path))) return true;
      if (
        !hasStarted(task.id) &&
        (!usesWorktree(task) || open.some(({ projectId }) => projectId !== task.projectId))
      )
        return true;
      const key = extraKey(task.projectId);
      return (
        isolatesExtras(project) &&
        (key !== "[]" || open.length > 1) &&
        extraFolders.get(task.id)?.key !== key
      );
    },
    /** Creates or restores a queued task's worktree. Rejects with a message for the user. */
    prepare: (task: Task) =>
      operate(task.id, "preparing", ({ controller }) => prepare(task, controller.signal)),
    cancel: (taskId: string) => operations.get(taskId)?.controller.abort(),
    /** Saves a finished turn. Returns why the task needs attention, or null. */
    async saveTurn(taskId: string): Promise<string | null> {
      const open = unlanded(taskId);
      if (open.length === 0) return null;
      const conflicts: WorkspaceFiles[] = [];
      const problems: string[] = [];
      await operate(taskId, "saving", async () => {
        // One that can't be saved doesn't stop the others.
        for (const workspace of open)
          try {
            const files = await save(workspace);
            if (files.length > 0) conflicts.push({ workspace, files });
          } catch (error) {
            problems.push(
              `Could not save this turn's changes to ${workspace.artifact.branchName}${inDirectory(workspace)}: ${messageOf(error)}`,
            );
          }
      }).catch((error: unknown) => {
        problems.push(`Could not save this turn's changes: ${messageOf(error)}`);
      });
      extraFolders.delete(taskId);
      if (problems.length > 0) {
        const message = problems.join("\n");
        errors.set(taskId, message);
        record(taskId, "workspace.save_failed", message);
        return message;
      }
      return conflicts.length > 0
        ? `These files still have unresolved Git conflicts: ${listFiles(conflicts)}. Resolve the conflicts before merging.`
        : null;
    },
    /** What a saved turn left, for the board's rules. */
    async turnOutcome(taskId: string): Promise<TurnOutcome> {
      const { unmerged, worktree } = state(taskId);
      if (worktree) return { unmerged, folderChanged: null };
      const folder = projects.getLocal(tasks.get(taskId).projectId, deviceId)?.repoPath;
      return { unmerged, folderChanged: folder ? await hasUncommitted(folder) : null };
    },
    /** Merges without asking. Conflicts go to the agent only with `resolveConflicts`. */
    merge: (taskId: string, { resolveConflicts = false } = {}) =>
      startMerge(taskId, resolveConflicts),
    resolveCheck,
    discard,
    /**
     * Settles a task with nothing to merge and removes its worktrees. Returns false, changing
     * nothing, when any of them has work that is not on its target.
     */
    async finishEmpty(taskId: string, onLanded: () => void): Promise<boolean> {
      const before = mergeDetails(taskId);
      const emptyTips = new Map<string, string>();
      for (const workspace of unlanded(taskId)) {
        const { id, branchName, baseBranch } = workspace.artifact;
        const folder = repository(workspace);
        const tips = await mergeTips(folder, branchName, baseBranch);
        const tip = await emptyTip(workspace, folder, tips);
        if (!tip) return false;
        emptyTips.set(id, tip);
      }
      assertSameMerge(before);
      const { error } = await settleEmpty(taskId, emptyTips, onLanded);
      if (error) throw new ApiError("invalid_input", error);
      return true;
    },
    /**
     * `confirm` resolves with the user's approval, or null to cancel. `onLanded` settles the task
     * once its changes land; without it, they wait in review.
     */
    async requestMerge(
      taskId: string,
      confirm: (details: MergeApproval) => Promise<MergeAnswer | null>,
      onLanded?: () => void,
    ) {
      if (confirmingMerge)
        throw new ApiError("invalid_input", "A merge confirmation is already open.");
      const before = mergeDetails(taskId);
      confirmingMerge = true;
      try {
        const emptyTips = new Map<string, string>();
        const directories: MergeDirectory[] = [];
        const combine = new Map<string, readonly string[]>();
        for (const workspace of unlanded(taskId)) {
          const { path, artifact } = workspace;
          const part = before.parts.find(({ artifactId }) => artifactId === artifact.id)!;
          const folder = repository(workspace);
          const tips = await mergeTips(folder, artifact.branchName, part.target);
          const tip = await emptyTip(workspace, folder, tips);
          if (tip) {
            emptyTips.set(artifact.id, tip);
            continue;
          }
          // Conflicts already open in the worktree, such as from changing the branch, come first:
          // a test merge of the saved commits may not show them.
          const open = existsSync(path) ? await openConflicts(path) : [];
          const { directory, target, projectPath, checkCommand } = part;
          const conflicts =
            open.length > 0 ? open : await predictConflicts(folder, artifact.id, tips);
          const localEdits =
            conflicts?.length === 0 && tips.ours && tips.theirs
              ? await previewEdits(folder, target, tips.ours, tips.theirs)
              : null;
          if (localEdits && !localEdits.conflict) combine.set(artifact.id, localEdits.files);
          directories.push({
            directory,
            target,
            projectPath,
            checkCommand,
            conflicts,
            localEdits,
          });
        }
        if (directories.length === 0) {
          assertSameMerge(before);
          return settleEmpty(taskId, emptyTips, onLanded);
        }
        const { target, projectPath, checkCommand, conflicts } = directories[0]!;
        const approved = await confirm({
          taskId,
          title: before.task.title,
          message: before.message,
          target,
          projectPath,
          checkCommand,
          conflicts,
          directories,
        });
        if (approved === null) return state(taskId);
        const message = cleanCommitMessage(approved.message);
        if (!message) throw new ApiError("invalid_input", "Enter a commit message.");
        assertSameMerge(before);
        // Untested is asked as such, so older Git can still have the agent resolve conflicts.
        const resolves = directories.some((entry) => entry.conflicts?.length !== 0);
        return startMerge(taskId, resolves, {
          message,
          onLanded,
          ...(approved.resolve && { resolve: approved.resolve }),
          ...(approved.edits && { edits: approved.edits === "agent" ? "agent" : combine }),
        });
      } finally {
        confirmingMerge = false;
      }
    },
    sweep: () => sweep().catch(report),
    /** After a crash, saves work left uncommitted and finishes interrupted cleanup. */
    async recover(): Promise<void> {
      await sweep().catch(report);
      const rows = db
        .prepare(`${worktreeRows} AND json_extract(a.data, '$.mergedCommit') IS NULL`)
        .all(deviceId);
      for (const row of rows) {
        const workspace = workspaceFrom(row);
        const { taskId } = workspace.artifact;
        if (stopping) return;
        if (hasActiveRun(taskId) || operations.has(taskId)) continue;
        await operate(taskId, "saving", () => save(workspace)).catch(report);
        onChange();
      }
    },
    async stop(): Promise<void> {
      stopping = true;
      for (const operation of operations.values()) operation.controller.abort();
      await Promise.all([...operations.values()].map((operation) => operation.done));
      await switching;
      await Promise.all(following);
    },
  };
}

export type Workspaces = ReturnType<typeof createWorkspaces>;
