import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import type { AgentAdapter, SessionEvent, SessionRequest, SessionResult } from "./types.js";

export function codexEnvironment(): NodeJS.ProcessEnv {
  const extra = [
    join(homedir(), ".local/bin"),
    join(homedir(), ".codex/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/Applications/Codex.app/Contents/Resources",
  ];
  const env = {
    ...process.env,
    PATH: [process.env["PATH"], ...extra].filter(Boolean).join(delimiter),
  };
  return env;
}

export function resolveCodexExecutable(env = codexEnvironment()): string {
  for (const directory of (env["PATH"] ?? "").split(delimiter).filter(Boolean)) {
    const path = join(directory, process.platform === "win32" ? "codex.exe" : "codex");
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      /* Try the next PATH entry. */
    }
  }
  return "codex";
}

export function codexArgs(request: SessionRequest): string[] {
  const args = ["--ask-for-approval", "never", "--sandbox", request.sandbox, "--cd", request.cwd];
  // The access policy is selected per task; this never disables the sandbox.
  if (request.sandbox === "workspace-write")
    for (const directory of request.extraDirectories) args.push("--add-dir", directory);
  if (request.model) args.push("--model", request.model);
  if (request.effort) args.push("-c", `model_reasoning_effort=${JSON.stringify(request.effort)}`);
  // Projects can use any folder, so Codex must not require a Git repository.
  args.push("exec", "--skip-git-repo-check", "--json", "--color", "never");
  if (request.resumeSessionId) args.push("resume", request.resumeSessionId);
  args.push("-");
  return args;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
const text = (value: unknown) => (typeof value === "string" ? value : "");
const clip = (value: string) =>
  value.length > 16_000 ? `${value.slice(0, 16_000)}\n[Output truncated]` : value;

/** Uses Codex's non-interactive JSONL interface; no SDK or shell. */
export const codexAdapter: AgentAdapter = {
  start(request, onEvent) {
    const env = codexEnvironment();
    const executable = request.executable ?? resolveCodexExecutable(env);
    const child = spawn(executable, codexArgs(request), {
      cwd: request.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let cancelled = false;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = "";
    let stderr = "";
    let failure = "";
    let finalMessage = "";
    let completed = false;
    function signal(name: NodeJS.Signals) {
      if (closed || child.pid === undefined) return;
      try {
        if (process.platform === "win32") child.kill(name);
        else process.kill(-child.pid, name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill(name);
      }
    }
    function cancel() {
      if (cancelled || closed) return;
      cancelled = true;
      signal("SIGTERM");
      timer = setTimeout(() => signal("SIGKILL"), 3_000);
      timer.unref();
    }
    function emit(event: SessionEvent) {
      try {
        onEvent(event);
      } catch {
        failure = "Could not save Codex activity";
        cancel();
      }
    }
    function line(value: string) {
      if (!value.trim()) return;
      let event: Record<string, unknown>;
      try {
        event = object(JSON.parse(value));
      } catch {
        emit({ kind: "agent.output", message: clip(value) });
        return;
      }
      if (event["type"] === "thread.started") {
        const sessionId = text(event["thread_id"]);
        if (sessionId) emit({ kind: "run.session", message: "Codex session started", sessionId });
      } else if (event["type"] === "turn.started") {
        emit({ kind: "agent.status", message: "Codex is working" });
      } else if (event["type"] === "turn.completed") {
        completed = true;
        const usage = object(event["usage"]);
        const count = (key: string) =>
          typeof usage[key] === "number" && Number.isSafeInteger(usage[key]) && usage[key] >= 0
            ? usage[key]
            : 0;
        const input = count("input_tokens"),
          output = count("output_tokens");
        emit({
          kind: "run.usage",
          message: "Codex turn completed",
          tokens: { input, output, total: input + output },
        });
      } else if (event["type"] === "turn.failed" || event["type"] === "error") {
        const message =
          text(event["error"]) ||
          text(object(event["error"])["message"]) ||
          text(event["message"]) ||
          "Codex reported an error";
        if (event["type"] === "turn.failed") failure = message;
        emit({ kind: "agent.error", message: clip(message) });
      } else if (event["type"] === "item.started") {
        const item = object(event["item"]);
        if (item["type"] === "command_execution")
          emit({
            kind: "agent.command_started",
            message: clip(`Running: ${text(item["command"])}`),
          });
      } else if (event["type"] === "item.completed") {
        const item = object(event["item"]);
        if (item["type"] === "agent_message") {
          finalMessage = clip(text(item["text"]));
          emit({ kind: "agent.message", message: finalMessage });
        } else if (item["type"] === "command_execution") {
          emit({
            kind: "agent.command",
            message: clip(
              [text(item["command"]), text(item["aggregated_output"])].filter(Boolean).join("\n"),
            ),
          });
        } else if (item["type"] === "file_change") {
          const changes = Array.isArray(item["changes"]) ? item["changes"] : [];
          emit({
            kind: "agent.files",
            message: clip(
              changes
                .map((value) => text(object(value)["path"]))
                .filter(Boolean)
                .join("\n") || "Codex changed files",
            ),
          });
        }
      }
    }
    const done = new Promise<SessionResult>((resolve) => {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        pending += chunk;
        let end: number;
        while ((end = pending.indexOf("\n")) !== -1) {
          line(pending.slice(0, end));
          pending = pending.slice(end + 1);
        }
        if (pending.length > 2_000_000) {
          failure = "Codex returned an oversized activity record";
          pending = "";
          cancel();
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-8_000);
      });
      child.on("error", (error) => {
        failure =
          (error as NodeJS.ErrnoException).code === "ENOENT"
            ? "Codex could not start. Check that Codex is installed and the repository folder still exists."
            : `Codex could not start: ${error.message}`;
      });
      child.stdin.on("error", (error) => {
        if ((error as NodeJS.ErrnoException).code !== "EPIPE") failure = error.message;
      });
      child.on("close", (code, exitSignal) => {
        closed = true;
        clearTimeout(timer);
        if (pending.trim()) line(pending);
        const ok = !cancelled && code === 0 && completed && !failure;
        const userCancelled = cancelled && !failure;
        resolve({
          ok,
          cancelled: userCancelled,
          message: clip(
            userCancelled
              ? "Codex stopped"
              : ok
                ? finalMessage || "Codex completed"
                : failure ||
                  stderr.trim() ||
                  `Codex exited without completing (${exitSignal ?? code})`,
          ),
        });
      });
      child.stdin.end(request.prompt);
    });
    return { cancel, done, ...(child.pid === undefined ? {} : { processId: child.pid }) };
  },
};
