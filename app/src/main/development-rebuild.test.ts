import { execFile } from "node:child_process";

import { afterEach, expect, test, vi } from "vitest";

import {
  buildDevelopmentApp,
  createDevelopmentRebuild,
  isDevelopmentRebuildShortcut,
} from "./development-rebuild.js";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function setup() {
  const isIdle = vi.fn(() => true);
  const build = vi.fn(async () => {});
  const restart = vi.fn();
  const setBuilding = vi.fn();
  return {
    isIdle,
    build,
    restart,
    setBuilding,
    request: createDevelopmentRebuild({ isIdle, build, restart, setBuilding }),
  };
}

test("only an explicit request builds and restarts an idle app", async () => {
  const f = setup();
  expect(f.build).not.toHaveBeenCalled();
  await f.request();
  expect(f.build).toHaveBeenCalledOnce();
  expect(f.isIdle).toHaveBeenCalledTimes(2);
  expect(f.restart).toHaveBeenCalledOnce();
  expect(f.setBuilding.mock.calls).toEqual([[true], [false]]);
});

test("active work prevents building without scheduling a later restart", async () => {
  const f = setup();
  f.isIdle.mockReturnValue(false);
  await expect(f.request()).rejects.toThrow("Wait for running tasks");
  expect(f.build).not.toHaveBeenCalled();
  expect(f.setBuilding).not.toHaveBeenCalled();
  f.isIdle.mockReturnValue(true);
  await Promise.resolve();
  expect(f.restart).not.toHaveBeenCalled();
  await f.request();
  expect(f.restart).toHaveBeenCalledOnce();
});

test("a task starting during the build prevents relaunch", async () => {
  const f = setup();
  f.build.mockImplementation(async () => {
    f.isIdle.mockReturnValue(false);
  });
  await expect(f.request()).rejects.toThrow("A task started during the build");
  expect(f.restart).not.toHaveBeenCalled();
  expect(f.setBuilding.mock.calls).toEqual([[true], [false]]);
});

test("build failures keep the app running and allow retrying Cmd+Shift+B", async () => {
  const f = setup();
  f.build.mockRejectedValueOnce(new Error("Compilation failed"));
  await expect(f.request()).rejects.toThrow("Compilation failed");
  expect(f.restart).not.toHaveBeenCalled();
  expect(f.setBuilding.mock.calls).toEqual([[true], [false]]);
  await f.request();
  expect(f.restart).toHaveBeenCalledOnce();
});

test("repeated presses during a build never launch overlapping builds or restarts", async () => {
  const f = setup();
  let complete!: () => void;
  f.build.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
  );
  const pending = f.request();
  await f.request();
  expect(f.build).toHaveBeenCalledOnce();
  expect(f.restart).not.toHaveBeenCalled();
  complete();
  await pending;
  expect(f.restart).toHaveBeenCalledOnce();
});

const shortcut = {
  type: "keyDown",
  code: "KeyB",
  meta: true,
  control: false,
  alt: false,
  shift: true,
  isAutoRepeat: false,
};
test("rebuild requires Cmd or Ctrl with Shift and B", () => {
  expect(isDevelopmentRebuildShortcut(shortcut)).toBe(true);
  expect(isDevelopmentRebuildShortcut({ ...shortcut, meta: false, control: true })).toBe(true);
  for (const input of [
    { type: "keyUp" },
    { code: "KeyN" },
    { meta: false },
    { alt: true },
    { shift: false },
    { isAutoRepeat: true },
  ])
    expect(isDevelopmentRebuildShortcut({ ...shortcut, ...input })).toBe(false);
});

test("rebuild uses the existing build script with Electron's Node runtime", async () => {
  vi.stubEnv("npm_execpath", "/tools/pnpm.cjs");
  const mock = vi.mocked(execFile);
  mock.mockImplementation((...args: unknown[]) => {
    const callback = args[3] as (error: Error | null, stdout: string, stderr: string) => void;
    callback(null, "Build complete", "");
    return {} as ReturnType<typeof execFile>;
  });
  await buildDevelopmentApp("/repo/app");
  expect(mock).toHaveBeenLastCalledWith(
    process.execPath,
    ["/tools/pnpm.cjs", "run", "build"],
    expect.objectContaining({
      cwd: "/repo/app",
      env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: "1" }),
      timeout: 300_000,
    }),
    expect.any(Function),
  );
});

test("build output is included in failures instead of restarting", async () => {
  vi.mocked(execFile).mockImplementation((...args: unknown[]) => {
    const callback = args[3] as (error: Error | null, stdout: string, stderr: string) => void;
    callback(new Error("Build exited 1"), "transforming", "syntax error in main.ts");
    return {} as ReturnType<typeof execFile>;
  });
  await expect(buildDevelopmentApp("/repo/app")).rejects.toThrow("syntax error in main.ts");
});
