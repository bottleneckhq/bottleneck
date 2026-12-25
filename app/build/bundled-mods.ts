import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build, type Plugin } from "vite";

import { bundledMods } from "../src/contract/mod/builtin.js";

const root = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));

/** The SDK is a browser-only IIFE, so framed mods run without app imports or a file origin. */
async function bundle(entry: string, outDir: string, name: string, minify: boolean) {
  await build({
    configFile: false,
    root,
    mode: process.env["NODE_ENV"] === "development" ? "development" : "production",
    logLevel: "warn",
    define: { "process.env.NODE_ENV": '"production"' },
    build: {
      minify,
      outDir,
      emptyOutDir: false,
      lib: {
        entry: join(root, entry),
        name,
        formats: ["iife"],
        fileName: () => "index.js",
        cssFileName: "style",
      },
      cssCodeSplit: false,
    },
  });
}

let pending: Promise<void> | undefined;
let requested = 0;
function buildMods(): Promise<void> {
  requested++;
  pending ??= (async () => {
    let revision;
    do {
      revision = requested;
      const output = join(root, "out/mods");
      await bundle(
        "src/renderer/mods/sdk/bootstrap.ts",
        join(output, ".sdk"),
        "BottleneckModSDK",
        true,
      );
      await writeFile(join(output, "sdk.js"), await readFile(join(output, ".sdk/index.js")));
      for (const { manifest, bundleEntry } of bundledMods) {
        const path = join(output, manifest.id);
        await mkdir(path, { recursive: true });
        // Copy mod hands users this output to customize, so keep its names and line breaks.
        await bundle(bundleEntry, path, "BottleneckBundledMod", false);
        await writeFile(join(path, "manifest.json"), JSON.stringify(manifest));
      }
      // The app reports an error for any mod folder it no longer ships, so drop old output.
      const shipped = new Set([".sdk", ...bundledMods.map(({ manifest }) => manifest.id)]);
      for (const entry of await readdir(output, { withFileTypes: true }))
        if (entry.isDirectory() && !shipped.has(entry.name))
          await rm(join(output, entry.name), { recursive: true, force: true });
    } while (revision !== requested);
  })().finally(() => {
    pending = undefined;
  });
  return pending;
}

export function bundledModsBuild(): Plugin {
  return { name: "bottleneck-bundled-mods", buildStart: buildMods };
}

/** Updating a bundled mod or the SDK refreshes its output, without restarting Electron. */
export function bundledModsDevelopment(): Plugin {
  return {
    name: "bottleneck-mod-development",
    configureServer(server) {
      const source = join(root, "src/renderer/mods");
      server.watcher.add(source);
      const changed = (path: string) => {
        if (!path.startsWith(`${source}/`)) return;
        void buildMods().catch((error: unknown) => server.config.logger.error(String(error)));
      };
      server.watcher.on("change", changed);
      server.watcher.on("add", changed);
      server.watcher.on("unlink", changed);
      server.httpServer?.once("close", () => {
        server.watcher.off("change", changed);
        server.watcher.off("add", changed);
        server.watcher.off("unlink", changed);
      });
    },
  };
}
