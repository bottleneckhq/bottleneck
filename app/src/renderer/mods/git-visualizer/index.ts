import "./style.css";

import { GENERAL_PROJECT_ID } from "#schema";

import { readChoice, type PaneChoice } from "./choice";
import { layoutGraph } from "./graph";
import { pageSize, readHistory, type Commit, type HistoryView } from "./history";
import { keepListed, maxSelected, noSelection, select } from "./selection";

const sdk = window.bottleneckMod;
const root = document.getElementById("root")!;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const colors = [
  "--accent",
  "--status-pending-approval",
  "--status-done",
  "--status-needs-input",
  "--status-working",
];

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const toolbar = element("div", "toolbar");
const project = element("select", "project");
project.setAttribute("aria-label", "Project");
const directory = element("select", "directory");
directory.setAttribute("aria-label", "Repository");
directory.hidden = true;
const historyView = element("select", "history-view");
historyView.setAttribute("aria-label", "History view");
const views: Record<HistoryView, string> = {
  current: "Current branch",
  local: "Local branches",
  all: "All branches",
};
for (const [value, label] of Object.entries(views)) historyView.add(new Option(label, value));
historyView.value = "all";
const load = element("button", "load", "Load history");
load.type = "button";
load.title = "Reload the selected history view";
const notice = element("p", "notice", "Loading projects…");
notice.setAttribute("role", "status");
const timeline = element("div", "timeline");
timeline.setAttribute("role", "region");
timeline.setAttribute("aria-label", "Git commit history");
timeline.tabIndex = 0;
const table = element("table", "history");
const heading = table.createTHead().insertRow();
for (const name of ["Graph", "Commit", "Hash"]) {
  const cell = element("th", "", name);
  cell.scope = "col";
  heading.append(cell);
}
const body = table.createTBody();
const footer = element("footer", "footer");
const count = element("span", "count");
const older = element("button", "older", "Load older commits");
older.type = "button";
older.title = "Read the next page of the selected history view";
footer.append(count, older);
timeline.append(table);
toolbar.append(project, directory, historyView, load);
const refList = element("div", "ref-list");
refList.setAttribute("role", "tooltip");
refList.hidden = true;
root.append(toolbar, notice, timeline, footer, refList);

const supported = !/Windows/i.test(navigator.userAgent);
let commits: Commit[] = [];
let hasMore = false;
let catalogLoading = false;
let catalogLoaded = false;
let active: AbortController | null = null;
let diffRequest = 0;
let selection = noSelection;
/** The project, repository and view this pane last showed. */
let saved: PaneChoice = {};
/** The chosen extra directory of the project, or null for its project folder. */
let selectedDirectory: string | null = null;

function controls() {
  project.disabled = !catalogLoaded;
  historyView.disabled = !supported || !project.value;
  load.disabled = !supported || !project.value || active !== null;
  load.textContent = commits.length ? "Refresh" : "Load history";
  timeline.hidden = commits.length === 0;
  footer.hidden = timeline.hidden;
  older.hidden = !hasMore;
  older.disabled = active !== null;
  const selected = selection.ids.size > 1 ? ` · ${selection.ids.size} selected` : "";
  count.textContent = `${commits.length.toLocaleString()} ${commits.length === 1 ? "commit" : "commits"}${selected}`;
}

function showNotice(message: string) {
  notice.textContent = message;
  notice.hidden = !message;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}

function drawGraph(row: ReturnType<typeof layoutGraph>["rows"][number], width: number) {
  const graph = svg("svg", {
    width,
    height: 48,
    viewBox: `0 0 ${width} 48`,
    "aria-hidden": "true",
  });
  const x = (lane: number) => 12 + lane * 14;
  const paint = (color: number) => `var(${colors[color % colors.length]})`;
  function path(d: string, color: number) {
    graph.append(svg("path", { d, stroke: paint(color) }));
  }
  for (const line of row.through) path(`M${x(line.from)} 0 V48`, line.color);
  for (const edge of row.parents) {
    const start = x(edge.from);
    const end = x(edge.to);
    path(`M${start} 24 C${start} 35 ${end} 33 ${end} 48`, edge.color);
  }
  const center = x(row.lane);
  if (row.incoming) path(`M${center} 0 V24`, row.color);
  graph.append(
    svg("circle", {
      cx: center,
      cy: 24,
      r: row.parents.length > 1 ? 5 : 4,
      fill: paint(row.color),
    }),
  );
  return graph;
}

let refListTimer: number | undefined;

function hideRefList() {
  clearTimeout(refListTimer);
  refList.hidden = true;
}

/** Leaves time to move the pointer into the list, which scrolls when it is long. */
function hideRefListSoon() {
  clearTimeout(refListTimer);
  refListTimer = window.setTimeout(hideRefList, 150);
}

function showRefList(anchor: HTMLElement, names: string[]) {
  clearTimeout(refListTimer);
  refList.replaceChildren(...names.map((name) => element("div", "", name)));
  refList.hidden = false;
  refList.scrollTop = 0;
  const margin = 8;
  const gap = 4;
  const target = anchor.getBoundingClientRect();
  const below = window.innerHeight - target.bottom - gap - margin;
  const above = target.top - gap - margin;
  refList.style.maxHeight = "";
  const placeBelow = refList.offsetHeight <= below || below >= above;
  refList.style.maxHeight = `${Math.min(refList.offsetHeight, placeBelow ? below : above)}px`;
  const { width, height } = refList.getBoundingClientRect();
  refList.style.left = `${Math.max(margin, Math.min(target.left, window.innerWidth - width - margin))}px`;
  refList.style.top = `${placeBelow ? target.bottom + gap : target.top - gap - height}px`;
}

function showSelection() {
  for (const [index, { id }] of commits.entries()) {
    const row = body.rows[index]!;
    const selected = selection.ids.has(id);
    row.classList.toggle("selected", selected);
    row.querySelector(".subject")!.setAttribute("aria-pressed", String(selected));
  }
  controls();
}

function selectCommit(id: string, event: MouseEvent) {
  const history = commits.map((commit) => commit.id);
  const next = select(selection, history, id, {
    range: event.shiftKey,
    toggle: event.metaKey || event.ctrlKey,
  });
  if (next.ids.size > maxSelected) {
    showNotice(`Select up to ${maxSelected} commits at a time.`);
    return;
  }
  selection = next;
  showSelection();
  if (!active) showNotice("");
  const selected = history.filter((commit) => next.ids.has(commit));
  const request = ++diffRequest;
  void sdk
    .openPane("bottleneck.code-diff", {
      projectId: project.value,
      ...(selectedDirectory !== null && { directory: selectedDirectory }),
      ...(selected.length === 1
        ? { kind: "commit", commit: selected[0]! }
        : { kind: "commits", commits: selected }),
    })
    .catch((error: unknown) => {
      if (request === diffRequest)
        showNotice(error instanceof Error ? error.message : "Could not open Code Diff.");
    });
}

function renderHistory() {
  const { rows, width } = layoutGraph(commits, hasMore);
  const fragment = document.createDocumentFragment();
  for (const [index, commit] of commits.entries()) {
    const row = element("tr", "");
    const graph = row.insertCell();
    graph.className = "graph";
    graph.append(drawGraph(rows[index]!, Math.max(44, width * 14 + 10)));

    const message = row.insertCell();
    message.className = "message";
    const subject = element("button", "subject", commit.subject || "(No subject)");
    subject.type = "button";
    subject.title = subject.textContent;
    subject.setAttribute("aria-label", `Show changes for ${subject.textContent}`);
    row.addEventListener("click", (event) => selectCommit(commit.id, event));
    row.addEventListener("mousedown", (event) => {
      if (!event.shiftKey) return;
      // Shift+click would otherwise select the text between the rows.
      event.preventDefault();
      subject.focus({ preventScroll: true });
    });
    const details = element("div", "details");
    const date = Number.isFinite(commit.date.getTime()) ? dateFormat.format(commit.date) : "";
    const metadata = [commit.author, date].filter(Boolean).join(" · ");
    const author = element("span", "author", metadata);
    author.title = metadata;
    for (const name of commit.refs.slice(0, 2)) {
      const ref = element("span", "ref", name);
      ref.addEventListener("mouseenter", () => {
        if (ref.scrollWidth > ref.clientWidth) showRefList(ref, [name]);
      });
      ref.addEventListener("mouseleave", hideRefListSoon);
      details.append(ref);
    }
    if (commit.refs.length > 2) {
      const names = commit.refs.slice(2);
      const more = element("span", "ref more", `+${names.length}`);
      more.tabIndex = 0;
      more.setAttribute("role", "note");
      more.setAttribute("aria-label", `${names.length} more: ${names.join(", ")}`);
      more.addEventListener("mouseenter", () => showRefList(more, names));
      more.addEventListener("mouseleave", hideRefListSoon);
      more.addEventListener("focus", () => {
        // Focus can scroll the row into view, and scrolling hides the list. Open it after that.
        requestAnimationFrame(() => {
          if (document.activeElement === more) showRefList(more, names);
        });
      });
      more.addEventListener("blur", hideRefList);
      details.append(more);
    }
    details.append(author);
    message.append(subject, details);

    const hash = row.insertCell();
    hash.className = "hash";
    const code = element("code", "", commit.id.slice(0, 8));
    code.title = commit.id;
    hash.append(code);
    fragment.append(row);
  }
  hideRefList();
  body.replaceChildren(fragment);
  selection = keepListed(
    selection,
    commits.map(({ id }) => id),
  );
  showSelection();
}

async function loadProjects() {
  if (catalogLoaded || catalogLoading) return;
  catalogLoading = true;
  try {
    const { projects } = await sdk.api.call("projects.list", {});
    const available = projects.filter(({ id }) => id !== GENERAL_PROJECT_ID);
    const taskId = sdk.getTaskId();
    const taskProject = taskId
      ? await sdk.api.call("tasks.get", { id: taskId }).then(
          ({ task }) => task.projectId,
          () => "",
        )
      : "";
    project.replaceChildren(
      new Option("Choose a project…", ""),
      ...available.map(({ name, id }) => new Option(name, id)),
    );
    project.value =
      available.find(({ id }) => id === saved.projectId)?.id ??
      available.find(({ id }) => id === taskProject)?.id ??
      (available.length === 1 ? available[0]!.id : "");
    if (project.value === saved.projectId) selectedDirectory = saved.directory ?? null;
    catalogLoaded = true;
    showNotice(
      !supported
        ? "Git Visualizer needs a macOS or Linux project shell."
        : available.length === 0
          ? "Add a project with a Git repository to view its commit history."
          : "",
    );
  } catch (error) {
    showNotice(error instanceof Error ? error.message : "Could not load projects.");
  } finally {
    catalogLoading = false;
    controls();
  }
}

/** Offers the project's repositories, keeping the chosen one while the project has it. */
async function loadDirectories(projectId: string, signal: AbortSignal) {
  const { directories } = await sdk.api.call("projects.directories", { id: projectId });
  if (signal.aborted) return;
  directory.replaceChildren(
    ...directories.map((entry) => new Option(entry.name, entry.directory ?? "")),
  );
  if (!directories.some((entry) => entry.directory === selectedDirectory))
    selectedDirectory = directories[0]?.directory ?? null;
  directory.value = selectedDirectory ?? "";
  // One repository needs no choice, but say which it is when it isn't the project folder.
  directory.hidden = directories.length < 2 && selectedDirectory === null;
}

async function loadHistory(append: boolean) {
  if (!supported || !project.value || !sdk.isVisible() || active) return;
  const request = new AbortController();
  active = request;
  controls();
  showNotice(append ? "Loading older commits…" : "Loading Git history…");
  try {
    if (!append) {
      await loadDirectories(project.value, request.signal);
      if (request.signal.aborted) return;
    }
    const page = await readHistory(
      sdk.terminal,
      { projectId: project.value, directory: selectedDirectory },
      append ? commits.length : 0,
      historyView.value as HistoryView,
      request.signal,
    );
    if (request.signal.aborted) return;
    // Overlap one commit so a branch change between reads cannot silently shift a page.
    if (append && page.shift()?.id !== commits.at(-1)?.id)
      throw new Error("Git history changed. Refresh before loading older commits.");
    const next = page.slice(0, pageSize);
    commits = append ? [...commits, ...next] : next;
    hasMore = page.length > pageSize;
    const scroll = timeline.scrollTop;
    renderHistory();
    controls();
    timeline.scrollTop = append ? scroll : 0;
    showNotice(commits.length ? "" : "No commits in this view.");
  } catch (error) {
    if (!request.signal.aborted)
      showNotice(error instanceof Error ? error.message : "Could not load Git history.");
  } finally {
    if (active === request) {
      active = null;
      controls();
    }
  }
}

function cancelLoad() {
  if (!active) return;
  active.abort();
  active = null;
  showNotice("");
}

function changeHistory() {
  // The shell reports a failed save itself.
  sdk
    .savePaneData({
      projectId: project.value,
      ...(selectedDirectory !== null && { directory: selectedDirectory }),
      historyView: historyView.value,
    })
    .catch(() => {});
  diffRequest++;
  cancelLoad();
  commits = [];
  hasMore = false;
  selection = noSelection;
  hideRefList();
  body.replaceChildren();
  if (supported) showNotice("");
  controls();
  void loadHistory(false);
}
project.addEventListener("change", () => {
  selectedDirectory = null;
  directory.hidden = true;
  changeHistory();
});
directory.addEventListener("change", () => {
  selectedDirectory = directory.value || null;
  changeHistory();
});
historyView.addEventListener("change", changeHistory);
load.addEventListener("click", () => void loadHistory(false));
older.addEventListener("click", () => void loadHistory(true));
refList.addEventListener("mouseenter", () => clearTimeout(refListTimer));
refList.addEventListener("mouseleave", hideRefListSoon);
timeline.addEventListener("scroll", hideRefList);
window.addEventListener("resize", hideRefList);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") hideRefList();
});
controls();
sdk.onPaneData((data) => {
  // Saved data arrives before the first load. Later reports only repeat this pane's own choices.
  if (catalogLoaded || catalogLoading) return;
  saved = readChoice(data);
  if (saved.historyView) historyView.value = saved.historyView;
});
sdk.onVisibilityChange((visible) => {
  if (visible) {
    void loadProjects().then(() => loadHistory(false));
  } else {
    cancelLoad();
    hideRefList();
    controls();
  }
});
