import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import "./style.css";

const sdk = window.bottleneckMod;
const root = document.getElementById("root")!;
const status = document.createElement("div");
status.setAttribute("role", "status");
const viewport = document.createElement("div");
viewport.className = "terminal-viewport";
root.append(status, viewport);

const fontSize = 13;
const lineHeight = 1.15;
const measure = new OffscreenCanvas(1, 1).getContext("2d")!;
const terminal = new Terminal({
  cursorBlink: true,
  fontSize,
  lineHeight,
  scrollback: 2000,
});
let session: string | null = null;
let busy = false;
let timer: number | undefined;
let reading = false;
let opened = false;
let webgl = false;
let input = Promise.resolve();

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function showError(error: unknown) {
  status.textContent = errorText(error);
}

/** Enter starts the next shell; see `onData`. */
function ended(reason: string) {
  session = null;
  status.textContent = `${reason} Press Enter to start a new shell.`;
}

function syncTheme() {
  const style = getComputedStyle(viewport);
  const fontFamily = style.getPropertyValue("--mono").trim();
  const background = style.getPropertyValue("--terminal-bg").trim();
  const foreground = style.getPropertyValue("--terminal-text").trim();
  if (fontFamily && terminal.options.fontFamily !== fontFamily)
    terminal.options.fontFamily = fontFamily;
  terminal.options.theme = { background, foreground, cursor: foreground };
}

/**
 * Draws block and box characters to fill their cells. The DOM renderer takes them from the
 * font, which leaves gaps between rows. xterm keeps the DOM renderer when WebGL is unavailable.
 */
function useWebgl() {
  try {
    const addon = new WebglAddon();
    // Chromium drops the oldest context when too many terminals are open.
    addon.onContextLoss(() => {
      webgl = false;
      addon.dispose();
      fit();
    });
    terminal.loadAddon(addon);
    webgl = true;
  } catch (error) {
    console.warn("Terminal is using the DOM renderer.", error);
  }
}

function fit() {
  const area = viewport.getBoundingClientRect();
  if (!area.width || !area.height) return;
  // Match xterm's font measurement and renderer rounding, even while its rendering is paused.
  measure.font = `${fontSize}px ${terminal.options.fontFamily}`;
  const metrics = measure.measureText("W");
  const dpr = window.devicePixelRatio;
  const charHeight = Math.ceil(
    (metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) * dpr,
  );
  // WebGL cells are whole device pixels wide.
  const cellWidth = webgl ? Math.floor(metrics.width * dpr) / dpr : metrics.width;
  const cellHeight = Math.floor(charHeight * lineHeight) / dpr;
  if (!cellWidth || !cellHeight) return;
  const cols = Math.max(2, Math.min(500, Math.floor((area.width - 16) / cellWidth)));
  const rows = Math.max(1, Math.min(300, Math.floor(Math.floor(area.height) / cellHeight)));
  if (terminal.cols === cols && terminal.rows === rows) return;
  terminal.resize(cols, rows);
  if (session) void sdk.terminal.resize(session, cols, rows).catch(showError);
}

function scheduleRead(delay = 0) {
  window.clearTimeout(timer);
  if (sdk.isVisible() && session && !reading && !busy)
    timer = window.setTimeout(() => void readOutput(), delay);
}

async function readOutput() {
  const current = session;
  if (!current || !sdk.isVisible() || busy) return;
  reading = true;
  let delay = 60;
  try {
    const output = await sdk.terminal.read(current);
    if (session !== current) return;
    if (output.truncated) {
      terminal.reset();
      status.textContent = "Earlier output was dropped while the terminal was busy or hidden.";
    }
    if (output.data) {
      await new Promise<void>((resolve) => terminal.write(output.data, resolve));
      delay = 16;
    }
    if (session === current && output.exitCode !== null) {
      ended(`Shell exited (${output.exitCode}).`);
    }
  } catch (error) {
    if (session === current && !busy) {
      void sdk.terminal.close(current).catch(() => {});
      ended(errorText(error));
    }
  } finally {
    reading = false;
    scheduleRead(delay);
  }
}

async function open() {
  if (busy || session) return;
  busy = true;
  status.textContent = "";
  try {
    if (!opened) {
      syncTheme();
      terminal.open(viewport);
      opened = true;
      useWebgl();
    }
    terminal.reset();
    const taskId = sdk.getTaskId();
    const projectId = taskId
      ? (await sdk.api.call("tasks.get", { id: taskId })).task.projectId
      : undefined;
    fit();
    const { cols, rows } = terminal;
    session = await sdk.terminal.open({ ...(projectId ? { projectId } : {}), cols, rows });
    if (terminal.cols !== cols || terminal.rows !== rows)
      await sdk.terminal.resize(session, terminal.cols, terminal.rows);
  } catch (error) {
    if (session) showError(error);
    else ended(errorText(error));
  } finally {
    busy = false;
    // Focus after a failure too, so Enter can retry.
    if (sdk.isVisible()) terminal.focus();
    scheduleRead();
  }
}

terminal.onData((data) => {
  if (!session && data === "\r") void open();
  if (!session || busy) return;
  const current = session;
  input = input
    .then(async () => {
      // Serialize large pastes with later keystrokes and keep surrogate pairs intact.
      for (let start = 0; start < data.length;) {
        if (current !== session || busy) return;
        let end = Math.min(start + 65_536, data.length);
        if (end < data.length && /[\uD800-\uDBFF]/.test(data.charAt(end - 1))) end--;
        await sdk.terminal.write(current, data.slice(start, end));
        start = end;
      }
    })
    .catch((error: unknown) => {
      if (current === session) showError(error);
    });
});
const resize = new ResizeObserver(() => {
  if (opened && sdk.isVisible()) fit();
});
resize.observe(viewport);
/** Cell width depends on the display's scale, which can change without resizing the viewport. */
function watchScale() {
  window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener(
    "change",
    () => {
      if (opened && sdk.isVisible()) fit();
      watchScale();
    },
    { once: true },
  );
}
watchScale();
const theme = new MutationObserver(() => {
  if (opened && sdk.isVisible()) {
    syncTheme();
    fit();
  }
});
theme.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["style", "data-scheme"],
});
sdk.onVisibilityChange((visible) => {
  if (visible) {
    if (opened) {
      syncTheme();
      fit();
      if (session) terminal.focus();
    }
    if (!session) void open();
  }
  scheduleRead();
});
