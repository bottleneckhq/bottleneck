import type { ModManifest } from "../../../contract/mod/index.js";
import { strokeIcon } from "../icon.js";

export const terminalMod = {
  manifest: {
    id: "bottleneck.terminal",
    name: "Terminal",
    version: "0.2.0",
    modApiVersion: 1,
    apiVersion: 1,
    entry: "index.js",
    stylesheet: "style.css",
    page: { title: "Terminal" },
    icon: strokeIcon(
      '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>',
    ),
    terminal: true,
    operations: ["tasks.get"],
  } satisfies ModManifest,
  bundleEntry: "src/renderer/mods/terminal/index.ts",
};
