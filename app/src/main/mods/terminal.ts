import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { readlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

import type { IPty, spawn } from "node-pty";

import type { TerminalOutput, TerminalRequest } from "../../contract/mod/terminal.js";
import { readTerminalFolder } from "../../shared/terminal.js";
import type { PaneFolders } from "./pane-folders.js";

type Session = {
  modId: string;
  owner: string;
  process: IPty;
  data: string;
  truncated: boolean;
  exitCode: number | null;
  folderTimer?: ReturnType<typeof setTimeout> | undefined;
};

const loadNative = createRequire(import.meta.url);
const bufferLimit = 262_144;
const readLimit = 65_536;
const folderDelay = 1_000;

const isFolder = (path: string) =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

function startShell(cwd: string, cols: number, rows: number): IPty {
  const pty = loadNative("node-pty") as { spawn: typeof spawn };
  const windows = process.platform === "win32";
  const fallback = windows ? "cmd.exe" : process.platform === "darwin" ? "/bin/zsh" : "/bin/bash";
  const configured = windows ? process.env["ComSpec"] : process.env["SHELL"];
  const shell = configured && isAbsolute(configured) ? configured : fallback;
  const env: NodeJS.ProcessEnv = { ...process.env, TERM: "xterm-256color" };
  delete env["ELECTRON_RUN_AS_NODE"];
  // Agents opened in this shell are the user's own sessions, so the CLI tracks them.
  delete env["BOTTLENECK_HOOKS"];
  return pty.spawn(shell, windows ? [] : ["-l"], {
    cwd,
    cols,
    rows,
    name: "xterm-256color",
    env,
  });
}

/** Asks the OS for a shell's current folder. Windows has no simple way to read it. */
export async function shellFolder(pid: number): Promise<string | undefined> {
  try {
    if (process.platform === "linux") return await readlink(`/proc/${pid}/cwd`);
    if (process.platform !== "darwin") return undefined;
    const { stdout } = await promisify(execFile)(
      "/usr/sbin/lsof",
      ["-a", "-p", String(pid), "-d", "cwd", "-Fn"],
      // Without a UTF-8 locale, lsof escapes accented characters in the path.
      { env: { LC_ALL: "en_US.UTF-8" }, timeout: 5_000 },
    );
    return /^n(\/.*)$/m.exec(stdout)?.[1];
  } catch {
    // The shell exited first, or its folder can't be read. Keep the last known one.
    return undefined;
  }
}

/** Resolves the saved starting folder, which may be under `~`, to an absolute path. */
export function terminalFolder(value: unknown): string {
  const folder = readTerminalFolder(value);
  // A trailing slash would reach the shell's PWD and stop prompts from showing `~`.
  return resolve(folder.startsWith("~") ? join(homedir(), folder.slice(1)) : folder);
}

export function createModTerminals(
  projectFolder: (projectId: string, directory?: string) => string | undefined,
  defaultFolder: () => string,
  paneFolders: PaneFolders,
  spawnShell = startShell,
  readFolder = shellFolder,
) {
  const sessions = new Map<string, Session>();

  /**
   * A prompt follows every `cd`, so output is the cue to look. Saving while the shell runs
   * means that quitting or crashing loses at most the last moment.
   */
  function trackFolder(id: string, session: Session, paneId: string, start: string) {
    session.folderTimer ??= setTimeout(async () => {
      // Clear this first, so output that arrives during the read schedules another.
      session.folderTimer = undefined;
      const folder = await readFolder(session.process.pid);
      if (sessions.get(id) !== session || session.exitCode !== null || !folder) return;
      try {
        if (isFolder(folder)) paneFolders.set(paneId, start, folder);
      } catch (error) {
        console.error("Could not save a terminal pane's folder", error);
      }
    }, folderDelay);
  }

  function close(id: string, session: Session) {
    sessions.delete(id);
    clearTimeout(session.folderTimer);
    if (session.exitCode !== null) return;
    try {
      session.process.kill();
    } catch (error) {
      // A shell can exit in the interval before node-pty delivers onExit.
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") console.error(error);
    }
  }

  return {
    request(
      modId: string,
      owner: string,
      request: TerminalRequest,
      /** Set to reopen the pane's shell in the folder it was last in. */
      paneId?: string,
    ): string | TerminalOutput | null {
      if (request.action === "open") {
        const { projectId, directory } = request;
        if (directory !== undefined && !projectId)
          throw new Error("Choose a project to open one of its directories.");
        const cwd = projectId ? projectFolder(projectId, directory) : defaultFolder();
        if (!cwd || !isFolder(cwd))
          throw new Error(
            projectId
              ? `This project has no available folder${directory === undefined ? "" : ` named ${directory}`} on this device.`
              : "The terminal starting folder is not available. Change it in Settings → General.",
          );
        const id = randomUUID();
        // The OS reports real paths, so compare against one.
        const start = realpathSync(cwd);
        const last = paneId && paneFolders.get(paneId, start);
        const folder = last && isFolder(last) ? last : cwd;
        const process = spawnShell(folder, request.cols, request.rows);
        const session: Session = {
          modId,
          owner,
          process,
          data: "",
          truncated: false,
          exitCode: null,
        };
        sessions.set(id, session);
        process.onData((data) => {
          if (!sessions.has(id)) return;
          if (paneId) trackFolder(id, session, paneId, start);
          session.data += data;
          if (session.data.length > bufferLimit) {
            session.data = session.data.slice(-bufferLimit);
            // Discard a partial surrogate pair at the start of the retained output.
            if (/^[\uDC00-\uDFFF]/.test(session.data)) session.data = session.data.slice(1);
            session.truncated = true;
          }
        });
        process.onExit(({ exitCode }) => {
          session.exitCode = exitCode;
        });
        return id;
      }

      const session = sessions.get(request.sessionId);
      if (!session && request.action === "close") return null;
      if (!session || session.modId !== modId || session.owner !== owner)
        throw new Error("Terminal session is unavailable.");
      switch (request.action) {
        case "read": {
          let length = readLimit;
          if (/[\uD800-\uDBFF]/.test(session.data.charAt(length - 1))) length--;
          const data = session.data.slice(0, length);
          session.data = session.data.slice(length);
          const exitCode = session.data ? null : session.exitCode;
          const output = { data, truncated: session.truncated, exitCode };
          session.truncated = false;
          if (exitCode !== null) sessions.delete(request.sessionId);
          return output;
        }
        case "write":
          if (session.exitCode === null) session.process.write(request.data);
          return null;
        case "resize":
          if (session.exitCode === null) session.process.resize(request.cols, request.rows);
          return null;
        case "close":
          close(request.sessionId, session);
          return null;
      }
    },
    closeOwner(owner: string) {
      for (const [id, session] of sessions) if (session.owner === owner) close(id, session);
    },
    closeMod(modId: string) {
      for (const [id, session] of sessions) if (session.modId === modId) close(id, session);
    },
    retainMods(ids: ReadonlySet<string>) {
      for (const [id, session] of sessions) if (!ids.has(session.modId)) close(id, session);
    },
  };
}
