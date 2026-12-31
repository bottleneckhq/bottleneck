import "./style.css";

import { formatBytes, formatDuration, formatPercent } from "./format";
import { groupRows, processRows, type Metrics, type Row, type SortKey } from "./groups";
import { addSample, historyLength, sampleAt, segments, type Sample } from "./history";

const sdk = window.bottleneckMod;
const root = document.getElementById("root")!;
const pollEvery = 2_000;
const maxRows = 200;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(className: string, text: string, onClick: () => void) {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}

/** Leaves unchanged text alone, so a selection in it survives an update. */
function setText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

let metrics: Metrics | null = null;
let samples: Sample[] = [];
let sort: SortKey = "cpu";
let grouped = true;
let changedView = false;
const expanded = new Set<string>();
const titles = new Map<string, string>();

// Toolbar and messages

const toolbar = element("div", "toolbar");
const summary = element("span", "summary");
const pause = button("pause", "Pause", () => {
  paused = !paused;
  pause.textContent = paused ? "Resume" : "Pause";
  showSummary();
  schedule(0);
});
toolbar.append(summary, pause);
const notice = element("p", "notice", "Reading performance…");
notice.setAttribute("role", "status");
const content = element("div", "content");
content.hidden = true;

function showNotice(message: string) {
  setText(notice, message);
  notice.hidden = !message;
}

function showError(error: unknown) {
  showNotice(error instanceof Error ? error.message : String(error));
}

function showSummary() {
  if (!metrics) return;
  const { cpu, uptimeSeconds } = metrics;
  const parts = [cpu.model, `Up ${formatDuration(uptimeSeconds)}`];
  if (paused) parts.push("Paused");
  setText(summary, parts.filter(Boolean).join(" · "));
}

// Charts

function chart(label: string, key: "cpu" | "memory") {
  const width = 300;
  const height = 100;
  const node = element("div", "chart");
  const graph = svg("svg", {
    viewBox: `0 0 ${width} ${height}`,
    preserveAspectRatio: "none",
    role: "img",
  });
  const lines = svg("g", {});
  const cursor = svg("line", { class: "cursor", y1: 0, y2: height });
  graph.append(
    svg("line", { class: "grid", x1: 0, x2: width, y1: height / 2, y2: height / 2 }),
    lines,
    cursor,
  );
  const readout = element("span", "readout");
  const axis = element("div", "axis");
  axis.append(element("span", "", "5 min ago"), readout, element("span", "", "Now"));
  node.append(element("span", "limit", "100%"), graph, axis);
  let position: number | null = null;

  const x = (sample: Sample) => width - ((samples.at(-1)!.at - sample.at) / historyLength) * width;
  const y = (sample: Sample) => height - (sample[key] / 100) * height;

  function hover() {
    const sample = position === null ? undefined : sampleAt(samples, position);
    cursor.style.display = sample ? "" : "none";
    if (!sample) return setText(readout, "");
    cursor.setAttribute("x1", String(x(sample)));
    cursor.setAttribute("x2", String(x(sample)));
    const time = new Date(sample.at).toLocaleTimeString();
    setText(readout, `${formatPercent(sample[key])} at ${time}`);
  }
  graph.addEventListener("pointermove", (event) => {
    const box = graph.getBoundingClientRect();
    position = (event.clientX - box.left) / box.width;
    hover();
  });
  graph.addEventListener("pointerleave", () => {
    position = null;
    hover();
  });

  return {
    node,
    update() {
      lines.replaceChildren(
        ...segments(samples).map((run) => {
          const points = run.map((sample) => `${x(sample).toFixed(2)},${y(sample).toFixed(2)}`);
          // A line needs two points, so a lone sample is drawn as a dot.
          if (points.length === 1) points.push(points[0]!);
          return svg("polyline", { class: "line", points: points.join(" ") });
        }),
      );
      const peak = Math.max(...samples.map((sample) => sample[key]));
      graph.setAttribute(
        "aria-label",
        `${label} over the last 5 minutes. Now ${formatPercent(samples.at(-1)![key])}, peak ${formatPercent(peak)}.`,
      );
      hover();
    },
  };
}

// Tiles

function tile(label: string) {
  const node = element("section", "tile");
  const value = element("strong", "value");
  const detail = element("span", "detail");
  node.append(element("h2", "", label), value, detail);
  return {
    node,
    /** A null value means this computer can't report it. */
    show(text: string | null, more = "") {
      node.hidden = text === null;
      setText(value, text ?? "");
      setText(detail, more);
    },
  };
}

const tiles = element("div", "tiles");
const cpuTile = tile("CPU");
const cpuChart = chart("CPU use", "cpu");
const cores = element("div", "cores");
cores.setAttribute("role", "img");
cpuTile.node.append(cpuChart.node, cores);
const memoryTile = tile("Memory");
const memoryChart = chart("Memory use", "memory");
const memoryFacts = element("span", "detail");
memoryTile.node.append(memoryChart.node, memoryFacts);
const gpuTile = tile("GPU");
const networkTile = tile("Network");
const diskTile = tile("Disk space");
const batteryTile = tile("Battery");
tiles.append(cpuTile.node, memoryTile.node);
const smallTiles = element("div", "tiles small");
smallTiles.append(gpuTile.node, networkTile.node, diskTile.node, batteryTile.node);

const pressures = { normal: "Normal", warning: "Warning", critical: "Critical" };

function showTiles({ cpu, memory, gpu, network, disk, battery }: Metrics) {
  const load = cpu.loadAverage.map((value) => value.toFixed(2)).join(", ");
  cpuTile.show(formatPercent(cpu.usagePercent), `Load ${load}`);
  while (cores.children.length > cpu.cores.length) cores.lastChild!.remove();
  while (cores.children.length < cpu.cores.length) {
    const core = element("span", "core");
    core.append(element("span", "fill"));
    cores.append(core);
  }
  cpu.cores.forEach((value, index) => {
    const core = cores.children[index] as HTMLElement;
    core.title = `Core ${index + 1}: ${formatPercent(value)}`;
    (core.firstChild as HTMLElement).style.height = `${value}%`;
  });
  cores.setAttribute("aria-label", `Use by core: ${cpu.cores.map(formatPercent).join(", ")}`);

  const bytes = (value: number) => formatBytes(value, 1024);
  memoryTile.show(
    formatPercent((memory.usedBytes / memory.totalBytes) * 100),
    `${bytes(memory.usedBytes)} of ${bytes(memory.totalBytes)}`,
  );
  const facts = [
    memory.pressure && `Pressure: ${pressures[memory.pressure]}`,
    memory.compressedBytes !== null && `Compressed ${bytes(memory.compressedBytes)}`,
    memory.swapUsedBytes !== null && `Swap ${bytes(memory.swapUsedBytes)}`,
  ];
  setText(memoryFacts, facts.filter(Boolean).join(" · "));
  memoryFacts.dataset["pressure"] = memory.pressure ?? "normal";

  gpuTile.show(gpu && formatPercent(gpu.usagePercent));
  networkTile.show(
    network && `↓ ${formatBytes(network.receivedPerSecond, 1000)}/s`,
    network ? `↑ ${formatBytes(network.sentPerSecond, 1000)}/s` : "",
  );
  diskTile.show(
    disk && formatBytes(disk.freeBytes, 1000),
    disk ? `free of ${formatBytes(disk.totalBytes, 1000)}` : "",
  );
  batteryTile.show(battery && `${battery.percent}%`, battery?.charging ? "Charging" : "");
}

// Processes

const processes = element("section", "processes");
const controls = element("div", "controls");
const filter = element("input", "filter");
filter.type = "search";
filter.placeholder = "Filter";
filter.setAttribute("aria-label", "Filter processes");
filter.addEventListener("input", showRows);
const views = element("div", "views");
views.setAttribute("role", "group");
views.setAttribute("aria-label", "View");
const groupedView = button("", "Grouped", () => changeView({ grouped: true }));
const processView = button("", "Processes", () => changeView({ grouped: false }));
views.append(groupedView, processView);
controls.append(element("h2", "", "What’s using it"), filter, views);

const table = element("table");
const headings = table.createTHead().insertRow();
const nameHeading = element("th", "", "Name");
nameHeading.scope = "col";
headings.append(nameHeading);
const sortHeadings = (["cpu", "memory"] as const).map((key) => {
  const cell = element("th", "number");
  cell.scope = "col";
  const label = key === "cpu" ? "CPU" : "Memory";
  const control = button("sort", label, () => changeView({ sort: key }));
  if (key === "cpu") control.title = "100% is one full core";
  cell.append(control);
  headings.append(cell);
  return { key, cell };
});
const body = table.createTBody();
const footnote = element("p", "footnote");
processes.append(controls, table, footnote);
content.append(tiles, smallTiles, processes);
root.append(toolbar, notice, content);

function changeView(change: { sort?: SortKey; grouped?: boolean }) {
  changedView = true;
  sort = change.sort ?? sort;
  grouped = change.grouped ?? grouped;
  showRows();
  sdk.storage.set("view", { sort, grouped }).catch(showError);
}

function createRow() {
  const node = element("tr");
  const nameCell = element("td", "name");
  const line = element("div", "line");
  const toggle = button("toggle", "", () => {
    const key = node.dataset["key"]!;
    if (!expanded.delete(key)) expanded.add(key);
    showRows();
  });
  const label = element("span", "label");
  const note = element("span", "note");
  const open = button("open", "Open task", () => {
    sdk.openTask(node.dataset["task"]!).catch(showError);
  });
  line.append(toggle, label, note, open);
  nameCell.append(line);
  const cpu = element("td", "number");
  const memory = element("td", "number");
  node.append(nameCell, cpu, memory);
  return { node, toggle, label, note, open, cpu, memory };
}
const rowNodes = new Map<string, ReturnType<typeof createRow>>();

function showRow(row: Row, kind: "group" | "process" | "child") {
  // The same process can be a row of its own or listed under a group.
  const key = `${kind}:${row.key}`;
  const view = rowNodes.get(key) ?? createRow();
  rowNodes.set(key, view);
  const { node, toggle, label, note, open, cpu, memory } = view;
  node.className = kind;
  node.dataset["key"] = row.key;
  node.dataset["task"] = row.taskId ?? "";
  const count = row.processes.length;
  toggle.hidden = kind !== "group";
  toggle.setAttribute("aria-expanded", String(expanded.has(row.key)));
  toggle.setAttribute("aria-label", `Processes in ${row.name}`);
  setText(label, row.name);
  label.title = row.name;
  setText(
    note,
    kind === "group" ? (count === 1 ? "1 process" : `${count} processes`) : row.key.slice(4),
  );
  if (kind !== "group") note.title = "Process ID";
  open.hidden = !row.taskId;
  setText(cpu, formatPercent(row.cpuPercent));
  setText(memory, formatBytes(row.memoryBytes, 1024));
  return { key, node };
}

function showRows() {
  groupedView.setAttribute("aria-pressed", String(grouped));
  processView.setAttribute("aria-pressed", String(!grouped));
  for (const { key, cell } of sortHeadings)
    cell.setAttribute("aria-sort", key === sort ? "descending" : "none");
  if (!metrics) return;
  const list = metrics.processes;
  table.hidden = !list;
  controls.hidden = !list;
  if (!list) {
    setText(footnote, "The list of processes isn’t available on this computer.");
    return;
  }
  const rows = grouped
    ? groupRows(list, titles, sort, filter.value)
    : processRows(list, sort, filter.value);
  // A task using little would otherwise be cut off below every idle system process.
  const listed = rows.filter(({ taskId }, index) => index < maxRows || taskId);
  const shown = listed.flatMap((row) => [
    showRow(row, grouped ? "group" : "process"),
    ...(grouped && expanded.has(row.key)
      ? processRows(row.processes, sort).map((process) => showRow(process, "child"))
      : []),
  ]);

  // Rows are moved rather than rebuilt, and moving one drops its focus.
  const focused = document.activeElement;
  const keys = new Set(shown.map(({ key }) => key));
  for (const [key, { node }] of rowNodes)
    if (!keys.has(key)) {
      node.remove();
      rowNodes.delete(key);
    }
  shown.forEach(({ node }, index) => {
    const current = body.rows[index];
    if (current !== node) body.insertBefore(node, current ?? null);
  });
  if (
    focused instanceof HTMLElement &&
    focused !== document.activeElement &&
    body.contains(focused)
  )
    focused.focus({ preventScroll: true });

  setText(
    footnote,
    rows.length === 0
      ? "Nothing matches the filter."
      : rows.length > listed.length
        ? `Showing ${listed.length} of ${rows.length}. Filter to find others. 100% CPU is one full core.`
        : "100% CPU is one full core.",
  );
}

// Reading

let visible = false;
let paused = false;
let reading = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let titlesFor = "";
let titlesAt = 0;

/** Reads task titles when the running tasks change, and now and then in case one is renamed. */
async function readTitles(next: Metrics) {
  const ids = new Set((next.processes ?? []).flatMap(({ taskId }) => taskId ?? []));
  const key = [...ids].sort().join();
  if (!key || (key === titlesFor && Date.now() - titlesAt < 30_000)) return;
  const { tasks } = await sdk.api.call("tasks.list", {});
  titlesFor = key;
  titlesAt = Date.now();
  titles.clear();
  for (const { id, title } of tasks) titles.set(id, title);
}

async function read() {
  if (reading) return;
  reading = true;
  try {
    const next = await sdk.api.call("system.metrics", {});
    let problem: unknown;
    // Without titles the numbers are still worth showing.
    await readTitles(next).catch((error: unknown) => (problem = error));
    metrics = next;
    samples = addSample(samples, {
      at: next.checkedAt,
      cpu: next.cpu.usagePercent,
      memory: Math.min(100, (next.memory.usedBytes / next.memory.totalBytes) * 100),
    });
    content.hidden = false;
    showNotice("");
    if (problem) showError(problem);
    showSummary();
    showTiles(next);
    cpuChart.update();
    memoryChart.update();
    showRows();
  } catch (error) {
    showError(error);
  } finally {
    reading = false;
    schedule(pollEvery);
  }
}

function schedule(after: number) {
  clearTimeout(timer);
  if (visible && !paused) timer = setTimeout(() => void read(), after);
}

sdk.storage
  .get("view")
  .then((saved) => {
    if (changedView || typeof saved !== "object" || saved === null) return;
    const view = saved as { sort?: unknown; grouped?: unknown };
    if (view.sort === "cpu" || view.sort === "memory") sort = view.sort;
    if (typeof view.grouped === "boolean") grouped = view.grouped;
    showRows();
  })
  .catch(showError);
showRows();
sdk.onVisibilityChange((next) => {
  visible = next;
  schedule(0);
});
