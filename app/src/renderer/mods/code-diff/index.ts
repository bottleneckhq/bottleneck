import "./style.css";

import type { DiffComparison, TaskDiff, WorkspaceState } from "#api";

import type { ReplyComment } from "../../../contract/mod/comments";
import {
  emptyMessage,
  keepComparison,
  pinnedCommits,
  savedChoice,
  startComparison,
  type DiffOptions,
} from "./compare";
import { mountCodeDiff } from "./view";

/** Where changes are read from, and the comparison to open with. */
interface Source {
  id: string;
  /** The extra directory it reads, or null for the project folder. */
  directory: string | null;
  start: DiffComparison;
  options(): Promise<DiffOptions>;
  diff(compare: DiffComparison): Promise<Pick<TaskDiff, "files" | "truncated">>;
  file(path: string, compare: DiffComparison): Promise<TaskDiff["files"][number] | null>;
}

const sdk = window.bottleneckMod;
const root = document.getElementById("root")!;
const {
  refresh,
  picker,
  projectSelect,
  directorySelect,
  showDirectories,
  onCompare,
  showComparison,
  showNotice,
  ...view
} = mountCodeDiff(root, sdk.comments);

let selectedProjectId = "";
/** The comparison to reopen the saved project with. */
let savedCompare: DiffComparison | null = null;
let selectedDirectory: string | null = null;
/** The task whose directory was chosen, by the user or by default. */
let directoryTask: string | null = null;
/** A branch comparison to keep when the directory changes. */
let carried: DiffComparison | null = null;
let loaded = "";
let compare: DiffComparison = { kind: "changes" };
let options: DiffOptions | null = null;
/** The comparison the files on screen belong to. */
let shown = "";
let lastResult = "";
let request = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let pinned: ReturnType<typeof pinnedCommits> = null;
let visible = false;
let replyComments: ReplyComment[] | null = null;

function taskSource(id: string, directory: string | null): Source {
  const target = { id, ...(directory !== null && { directory }) };
  return {
    id,
    directory,
    start: { kind: "changes" },
    options: () => sdk.api.call("tasks.diffOptions", target),
    diff: (compare) => sdk.api.call("tasks.diff", { ...target, compare }),
    file: async (path, compare) =>
      (await sdk.api.call("tasks.diffFile", { ...target, path, compare })).file,
  };
}

/** Keeps the chosen directory while the task has it. Starts with one that has changes to merge. */
function chooseDirectory(taskId: string, directories: WorkspaceState["directories"]) {
  const names = directories.map(({ directory }) => directory);
  if (directoryTask !== taskId || !names.includes(selectedDirectory)) {
    const [project] = directories;
    const changed = directories.find(({ unmerged }) => unmerged);
    selectedDirectory = (project?.unmerged ? project : changed)?.directory ?? null;
  }
  // Until its worktrees exist, there is nothing to choose from yet.
  directoryTask = directories.length ? taskId : null;
  showDirectories(names, selectedDirectory);
}

/** A project's folder or one of its extra directories, for when there is no task. */
function projectSource(id: string, directory: string | null = null): Source {
  const target = { id, ...(directory !== null && { directory }) };
  const noBranch = "This project's folder is not on a Git branch, so it has no diff.";
  let detached = false;
  return {
    id,
    directory,
    start: { kind: "uncommitted" },
    async options() {
      const { branch, branches, commits } = await sdk.api.call("projects.diffOptions", target);
      detached = branch === null;
      if (detached && !branches.length) throw new Error(noBranch);
      return { branch, targetBranch: branch, branches, commits, latestTurn: false };
    },
    async diff(compare) {
      if (detached && compare.kind !== "branches")
        throw new Error(`${noBranch} Choose Branches to compare two branches.`);
      return sdk.api.call("projects.diff", { ...target, compare });
    },
    file: async (path, compare) =>
      (await sdk.api.call("projects.diffFile", { ...target, path, compare })).file,
  };
}

/** The task this pane belongs to, else the chosen project, else null until one is chosen. */
function currentSource(): Source | null {
  const taskId = sdk.getTaskId();
  if (taskId) return taskSource(taskId, selectedDirectory);
  return selectedProjectId ? projectSource(selectedProjectId) : null;
}

function clearChanges(notice: string) {
  shown = "";
  lastResult = "";
  view.clearChanges();
  showNotice(notice);
}

async function load(reloadFiles = false) {
  clearTimeout(timer);
  if (!sdk.isVisible()) return;
  const current = ++request;
  const target = pinned;
  const taskId = target ? null : sdk.getTaskId();
  picker.hidden = target !== null || taskId !== null;
  refresh.disabled = true;
  let source: Source | null = null;

  try {
    if (taskId) {
      if (!loaded) showNotice("Loading changes…");
      const { directories } = await sdk.api.call("tasks.workspace", { id: taskId });
      if (current !== request) return;
      chooseDirectory(taskId, directories);
    }
    if (target) showDirectories([], null);
    // A restored pane has a project before it has the list to show it in.
    if (!target && !taskId && (!selectedProjectId || !projectSelect.options.length)) {
      if (!loaded) showNotice("Loading projects…");
      const { projects } = await sdk.api.call("projects.list", {});
      if (current !== request) return;
      projectSelect.replaceChildren(
        new Option("Choose a project…", ""),
        ...projects.map((project) => new Option(project.name, project.id)),
      );
      if (!projects.some(({ id }) => id === selectedProjectId)) selectedProjectId = "";
      projectSelect.value = selectedProjectId;
    }
    source = target ? projectSource(target.projectId, target.directory) : currentSource();
    const next = JSON.stringify([source?.id, source?.directory, target?.compare]);
    if (loaded !== next) {
      loaded = next;
      compare = target?.compare ??
        carried ??
        (source && !taskId ? savedCompare : null) ??
        source?.start ?? { kind: "changes" };
      options = null;
      showComparison(compare, options, target);
      clearChanges(source ? "Loading changes…" : "");
    }
    carried = null;
    if (!source) {
      showNotice(projectSelect.options.length > 1 ? "" : "No projects available.");
      return;
    }
    const { directory, file } = source;
    if (!target) {
      const latest = await source.options();
      if (current !== request) return;
      options = latest;
      compare = keepComparison(compare, options);
      showComparison(compare, options);
    }
    const comparison = JSON.stringify(compare);
    // Never leave one comparison's files under another's name.
    if (comparison !== shown) clearChanges("Loading changes…");
    shown = comparison;
    const diff = await source.diff(compare);
    if (current !== request) return;
    const result = JSON.stringify(diff);
    if (result !== lastResult) {
      const compared = compare;
      view.showChanges(diff, directory, compared, emptyMessage(compared), (path) =>
        file(path, compared),
      );
      lastResult = result;
    }
    if (reloadFiles) await view.reloadFiles(() => current === request);
    if (current === request) showNotice("");
  } catch (error) {
    if (current === request)
      showNotice(error instanceof Error ? error.message : "Could not load Code Diff.", true);
  } finally {
    if (current === request) {
      refresh.disabled = false;
      if (!target && (taskId || source)) timer = setTimeout(() => void load(), 5_000);
    }
  }
}

/** Saves the project and comparison, so that this pane reopens on them. */
function saveChoice() {
  const data = selectedProjectId
    ? {
        kind: "project",
        projectId: selectedProjectId,
        ...(savedCompare && { compare: savedCompare }),
      }
    : null;
  // The shell reports a failed save itself.
  sdk.savePaneData(data).catch(() => {});
}

projectSelect.addEventListener("change", () => {
  selectedProjectId = projectSelect.value;
  savedCompare = null;
  saveChoice();
  void load();
});
directorySelect.addEventListener("change", () => {
  selectedDirectory = directorySelect.value || null;
  carried = compare.kind === "branches" ? compare : null;
  void load();
});
onCompare((choice) => {
  if (!options) return;
  if ("base" in choice) compare = { kind: "branches", ...choice };
  else if ("kind" in choice) compare = startComparison(choice.kind, options);
  else if ("commit" in choice) compare = { kind: "commit", commit: choice.commit };
  else
    compare =
      choice.branch === options.targetBranch
        ? { kind: "changes" }
        : { kind: "changes", branch: choice.branch };
  if (!sdk.getTaskId()) {
    savedCompare = compare;
    saveChoice();
  }
  showComparison(compare, options);
  void load();
});
refresh.addEventListener("click", () => void load(true));
// A project commit cannot receive comments on the workspace task's reply.
sdk.comments.onChange((comments) => {
  replyComments = comments;
  if (!pinned) view.setComments(comments);
});
sdk.onPaneData((data) => {
  view.setProjectFolder(
    data &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      data.kind === "task" &&
      typeof data.projectFolder === "string"
      ? data.projectFolder
      : null,
  );
  // Saved data arrives before the pane is shown. Later reports only repeat its own choices.
  const saved = visible ? null : savedChoice(data);
  if (saved) {
    selectedProjectId = saved.projectId;
    savedCompare = saved.compare;
  }
  const selection = pinnedCommits(data);
  if (JSON.stringify(pinned) === JSON.stringify(selection)) return;
  pinned = selection;
  view.setComments(pinned ? null : replyComments);
  if (visible) void load();
});
sdk.onVisibilityChange((shown) => {
  visible = shown;
  if (shown) void load();
  else {
    request++;
    clearTimeout(timer);
  }
});
