import type { ModManifest } from "../../../contract/mod/index.js";
import { strokeIcon } from "../icon.js";

/** Where Notes keeps a task's note in its storage. Deleting the task deletes it. */
export const taskNoteKey = (taskId: string) => `task.${taskId}`;

export const notesMod = {
  manifest: {
    id: "bottleneck.notes",
    name: "Notes",
    version: "0.2.0",
    modApiVersion: 1,
    apiVersion: 1,
    entry: "index.js",
    stylesheet: "style.css",
    page: { title: "Notes" },
    // Lucide's notebook-pen (ISC, https://lucide.dev).
    icon: strokeIcon(
      '<path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4M2 6h4M2 10h4M2 14h4M2 18h4"/><path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/>',
    ),
    operations: ["settings.get", "settings.update"],
  } satisfies ModManifest,
  bundleEntry: "src/renderer/mods/notes/index.ts",
};
