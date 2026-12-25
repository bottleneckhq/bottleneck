import type { ModPackage } from "../../../contract/mod/package.js";

/** A complete no-build example that also follows theme and visibility changes. */
export const exampleMod: ModPackage = {
  manifest: {
    id: "personal.task-count",
    name: "Task count",
    version: "0.1.0",
    modApiVersion: 1,
    apiVersion: 1,
    entry: "index.js",
    stylesheet: "style.css",
    page: { title: "Task count" },
    operations: ["tasks.list"],
  },
  script: `const sdk = window.bottleneckMod;
const root = document.getElementById("root");
const heading = document.createElement("h1");
heading.textContent = "My tasks";
const count = document.createElement("p");
const refresh = document.createElement("button");
refresh.textContent = "Refresh";
root.append(heading, count, refresh);

async function load() {
  refresh.disabled = true;
  try {
    const { tasks } = await sdk.api.call("tasks.list", {});
    count.textContent = tasks.length + " tasks in Bottleneck";
  } catch (error) {
    count.textContent = error.message;
  } finally {
    refresh.disabled = false;
  }
}

refresh.addEventListener("click", () => void load());
sdk.onVisibilityChange((visible) => {
  if (visible) void load();
});`,
  css: `* { box-sizing: border-box; }
body {
  margin: 0;
  padding: clamp(16px, 5vw, 48px);
  background: var(--bg);
  color: var(--text);
  font: var(--font-size) / 1.5 var(--font);
}
#root { max-width: 640px; margin: auto; }
h1 { font-family: var(--font-heading); }
p { color: var(--text-dim); }
button {
  padding: 8px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
}
button:hover { background: var(--hover); }
button:disabled { opacity: 0.5; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }`,
};
