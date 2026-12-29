import { createClient, type Operations, type BottleneckClient } from "#api";
import type { z } from "zod";

import type { CommentsRequest, ReplyComment } from "../../../contract/mod/comments";
import type { ModCommand, ModTheme } from "../../../contract/mod/index";
import type { TerminalOutput, TerminalRequest } from "../../../contract/mod/terminal";
import type { InvokeResult } from "../../../shared/ipc";

type PaneData = z.input<Operations["settings.update"]["input"]>["value"];

export interface ModClient {
  api: BottleneckClient;
  storage: {
    get(key: string): Promise<unknown>;
    set(
      key: string,
      value: z.input<Operations["settings.update"]["input"]>["value"],
    ): Promise<void>;
  };
  openTask(taskId: string): Promise<void>;
  /** Opens or updates an adjacent Workspace pane for an enabled mod, with optional JSON data. */
  openPane(modId: string, data?: PaneData): Promise<void>;
  /** Reports current data (null without a payload) and later updates from the Workspace host. */
  onPaneData(listener: (data: PaneData) => void): () => void;
  /**
   * Replaces this Workspace pane's data. It is saved with the workspace, so `onPaneData` reports
   * it again when the pane reopens. In the journal pane, it saves an edit to the journal.
   */
  savePaneData(data: PaneData): Promise<void>;
  /** The task this frame was opened for, or null for an unbound page. */
  getTaskId(): string | null;
  /** Code comments waiting in the unsent reply of this frame's task. Only the user sends them. */
  comments: {
    /** Adds a comment under an `id` of the mod's choosing. */
    add(comment: ReplyComment): Promise<void>;
    /** Replaces the comment with the same `id`; does nothing once it is sent or removed. */
    update(comment: ReplyComment): Promise<void>;
    remove(id: string): Promise<void>;
    /**
     * Reports the comments now and on every change, in the order the reply numbers them. Null
     * when none can be added: there is no task, or it hasn't started.
     */
    onChange(listener: (comments: ReplyComment[] | null) => void): () => void;
  };
  terminal: {
    /**
     * Starts in the project's folder, or the folder from Settings → General without one. Pass a
     * `directory` from `projects.directories` to start in one of the project's extra directories.
     */
    open(options: {
      projectId?: string;
      directory?: string;
      cols: number;
      rows: number;
    }): Promise<string>;
    write(sessionId: string, data: string): Promise<void>;
    resize(sessionId: string, cols: number, rows: number): Promise<void>;
    read(sessionId: string): Promise<TerminalOutput>;
    close(sessionId: string): Promise<void>;
  };
  isVisible(): boolean;
  onVisibilityChange(listener: (visible: boolean) => void): () => void;
  /** Reserved for shell commands. The shell currently sends none. */
  onCommand(listener: (command: ModCommand) => void): () => void;
  dispose(): void;
}

declare global {
  interface Window {
    bottleneckMod: ModClient;
  }
}

/** The host injects this SDK before a mod's own browser bundle. */
export function createModClient(target: Window): ModClient {
  let nextId = 0;
  let visible = false;
  let taskId: string | null = null;
  let encodedPaneData = "null";
  let paneData: PaneData = null;
  let comments: ReplyComment[] | null = null;
  let disposed = false;
  const listeners = new Set<(visible: boolean) => void>();
  const paneDataListeners = new Set<(data: PaneData) => void>();
  const commandListeners = new Set<(command: ModCommand) => void>();
  const commentListeners = new Set<(comments: ReplyComment[] | null) => void>();
  const pending = new Map<
    number,
    {
      accept: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout> | undefined;
    }
  >();
  function request(message: object, waitsForUser = false): Promise<unknown> {
    if (disposed) return Promise.reject(new Error("Mod has unloaded"));
    return new Promise((accept, reject) => {
      const id = nextId++;
      const timer = waitsForUser
        ? undefined
        : setTimeout(() => {
            pending.delete(id);
            reject(new Error("Bottleneck did not respond. Retry the operation."));
          }, 30_000);
      pending.set(id, { accept, reject, timer });
      target.parent.postMessage({ ...message, id }, "*");
    });
  }
  const receive = (event: MessageEvent) => {
    if (event.source !== target.parent || !event.data || typeof event.data !== "object") return;
    const data = event.data;
    if (data.type === "context") {
      taskId = typeof data.taskId === "string" ? data.taskId : null;
      const theme = data.theme as ModTheme;
      for (const [name, value] of Object.entries(theme.vars))
        if (name.startsWith("--")) target.document.documentElement.style.setProperty(name, value);
      for (const [name, value] of Object.entries(theme.flags))
        if (name.startsWith("data-")) target.document.documentElement.setAttribute(name, value);
      const wasVisible = visible;
      visible = data.visible === true;
      const encoded = typeof data.paneData === "string" ? data.paneData : "null";
      if (encoded !== encodedPaneData) {
        encodedPaneData = encoded;
        paneData = JSON.parse(encoded) as PaneData;
        for (const listener of paneDataListeners) listener(paneData);
      }
      if (wasVisible !== visible) {
        for (const listener of listeners) listener(visible);
      }
    } else if (data.type === "command") {
      if (data.command !== "close") return;
      for (const listener of commandListeners) listener(data.command);
    } else if (data.type === "comments") {
      comments = Array.isArray(data.comments) ? data.comments : null;
      for (const listener of commentListeners) listener(comments);
    } else if (data.type === "result") {
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      clearTimeout(entry.timer);
      const result = data.result as InvokeResult;
      if (result.ok) entry.accept(result.data);
      else entry.reject(new Error(result.error.message));
    }
  };
  target.addEventListener("message", receive);
  const api = createClient({
    clientVersion: "0.0.0",
    // A merge is answered once the user finishes with its dialog, however long that takes.
    transport: (message) =>
      request({ type: "invoke", request: message }, message.operation === "tasks.merge"),
  });
  const terminal = (operation: TerminalRequest) =>
    request({ type: "terminal", request: operation });
  const comment = async (operation: CommentsRequest) => {
    await request({ type: "comments", request: operation });
  };
  const client: ModClient = {
    api,
    storage: {
      async get(key) {
        return (await api.call("settings.get", { scope: "app", projectId: null, key })).setting
          ?.value;
      },
      async set(key, value) {
        await api.call("settings.update", { scope: "app", projectId: null, key, value });
      },
    },
    async openTask(taskId) {
      await request({ type: "openTask", taskId });
    },
    async openPane(modId, data = null) {
      await request({ type: "openPane", request: { modId, data: JSON.stringify(data) } });
    },
    onPaneData(listener) {
      paneDataListeners.add(listener);
      listener(paneData);
      return () => {
        paneDataListeners.delete(listener);
      };
    },
    async savePaneData(data) {
      await request({ type: "savePane", data: JSON.stringify(data) });
    },
    getTaskId: () => taskId,
    comments: {
      add: (added) => comment({ action: "add", comment: added }),
      update: (updated) => comment({ action: "update", comment: updated }),
      remove: (id) => comment({ action: "remove", id }),
      onChange(listener) {
        commentListeners.add(listener);
        listener(comments);
        return () => {
          commentListeners.delete(listener);
        };
      },
    },
    terminal: {
      open: (options) => terminal({ ...options, action: "open" }) as Promise<string>,
      async write(sessionId, data) {
        await terminal({ action: "write", sessionId, data });
      },
      async resize(sessionId, cols, rows) {
        await terminal({ action: "resize", sessionId, cols, rows });
      },
      read: (sessionId) => terminal({ action: "read", sessionId }) as Promise<TerminalOutput>,
      async close(sessionId) {
        await terminal({ action: "close", sessionId });
      },
    },
    isVisible: () => visible,
    onVisibilityChange(listener) {
      listeners.add(listener);
      listener(visible);
      return () => {
        listeners.delete(listener);
      };
    },
    onCommand(listener) {
      commandListeners.add(listener);
      return () => {
        commandListeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      target.removeEventListener("message", receive);
      listeners.clear();
      paneDataListeners.clear();
      commandListeners.clear();
      commentListeners.clear();
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("Mod has unloaded"));
      }
      pending.clear();
    },
  };
  return client;
}
