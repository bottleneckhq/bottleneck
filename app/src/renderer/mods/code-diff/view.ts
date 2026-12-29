import type { DiffComparison, TaskDiff } from "#api";

import type { ModClient } from "../sdk/index";
import { availableKinds, comparisonLabels, type ComparisonKind, type DiffOptions } from "./compare";
import { mountComments, type CommentableFile, type LineRow } from "./comments";
import { element, textButton } from "./dom";
import { mountFind, type FindableFile } from "./find";
import { parsePatch, splitPatch, unchangedLines, type Gap, type PatchLine } from "./patch";

/** The line each row shows, and the lines each gap hides now. */
const lineOf = new WeakMap<Element, PatchLine>();
const hiddenBy = new WeakMap<Element, () => { start: number; count: number | null }>();

function renderLine(line: PatchLine) {
  if (line.sign === undefined) return element("div", line.kind, line.text);
  const row = element("div", `line ${line.kind}`);
  row.append(
    element("span", "number", line.before),
    element("span", "number", line.after),
    element("span", "sign", line.sign),
    element("span", "code", line.text),
  );
  lineOf.set(row, line);
  return row;
}

/** Every line of a file, and its unchanged ones by their number in the new version. */
type LoadLines = () => Promise<{ all: PatchLine[]; unchanged: Map<number, PatchLine> }>;

/** How many lines one click reveals. */
const step = 20;

/** A row standing in for hidden lines, with buttons that replace it with them. */
function renderGap(gap: Gap, load: LoadLines, onReveal: () => void) {
  const row = element("div", "gap");
  const controls = element("div", "gap-controls");
  row.append(controls);
  let { start, count, scope } = gap;
  hiddenBy.set(row, () => ({ start, count }));

  async function reveal(from: "top" | "bottom", amount: number) {
    const buttons = controls.querySelectorAll("button");
    for (const button of buttons) button.disabled = true;
    try {
      const { unchanged: lines } = await load();
      count ??= Math.max(0, ...lines.keys()) - start + 1;
      const shown = Math.min(amount, count);
      const first = from === "top" ? start : start + count - shown;
      const rows = Array.from({ length: shown }, (_, index) =>
        renderLine(lines.get(first + index)!),
      );
      if (from === "top") {
        row.before(...rows);
        start += shown;
      } else {
        row.after(...rows);
        // It described the block these lines now separate from the gap.
        scope = "";
      }
      count -= shown;
      if (count > 0) {
        showControls();
        onReveal();
        return;
      }
      // The button that had focus is going away with the row.
      const patch = row.closest<HTMLElement>(".patch");
      row.remove();
      patch?.focus({ preventScroll: true });
      onReveal();
    } catch (error) {
      showControls(error instanceof Error ? error.message : "Could not load more lines.");
    }
  }

  function showControls(error = "") {
    const hadFocus = controls.contains(document.activeElement);
    const button = (text: string, label: string, from: "top" | "bottom", amount: number) => {
      const node = element("button", "", text);
      node.type = "button";
      node.title = label;
      node.setAttribute("aria-label", label);
      node.addEventListener("click", () => void reveal(from, amount));
      return node;
    };
    const buttons: HTMLElement[] = [];
    if (count === null || count > step) {
      if (gap.position !== "start")
        buttons.push(button(`↓ ${step}`, `Show ${step} more lines below`, "top", step));
      if (gap.position !== "end")
        buttons.push(button(`↑ ${step}`, `Show ${step} more lines above`, "bottom", step));
    }
    const all = count === null ? "Show the rest" : `Show ${count} unchanged`;
    buttons.push(
      button(
        all,
        "Show all hidden lines here",
        gap.position === "start" ? "bottom" : "top",
        Infinity,
      ),
    );
    const message = element("span", "gap-error", error);
    message.setAttribute("role", "alert");
    controls.replaceChildren(...buttons, element("span", "gap-scope", scope), message);
    if (hadFocus) buttons[0]!.focus({ preventScroll: true });
  }
  showControls();
  return row;
}

function renderPatch(lines: PatchLine[], load: LoadLines, onReveal: () => void, complete = false) {
  const patch = element("div", "patch");
  patch.tabIndex = 0;
  patch.setAttribute("role", "region");
  patch.setAttribute("aria-label", "Unified diff");
  const grid = element("div", "patch-grid");
  for (const part of complete ? lines : splitPatch(lines))
    grid.append("position" in part ? renderGap(part, load, onReveal) : renderLine(part));
  patch.append(grid);
  return patch;
}

type Changes = Pick<TaskDiff, "files" | "truncated">;
type DiffFile = Changes["files"][number];
export type LoadFile = (path: string) => Promise<DiffFile | null>;

/** Full-file reads have a byte limit. Also cap how many rows one file can add to the pane. */
const maxDisplayLines = 20_000;

interface FileView extends CommentableFile, FindableFile {
  reload: (() => Promise<void>) | undefined;
}

/** `onLines` reports that more of the file's lines are known or on screen. */
function renderFile(
  file: DiffFile,
  open: boolean,
  loadFile: LoadFile,
  onLines: () => void,
): FileView {
  const details = element("details", "file");
  details.open = open;
  const summary = element("summary", "");
  const name = element(
    "span",
    "file-name",
    file.previousPath ? `${file.previousPath} → ${file.path}` : file.path,
  );
  let lines = file.patch === null ? [] : parsePatch(file.patch);
  function showCounts() {
    let additions = 0;
    let deletions = 0;
    for (const line of lines) {
      if (line.kind === "added") additions++;
      if (line.kind === "removed") deletions++;
    }
    summary.replaceChildren(name);
    if (additions || deletions) {
      summary.append(
        element("span", "file-count additions", `+${additions}`),
        element("span", "file-count deletions", `−${deletions}`),
      );
    }
  }
  showCounts();
  details.append(summary);
  let loading: ReturnType<LoadLines> | undefined;
  /** Reads the whole file once, the first time any of its gaps is expanded. */
  function load() {
    loading ??= loadFile(file.path).then((full) => {
      if (full && full.patch === null) throw new Error("This file is too large to expand.");
      const parsed = full?.patch ? parsePatch(full.patch) : [];
      const unchanged = unchangedLines(lines, parsed);
      if (!parsed.length || !unchanged)
        throw new Error("This file just changed. Try again once it refreshes.");
      return { all: parsed.filter(({ sign }) => sign !== undefined), unchanged };
    });
    loading.catch(() => (loading = undefined));
    return loading;
  }
  let grid: Element | null = null;
  let all: PatchLine[] | null | undefined;
  let asked = false;
  let reload: (() => Promise<void>) | undefined;

  function patchNode(complete = false) {
    const patch = renderPatch(lines, load, onLines, complete);
    grid = patch.firstElementChild;
    return patch;
  }

  function missingPreview() {
    const controls = element("div", "notice preview-actions");
    const status = element("span", "");
    status.setAttribute("role", "status");
    let loaded: string | null = null;
    const button = textButton("Load diff", () => {
      reload = read;
      void read();
    });
    controls.append(button, status);

    async function read() {
      if (button.disabled) return;
      const focused = document.activeElement === button;
      button.disabled = true;
      status.textContent = "Loading diff…";
      try {
        const full = await loadFile(file.path);
        if (!details.isConnected) return;
        if (!full || full.previousPath !== file.previousPath)
          throw new Error("The comparison changed. Refresh Code Diff.");
        const { patch } = full;
        if (patch === null || patch.split("\n", maxDisplayLines + 1).length > maxDisplayLines)
          throw new Error("This file’s diff exceeds the display limit.");
        if (!patch) throw new Error("This change contains no text edits.");
        if (patch === loaded) return;

        lines = parsePatch(patch);
        all = lines.filter(({ sign }) => sign !== undefined);
        asked = true;
        loaded = patch;
        const node = patchNode(true);
        details.lastElementChild!.replaceWith(node);
        showCounts();
        if (focused && details.open && document.activeElement === document.body)
          node.focus({ preventScroll: true });
        onLines();
      } catch (error) {
        if (loaded !== null) {
          loaded = null;
          grid = null;
          lines = [];
          all = null;
          details.lastElementChild!.replaceWith(controls);
          showCounts();
          onLines();
        }
        status.textContent = error instanceof Error ? error.message : "Could not load this diff.";
      } finally {
        button.disabled = false;
      }
    }

    return controls;
  }

  function render() {
    if (details.childNodes.length > 1) return;
    if (lines.length) details.append(patchNode());
    else if (file.patch === null) details.append(missingPreview());
    else details.append(element("p", "notice", "This change contains no text edits."));
  }
  // Find can render a file's lines before it is first expanded.
  let expanded = open;
  details.addEventListener("toggle", () => {
    if (!details.open || expanded) return;
    expanded = true;
    render();
    onLines();
  });
  if (open) render();

  return {
    node: details,
    render,
    path: file.path,
    get hasText() {
      return lines.length > 0;
    },
    get reload() {
      return reload;
    },
    rows: () =>
      grid &&
      Array.from(grid.children).flatMap((row): (LineRow | null)[] => {
        const line = lineOf.get(row);
        if (line) return [{ element: row as HTMLElement, line }];
        return row.matches(".gap, .hunk") ? [null] : [];
      }),
    allLines() {
      if (!asked) {
        asked = true;
        void load()
          .then(
            (loaded) => (all = loaded.all),
            () => (all = null),
          )
          .then(onLines);
      }
      return all;
    },
    gapAt(number) {
      const gaps = Array.from(grid?.querySelectorAll<HTMLElement>(".gap") ?? []);
      const found = gaps.find((gap) => {
        const { start, count } = hiddenBy.get(gap)!();
        return number >= start && (count === null || number < start + count);
      });
      return found ?? null;
    },
  };
}

function menu(className: string, label: string) {
  const select = element("select", className);
  select.setAttribute("aria-label", label);
  return select;
}

function iconButton() {
  const button = element("button", "icon-button");
  button.type = "button";
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(namespace, "path");
  svg.append(path);
  button.append(svg);

  function setIcon(label: string, drawing: string) {
    button.title = label;
    button.setAttribute("aria-label", label);
    path.setAttribute("d", drawing);
  }
  return { button, setIcon };
}

export function mountCodeDiff(
  root: HTMLElement,
  store: Pick<ModClient["comments"], "add" | "update" | "remove">,
) {
  const toolbar = element("header", "toolbar");
  const heading = element("h1", "", "Code Diff");
  const directorySelect = menu("menu directory", "Directory");
  directorySelect.hidden = true;
  const comparison = element("div", "comparison");
  const kindSelect = menu("menu kind", "What to compare");
  const branch = element("span", "branch");
  const arrow = element("span", "arrow", "→");
  const branchSelect = menu("menu", "Compare with branch");
  const branches = element("div", "branches");
  branches.append(branch, arrow, branchSelect);
  const commitSelect = menu("menu", "Commit");
  const baseSelect = menu("menu", "Base branch");
  const compareSelect = menu("menu", "Compare branch");
  const swap = iconButton();
  // Lucide's arrow-left-right (ISC, https://lucide.dev).
  swap.setIcon("Swap branches", "M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4");
  const pair = element("div", "pair");
  pair.append(
    element("span", "branch-label", "Compare"),
    compareSelect,
    element("span", "arrow", "→"),
    element("span", "branch-label", "Base"),
    baseSelect,
    swap.button,
  );
  pair.hidden = true;
  comparison.append(kindSelect, branches, commitSelect);
  comparison.hidden = true;
  const actions = element("div", "toolbar-actions");
  const refresh = iconButton();
  // Match the shell's RefreshIcon while keeping the mod self-contained.
  refresh.setIcon(
    "Refresh",
    "M20 11a8 8 0 0 0-14.3-4L3 10M3 4v6h6 M4 13a8 8 0 0 0 14.3 4l2.7-3M21 20v-6h-6",
  );
  const toggleAll = iconButton();
  actions.append(refresh.button, toggleAll.button);
  toolbar.append(heading, directorySelect, comparison, actions, pair);
  const picker = element("label", "project-picker");
  picker.hidden = true;
  const projectSelect = element("select", "");
  picker.append(element("span", "", "Project"), projectSelect);
  const notice = element("p", "notice");
  notice.hidden = true;
  const files = element("div", "files");
  const find = mountFind(files, () => Array.from(shownFiles.values(), ({ view }) => view));
  root.append(toolbar, find.bar, picker, notice, files);

  function showNotice(text: string, error = false) {
    notice.setAttribute("role", error ? "alert" : "status");
    notice.textContent = text;
    notice.hidden = !text;
  }

  let projectFolder = "Project folder";
  function setProjectFolder(name: string | null) {
    projectFolder = name || "Project folder";
    const option = directorySelect.querySelector<HTMLOptionElement>('option[value=""]');
    if (option) option.text = projectFolder;
    if (directorySelect.value === "") directorySelect.title = option?.text ?? "";
  }

  let shownDirectories = "";
  /** Offers the task's directories when it has several. Null is the project folder. */
  function showDirectories(directories: (string | null)[], selected: string | null) {
    const next = JSON.stringify([directories, selected]);
    if (next === shownDirectories) return;
    shownDirectories = next;
    directorySelect.hidden = directories.length < 2;
    directorySelect.replaceChildren(
      ...directories.map((name) => new Option(name ?? projectFolder, name ?? "")),
    );
    directorySelect.value = selected ?? "";
    directorySelect.title = directorySelect.selectedOptions[0]?.text ?? "";
  }

  let shownComparison = "";
  /** Shows what is being compared, or the mod's name before anything is loaded. */
  function showComparison(
    compare: DiffComparison,
    options: DiffOptions | null,
    pinned: { directory: string | null } | null = null,
  ) {
    // Rebuilding a menu closes it, so leave it alone while a refresh finds nothing new.
    const next = JSON.stringify([compare, options, pinned]);
    if (next === shownComparison) return;
    shownComparison = next;
    heading.hidden = options !== null || !directorySelect.hidden;
    heading.textContent = "Code Diff";
    heading.title = "";
    if (pinned && compare.kind === "commit") {
      heading.textContent = `Commit ${compare.commit.slice(0, 8)}`;
      heading.title = compare.commit;
    } else if (pinned && compare.kind === "commits") {
      heading.textContent = `${compare.commits.length} commits`;
      heading.title = compare.commits.join("\n");
    }
    if (pinned?.directory) heading.textContent += ` in ${pinned.directory}`;
    comparison.hidden = options === null;
    pair.hidden = options === null || compare.kind !== "branches";
    if (!options) return;

    kindSelect.replaceChildren(
      ...availableKinds(options).map((kind) => new Option(comparisonLabels[kind], kind)),
    );
    kindSelect.value = compare.kind;

    const target = options.targetBranch;
    const base = compare.kind === "changes" ? (compare.branch ?? target) : null;
    branches.hidden = base === null;
    // The project folder's uncommitted changes are on the branch they are compared with.
    branch.hidden = arrow.hidden =
      base === null || options.branch === null || options.branch === base;
    branch.textContent = branch.title = options.branch ?? "";
    branchSelect.replaceChildren(
      ...(target === null ? [] : [new Option(target, target)]),
      // Without a branch of its own, there is nothing to compare with the others.
      ...(options.branch === null ? [] : options.branches)
        .filter((name) => name !== target)
        .map((name) => new Option(name, name)),
    );
    branchSelect.value = branchSelect.title = base ?? "";

    if (compare.kind === "branches") {
      for (const [select, name] of [
        [baseSelect, compare.base],
        [compareSelect, compare.compare],
      ] as const) {
        select.replaceChildren(...options.branches.map((name) => new Option(name, name)));
        select.value = select.title = name;
      }
    }

    commitSelect.hidden = compare.kind !== "commit";
    commitSelect.replaceChildren(
      ...options.commits.map(
        ({ commit, message }) => new Option(`${commit.slice(0, 7)} ${message}`, commit),
      ),
    );
    if (compare.kind === "commit") commitSelect.value = compare.commit;
    commitSelect.title = commitSelect.selectedOptions[0]?.text ?? "";
  }

  function onCompare(
    change: (
      choice:
        | { kind: ComparisonKind }
        | { branch: string }
        | { commit: string }
        | { base: string; compare: string },
    ) => void,
  ) {
    kindSelect.addEventListener("change", () =>
      change({ kind: kindSelect.value as ComparisonKind }),
    );
    branchSelect.addEventListener("change", () => change({ branch: branchSelect.value }));
    commitSelect.addEventListener("change", () => change({ commit: commitSelect.value }));
    swap.button.addEventListener("click", () =>
      change({ base: compareSelect.value, compare: baseSelect.value }),
    );
    for (const select of [baseSelect, compareSelect])
      select.addEventListener("change", () =>
        change({ base: baseSelect.value, compare: compareSelect.value }),
      );
  }

  let shownFiles = new Map<string, { content: string; view: FileView }>();
  const comments = mountComments(
    files,
    store,
    (row) => {
      const node = row.closest(".file");
      for (const { view } of shownFiles.values()) if (view.node === node) return view;
      return undefined;
    },
    (message) => showNotice(message, true),
  );
  function updateToggleAll() {
    toggleAll.button.disabled = shownFiles.size === 0;
    if (shownFiles.size === 0 || files.querySelector(".file[open]")) {
      toggleAll.setIcon("Collapse all", "m7 5 5 5 5-5 M7 19l5-5 5 5");
    } else {
      toggleAll.setIcon("Expand all", "m7 9 5-5 5 5 M7 15l5 5 5-5");
    }
  }
  // Native details toggle events are visible in the capture phase.
  files.addEventListener("toggle", updateToggleAll, true);
  toggleAll.button.addEventListener("click", () => {
    const open = !files.querySelector(".file[open]");
    for (const { view } of shownFiles.values()) view.node.open = open;
    updateToggleAll();
  });
  updateToggleAll();

  function clearChanges() {
    shownFiles = new Map();
    comments.clearDiff();
    files.replaceChildren();
    find.refresh();
    updateToggleAll();
  }

  async function reloadFiles(isCurrent: () => boolean) {
    for (const { view } of shownFiles.values()) {
      if (!isCurrent()) return;
      if (view.reload) await view.reload();
    }
  }

  function showChanges(
    diff: Changes,
    directory: string | null,
    compare: DiffComparison,
    emptyMessage: string,
    loadFile: LoadFile,
  ) {
    const prior = shownFiles;
    shownFiles = new Map(
      diff.files.map((file) => {
        const content = JSON.stringify(file);
        const shown = prior.get(file.path);
        // Keep an unchanged file as it is, with the lines already expanded in it.
        const view =
          shown?.content === content
            ? shown.view
            : renderFile(file, shown?.view.node.open ?? true, loadFile, () => {
                // A file replaced since then no longer places comments.
                if (shownFiles.get(file.path)?.view !== view) return;
                comments.layout(true);
                find.refresh();
              });
        return [file.path, { content, view }];
      }),
    );
    const views = Array.from(shownFiles, ([path, { view }]) => [path, view] as const);
    comments.keepFocus(() => {
      files.replaceChildren(comments.outdated, ...views.map(([, { node }]) => node));
      comments.setDiff(directory, compare, new Map(views));
    });
    find.refresh();
    updateToggleAll();
    if (diff.truncated) {
      const message = element("p", "notice", "Some changes exceed the preview limit.");
      message.setAttribute("role", "status");
      files.append(message);
    } else if (!diff.files.length) {
      const message = element("p", "notice", emptyMessage);
      message.setAttribute("role", "status");
      files.append(message);
    }
  }

  return {
    refresh: refresh.button,
    picker,
    projectSelect,
    directorySelect,
    showDirectories,
    setProjectFolder,
    onCompare,
    showComparison,
    showChanges,
    clearChanges,
    reloadFiles,
    showNotice,
    setComments: comments.setComments,
  };
}
