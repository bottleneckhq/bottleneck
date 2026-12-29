import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { IPty } from "node-pty";
import { afterEach, expect, test, vi } from "vitest";

import type { TerminalOutput } from "../../contract/mod/terminal.js";
import { createPaneFolders } from "./pane-folders.js";
import { createModTerminals, shellFolder, terminalFolder } from "./terminal.js";

afterEach(() => {
  vi.useRealTimers();
});

function harness() {
  let data: (data: string) => void;
  let exit: (event: { exitCode: number }) => void;
  const shell = {
    onData: (listener: typeof data) => {
      data = listener;
    },
    onExit: (listener: typeof exit) => {
      exit = listener;
    },
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
  };
  const spawn = vi.fn(() => shell as unknown as IPty);
  const defaultFolder = vi.fn(() => homedir());
  const service = createModTerminals(
    (id, directory) =>
      id !== "project" ? undefined : { "": tmpdir(), home: homedir() }[directory ?? ""],
    defaultFolder,
    { get: () => undefined, set: () => {} },
    spawn,
  );
  const frame = randomUUID();
  const open = { action: "open", projectId: "project", cols: 80, rows: 24 } as const;
  const sessionId = service.request("personal.one", frame, open) as string;
  const read = () =>
    service.request("personal.one", frame, { action: "read", sessionId }) as TerminalOutput;
  return {
    service,
    frame,
    open,
    sessionId,
    shell,
    spawn,
    defaultFolder,
    read,
    data: (chunk: string) => data(chunk),
    exit: (exitCode: number) => exit({ exitCode }),
  };
}

test("resolves the working folder and rejects access from a different mod or frame", () => {
  const { service, open, frame, sessionId, spawn, shell } = harness();
  expect(spawn).toHaveBeenCalledWith(tmpdir(), 80, 24);
  const write = { action: "write", sessionId, data: "git status\r" } as const;
  expect(() => service.request("personal.two", frame, write)).toThrow("unavailable");
  expect(() => service.request("personal.one", randomUUID(), write)).toThrow("unavailable");
  expect(() => service.request("personal.one", frame, { ...open, projectId: "missing" })).toThrow(
    "no available folder",
  );
  service.request("personal.one", frame, write);
  service.request("personal.one", frame, { action: "resize", sessionId, cols: 90, rows: 32 });
  expect(shell.write).toHaveBeenCalledExactlyOnceWith("git status\r");
  expect(shell.resize).toHaveBeenCalledExactlyOnceWith(90, 32);
});

test("starts in a project's extra directory and rejects one it doesn't have", () => {
  const { service, frame, open, spawn } = harness();
  service.request("personal.one", frame, { ...open, directory: "home" });
  expect(spawn).toHaveBeenLastCalledWith(homedir(), 80, 24);
  expect(() => service.request("personal.one", frame, { ...open, directory: "other" })).toThrow(
    "no available folder named other",
  );
  expect(() =>
    service.request("personal.one", frame, {
      action: "open",
      directory: "home",
      cols: 80,
      rows: 24,
    }),
  ).toThrow("Choose a project");
});

test("starts in the saved folder without a project and reports a missing one", () => {
  const { service, frame, spawn, defaultFolder } = harness();
  const open = { action: "open", cols: 80, rows: 24 } as const;
  service.request("personal.one", frame, open);
  expect(spawn).toHaveBeenLastCalledWith(homedir(), 80, 24);
  defaultFolder.mockReturnValue(join(tmpdir(), randomUUID()));
  expect(() => service.request("personal.one", frame, open)).toThrow("Settings → General");
});

test("resolves the starting folder setting, falling back to the home folder", () => {
  expect(terminalFolder("~/Development")).toBe(join(homedir(), "Development"));
  expect(terminalFolder("/srv/code/")).toBe(resolve("/srv/code"));
  for (const value of [undefined, null, "", "relative/path", "~other", 4])
    expect(terminalFolder(value)).toBe(homedir());
});

test("bounds unread output, reports truncation, and returns exit after the last chunk", () => {
  const { data, exit, read } = harness();
  data("x".repeat(262_144));
  data("retained");
  exit(7);
  const first = read();
  expect(first).toEqual({ data: "x".repeat(65_536), truncated: true, exitCode: null });
  expect(read().exitCode).toBeNull();
  expect(read().exitCode).toBeNull();
  expect(read()).toEqual({ data: "x".repeat(65_528) + "retained", truncated: false, exitCode: 7 });
  expect(read).toThrow("unavailable");
});

test.each(["frame", "mod", "window"] as const)(
  "closing the %s ends live terminal sessions",
  (scope) => {
    const { service, frame, shell, read } = harness();
    if (scope === "frame") service.closeOwner(frame);
    if (scope === "mod") service.closeMod("personal.one");
    if (scope === "window") service.retainMods(new Set());
    expect(shell.kill).toHaveBeenCalledOnce();
    expect(read).toThrow("unavailable");
  },
);

/** Settings kept in memory, so a second service stands in for the next launch. */
function memorySettings() {
  let value: unknown;
  return {
    get: () => ({ value }) as never,
    update: (input: { value: unknown }) => {
      value = input.value;
      return input as never;
    },
  };
}

test("a pane's next shell starts where its last one went", async () => {
  vi.useFakeTimers();
  const start = realpathSync(mkdtempSync(join(tmpdir(), "panes-")));
  const visited = join(start, "visited");
  mkdirSync(visited);
  const settings = memorySettings();
  let defaultFolder = start;
  let current: string | undefined;

  function launch(deviceId = "device") {
    let output: (data: string) => void;
    const spawnShell = vi.fn(
      () =>
        ({
          pid: 1,
          onData: (listener: typeof output) => {
            output = listener;
          },
          onExit: () => {},
          kill: () => {},
        }) as unknown as IPty,
    );
    const service = createModTerminals(
      () => undefined,
      () => defaultFolder,
      createPaneFolders(settings, deviceId),
      spawnShell,
      async () => current,
    );
    return {
      service,
      startsIn(paneId?: string) {
        service.request(
          "bottleneck.terminal",
          "frame",
          { action: "open", cols: 80, rows: 24 },
          paneId,
        );
        return (spawnShell.mock.lastCall as unknown as [string])[0];
      },
      async visit(folder: string | undefined) {
        current = folder;
        output("prompt");
        await vi.advanceTimersByTimeAsync(1_000);
      },
    };
  }

  const first = launch();
  expect(first.startsIn("one")).toBe(start);
  await first.visit(visited);
  // An unreadable or missing folder keeps the last known one.
  await first.visit(undefined);
  await first.visit(join(start, "missing"));
  first.service.closeOwner("frame");

  const second = launch();
  expect(second.startsIn("two")).toBe(start);
  expect(second.startsIn()).toBe(start);
  expect(launch("other device").startsIn("one")).toBe(start);
  expect(second.startsIn("one")).toBe(visited);

  // A different starting folder applies again.
  defaultFolder = realpathSync(tmpdir());
  expect(launch().startsIn("one")).toBe(defaultFolder);
  defaultFolder = start;

  // A deleted folder falls back, and going back to the start forgets the pane.
  rmSync(visited, { recursive: true });
  expect(launch().startsIn("one")).toBe(start);
  mkdirSync(visited);
  await second.visit(start);
  expect(launch().startsIn("one")).toBe(start);
  rmSync(start, { recursive: true });
});

test.skipIf(process.platform === "win32")("reads a running process's folder", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "café folder-")));
  const child = spawn("sleep", ["30"], { cwd: folder });
  try {
    await expect(shellFolder(child.pid!)).resolves.toBe(folder);
  } finally {
    child.kill();
    rmSync(folder, { recursive: true });
  }
  await expect(shellFolder(2 ** 30)).resolves.toBeUndefined();
});
