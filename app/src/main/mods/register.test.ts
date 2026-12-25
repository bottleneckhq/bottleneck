import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { beforeEach, expect, test, vi } from "vitest";

import {
  MOD_INVOKE_CHANNEL,
  MOD_LIST_CHANNEL,
  MOD_SAVE_CHANNEL,
  MOD_DELETE_CHANNEL,
  MOD_SETTINGS_CHANNEL,
  MOD_TERMINAL_CHANNEL,
  MOD_TERMINAL_RELEASE_CHANNEL,
} from "../../shared/ipc.js";
import { registerMods } from "./register.js";

const electron = vi.hoisted(() => ({ handle: vi.fn(), removeHandler: vi.fn() }));
vi.mock("electron", () => ({ ipcMain: electron }));
const registry = {
  list: vi.fn(),
  invoke: vi.fn(),
  save: vi.fn(),
  delete: vi.fn(),
  configure: vi.fn(),
  terminal: vi.fn(),
  releaseTerminalFrame: vi.fn(),
  closeTerminals: vi.fn(),
};
const url = "file:///app/index.html";
const window = {
  webContents: { id: 7, send: vi.fn(), on: vi.fn() },
  once: vi.fn(),
  isDestroyed: () => false,
} as unknown as BrowserWindow;
beforeEach(async () => {
  vi.resetAllMocks();
  await registerMods({ registry, window, roots: [], isTrustedUrl: (value) => value === url });
});

function call(channel: string, event: unknown, ...args: unknown[]) {
  const registration = electron.handle.mock.calls.find(([name]) => name === channel)!;
  return (registration[1] as (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown)(
    event as IpcMainInvokeEvent,
    ...args,
  );
}

test.each([
  { sender: { id: 8 }, senderFrame: { url, parent: null } },
  { sender: { id: 7 }, senderFrame: { url, parent: {} } },
  { sender: { id: 7 }, senderFrame: null },
  { sender: { id: 7 }, senderFrame: { url: "https://other.test", parent: null } },
])("a mod frame cannot call preload IPC directly: %j", async (event) => {
  expect(() => call(MOD_LIST_CHANNEL, event)).toThrow("only available");
  expect(call(MOD_INVOKE_CHANNEL, event, "bottleneck.code-diff", {})).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(registry.list).not.toHaveBeenCalled();
  expect(registry.invoke).not.toHaveBeenCalled();
  await expect(call(MOD_SAVE_CHANNEL, event, {}, true)).rejects.toThrow("only be saved");
  expect(registry.save).not.toHaveBeenCalled();
  await expect(call(MOD_DELETE_CHANNEL, event, "personal.example")).rejects.toThrow(
    "only be deleted",
  );
  expect(registry.delete).not.toHaveBeenCalled();
  expect(call(MOD_TERMINAL_CHANNEL, event, "bottleneck.terminal", "frame", {})).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });
  expect(() => call(MOD_TERMINAL_RELEASE_CHANNEL, event, "frame")).toThrow("Untrusted mod host");
  expect(() => call(MOD_SETTINGS_CHANNEL, event, {})).toThrow("only be configured");
  expect(registry.terminal).not.toHaveBeenCalled();
  expect(registry.releaseTerminalFrame).not.toHaveBeenCalled();
  expect(registry.configure).not.toHaveBeenCalled();
});

test("the trusted host can save a mod and notify the renderer", async () => {
  const event = { sender: { id: 7 }, senderFrame: { url, parent: null } };
  const mod = { manifest: {}, script: "" };
  await call(MOD_SAVE_CHANNEL, event, mod, false);
  expect(registry.save).toHaveBeenCalledWith(mod, false);
  expect(window.webContents.send).toHaveBeenCalledWith("bottleneck:mods-changed");
});

test("only the trusted host may relay a registered mod request", () => {
  const event = { sender: { id: 7 }, senderFrame: { url, parent: null } };
  call(MOD_LIST_CHANNEL, event);
  call(MOD_INVOKE_CHANNEL, event, "bottleneck.code-diff", { operation: "tasks.list" });
  expect(registry.list).toHaveBeenCalledOnce();
  expect(registry.invoke).toHaveBeenCalledWith("bottleneck.code-diff", { operation: "tasks.list" });
});
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("folder edits notify the host without restarting the app", async () => {
  const root = await mkdtemp(join(tmpdir(), "bottleneck-mod-watch-"));
  try {
    await registerMods({ registry, window, roots: [root], isTrustedUrl: () => true });
    await writeFile(join(root, "index.js"), "// updated mod");
    await vi.waitFor(() =>
      expect(window.webContents.send).toHaveBeenCalledWith("bottleneck:mods-changed"),
    );
  } finally {
    const closed = vi.mocked(window.once).mock.calls.at(-1)?.[1] as (() => void) | undefined;
    closed?.();
    await rm(root, { recursive: true, force: true });
  }
});

test("the trusted host can delete and refresh, including after cleanup failure", async () => {
  const event = { sender: { id: 7 }, senderFrame: { url, parent: null } };
  await call(MOD_DELETE_CHANNEL, event, "personal.example");
  expect(registry.delete).toHaveBeenCalledWith("personal.example");
  expect(window.webContents.send).toHaveBeenCalledWith("bottleneck:mods-changed");
  registry.delete.mockRejectedValueOnce(new Error("Cleanup failed"));
  await expect(call(MOD_DELETE_CHANNEL, event, "personal.example")).rejects.toThrow(
    "Cleanup failed",
  );
  expect(window.webContents.send).toHaveBeenCalledTimes(2);
});

test("closing the window unregisters deletion IPC", () => {
  const closed = vi.mocked(window.once).mock.calls.at(-1)?.[1] as () => void;
  closed();
  expect(electron.removeHandler).toHaveBeenCalledWith(MOD_DELETE_CHANNEL);
  expect(electron.removeHandler).toHaveBeenCalledWith(MOD_TERMINAL_CHANNEL);
  expect(registry.closeTerminals).toHaveBeenCalledOnce();
});
