import type { ModManifest } from "../../../contract/mod/index.js";
import { strokeIcon } from "../icon.js";

export const gitVisualizerMod = {
  manifest: {
    id: "bottleneck.git-visualizer",
    name: "Git Visualizer",
    version: "0.1.0",
    modApiVersion: 1,
    apiVersion: 1,
    entry: "index.js",
    stylesheet: "style.css",
    page: { title: "Git Visualizer" },
    // Lucide's git-graph (ISC, https://lucide.dev).
    icon: strokeIcon(
      '<circle cx="5" cy="6" r="3"/><path d="M5 9v6"/><circle cx="5" cy="18" r="3"/><path d="M12 3v18"/><circle cx="19" cy="6" r="3"/><path d="M16 15.7A9 9 0 0 0 19 9"/>',
    ),
    terminal: true,
    operations: ["projects.list", "projects.directories", "tasks.get"],
  } satisfies ModManifest,
  bundleEntry: "src/renderer/mods/git-visualizer/index.ts",
};
