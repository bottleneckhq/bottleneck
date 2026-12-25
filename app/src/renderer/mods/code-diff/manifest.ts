import type { ModManifest } from "../../../contract/mod/index.js";
import { strokeIcon } from "../icon.js";

export const codeDiffMod = {
  manifest: {
    id: "bottleneck.code-diff",
    name: "Code Diff",
    version: "0.1.0",
    modApiVersion: 1,
    apiVersion: 1,
    entry: "index.js",
    stylesheet: "style.css",
    page: { title: "Code Diff" },
    // Lucide's file-diff (ISC, https://lucide.dev).
    icon: strokeIcon(
      '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2zM9 10h6M12 13V7M9 17h6"/>',
    ),
    comments: true,
    operations: [
      "projects.list",
      "projects.diff",
      "projects.diffFile",
      "projects.diffOptions",
      "tasks.diff",
      "tasks.diffFile",
      "tasks.diffOptions",
      "tasks.workspace",
    ],
  } satisfies ModManifest,
  bundleEntry: "src/renderer/mods/code-diff/index.ts",
};
