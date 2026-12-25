import { chmodSync, existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import { bundledModsBuild, bundledModsDevelopment } from "./build/bundled-mods.js";
import { modBootstrapHash } from "./src/renderer/src/mods/document.js";

// Electron's `app.getVersion()` reads the same field, so the renderer shows the same version.
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// node-pty 1.1.0 publishes these binaries without execute permission (microsoft/node-pty#850).
if (process.platform === "darwin") {
  const ptyRoot = dirname(createRequire(import.meta.url).resolve("node-pty/package.json"));
  for (const arch of ["arm64", "x64"]) {
    const helper = join(ptyRoot, "prebuilds", `darwin-${arch}`, "spawn-helper");
    if (existsSync(helper)) {
      const mode = statSync(helper).mode & 0o777;
      if ((mode & 0o111) !== 0o111) chmodSync(helper, mode | 0o111);
    }
  }
}

export default defineConfig(({ command }) => ({
  // Backend changes are applied with Cmd+Shift+B once tasks finish.
  main: { plugins: [bundledModsBuild()] },
  preload: {
    build: {
      // Sandboxed preload scripts must be CommonJS.
      rollupOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } },
    },
  },
  renderer: {
    define: { __APP_VERSION__: JSON.stringify(version) },
    plugins: [
      react(),
      bundledModsDevelopment(),
      {
        name: "bottleneck-dev-csp",
        // Production allows only the fixed frame bootstrap inline. Mod bundles
        // run from Blob URLs created inside their sandboxed frame.
        transformIndexHtml: (html) =>
          command === "serve"
            ? html.replace("script-src 'self'", "script-src 'self' blob: 'unsafe-inline'")
            : html.replace(
                "script-src 'self'",
                `script-src 'self' blob: 'sha256-${modBootstrapHash}'`,
              ),
      },
    ],
  },
}));
