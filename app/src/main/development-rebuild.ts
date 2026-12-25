import { execFile } from "node:child_process";

interface RebuildOptions {
  isIdle: () => boolean;
  build: () => Promise<void>;
  restart: () => void;
  setBuilding: (building: boolean) => void;
}

/** Manual rebuilds require idle execution on both sides of the build. */
export function createDevelopmentRebuild(options: RebuildOptions) {
  let building = false;
  return async () => {
    if (building) return;
    if (!options.isIdle())
      throw new Error("Wait for running tasks to finish, then press Cmd/Ctrl+Shift+B again.");
    building = true;
    try {
      options.setBuilding(true);
      await options.build();
      if (!options.isIdle())
        throw new Error(
          "A task started during the build. Wait for it to finish, then press Cmd/Ctrl+Shift+B again.",
        );
      options.restart();
    } finally {
      building = false;
      options.setBuilding(false);
    }
  };
}

export function isDevelopmentRebuildShortcut(input: {
  type: string;
  code: string;
  meta: boolean;
  control: boolean;
  alt: boolean;
  shift: boolean;
  isAutoRepeat: boolean;
}): boolean {
  return (
    input.type === "keyDown" &&
    input.code === "KeyB" &&
    (input.meta || input.control) &&
    !input.alt &&
    input.shift &&
    !input.isAutoRepeat
  );
}

/** Use the same package build script as the terminal, including after relaunching Electron. */
export function buildDevelopmentApp(projectRoot: string): Promise<void> {
  const packageManager = process.env["npm_execpath"];
  // The package manager supplies its JS entry point when launching dev/start. Electron
  // can run it as Node, so rebuilding doesn't depend on a separately installed Node ABI.
  // It's npm's when the app was launched with npm, and npm only runs scripts through `run`.
  const executable = packageManager ? process.execPath : "pnpm";
  const args = packageManager ? [packageManager, "run", "build"] : ["run", "build"];
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        cwd: projectRoot,
        env: { ...process.env, ...(packageManager ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
        maxBuffer: 10 * 1024 * 1024,
        timeout: 5 * 60 * 1000,
      },
      (error, stdout, stderr) => {
        if (error) reject(new Error([error.message, stderr, stdout].filter(Boolean).join("\n\n")));
        else resolve();
      },
    );
  });
}
