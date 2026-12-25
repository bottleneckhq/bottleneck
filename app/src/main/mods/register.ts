import { watch, type FSWatcher } from "node:fs";
import { mkdir } from "node:fs/promises";

import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";

import {
  MOD_CHANGED_CHANNEL,
  MOD_INVOKE_CHANNEL,
  MOD_LIST_CHANNEL,
  MOD_SAVE_CHANNEL,
  MOD_DELETE_CHANNEL,
  MOD_SETTINGS_CHANNEL,
  MOD_TERMINAL_CHANNEL,
  MOD_TERMINAL_RELEASE_CHANNEL,
} from "../../shared/ipc.js";
import { isTrustedAppSender } from "../security.js";
import type { ModRegistry } from "./registry.js";

export async function registerMods(options: {
  registry: ModRegistry;
  window: BrowserWindow;
  isTrustedUrl: (url: string) => boolean;
  roots: string[];
}) {
  const { window, registry } = options;
  const trusted = (event: IpcMainInvokeEvent) =>
    isTrustedAppSender(
      event.sender.id,
      event.senderFrame,
      window.webContents.id,
      options.isTrustedUrl,
    );
  ipcMain.handle(MOD_LIST_CHANNEL, (event) => {
    if (!trusted(event)) throw new Error("Mods are only available in Bottleneck's window");
    return registry.list();
  });
  ipcMain.handle(MOD_INVOKE_CHANNEL, (event, id: unknown, request: unknown) => {
    if (!trusted(event))
      return { ok: false, error: { code: "forbidden", message: "Untrusted mod host" } };
    return registry.invoke(id, request);
  });
  ipcMain.handle(MOD_SAVE_CHANNEL, async (event, mod: unknown, replace: unknown) => {
    if (!trusted(event)) throw new Error("Mods can only be saved from Bottleneck's window");
    await registry.save(mod, replace);
    if (!window.isDestroyed()) window.webContents.send(MOD_CHANGED_CHANNEL);
  });
  ipcMain.handle(MOD_DELETE_CHANNEL, async (event, id: unknown) => {
    if (!trusted(event)) throw new Error("Mods can only be deleted from Bottleneck's window");
    try {
      await registry.delete(id);
    } finally {
      if (!window.isDestroyed()) window.webContents.send(MOD_CHANGED_CHANNEL);
    }
  });
  ipcMain.handle(MOD_SETTINGS_CHANNEL, (event, request: unknown) => {
    if (!trusted(event)) throw new Error("Mods can only be configured from Bottleneck’s window");
    return registry.configure(request);
  });
  ipcMain.handle(
    MOD_TERMINAL_CHANNEL,
    (event, modId: unknown, frame: unknown, request: unknown, paneId: unknown) => {
      if (!trusted(event) || typeof modId !== "string")
        return { ok: false, error: { code: "forbidden", message: "Untrusted mod host" } };
      return registry.terminal(modId, frame, request, paneId);
    },
  );
  ipcMain.handle(MOD_TERMINAL_RELEASE_CHANNEL, (event, frame: unknown) => {
    if (!trusted(event)) throw new Error("Untrusted mod host");
    registry.releaseTerminalFrame(frame);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!window.isDestroyed()) window.webContents.send(MOD_CHANGED_CHANNEL);
    }, 250);
  };
  const watchers: FSWatcher[] = [];
  for (const root of options.roots) {
    try {
      await mkdir(root, { recursive: true });
      const watcher = watch(root, { recursive: true }, changed);
      watcher.on("error", (error) => {
        console.error("Could not watch mods", error);
        changed();
      });
      watchers.push(watcher);
    } catch (error) {
      console.error("Could not watch mods", error);
    }
  }
  const closeTerminals = () => registry.closeTerminals();
  window.webContents.on("render-process-gone", closeTerminals);
  window.once("closed", () => {
    closeTerminals();
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
    ipcMain.removeHandler(MOD_LIST_CHANNEL);
    ipcMain.removeHandler(MOD_INVOKE_CHANNEL);
    ipcMain.removeHandler(MOD_SAVE_CHANNEL);
    ipcMain.removeHandler(MOD_DELETE_CHANNEL);
    ipcMain.removeHandler(MOD_SETTINGS_CHANNEL);
    ipcMain.removeHandler(MOD_TERMINAL_CHANNEL);
    ipcMain.removeHandler(MOD_TERMINAL_RELEASE_CHANNEL);
  });
}
