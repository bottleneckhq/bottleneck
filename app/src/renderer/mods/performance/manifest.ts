import type { ModManifest } from "../../../contract/mod/index.js";
import { strokeIcon } from "../icon.js";

export const performanceMod = {
  manifest: {
    id: "bottleneck.performance",
    name: "Performance",
    version: "0.1.0",
    modApiVersion: 1,
    apiVersion: 1,
    entry: "index.js",
    stylesheet: "style.css",
    page: { title: "Performance" },
    // Lucide's activity (ISC, https://lucide.dev).
    icon: strokeIcon(
      '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
    ),
    operations: ["system.metrics", "tasks.list", "settings.get", "settings.update"],
  } satisfies ModManifest,
  bundleEntry: "src/renderer/mods/performance/index.ts",
};
