import { spawn } from "node:child_process";

import type { AgentAdapter, SessionEvent, SessionRequest, SessionResult } from "./types.js";

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
const text = (value: unknown) => (typeof value === "string" ? value : "");
const clip = (value: string) =>
  value.length > 16_000 ? `${value.slice(0, 16_000)}\n[Output truncated]` : value;

export interface StreamJsonCli {
  name: string;
  environment(): NodeJS.ProcessEnv;
  resolveExecutable(env: NodeJS.ProcessEnv): string;
  args(request: SessionRequest): string[];
  /** Turns a CLI-specific tool result string into readable output. */
  toolOutput?(content: string): string;
}

/**
 * Runs a CLI that streams Claude-style `stream-json` events, without a shell;
 * completion waits for process close. The prompt is written to stdin.
 */
export function streamJsonAdapter({
  name,
  environment,
  resolveExecutable,
  args,
  toolOutput = (content) => content,
}: StreamJsonCli): AgentAdapter {
  return {
    start(request, onEvent) {
      const env = environment();
      const executable = request.executable ?? resolveExecutable(env);
      const child = spawn(executable, args(request), {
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
          failure = `Could not save ${name} activity`;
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
        if (event["type"] === "system" && event["subtype"] === "init") {
          const sessionId = text(event["session_id"]);
          if (sessionId)
            emit({ kind: "run.session", message: `${name} session started`, sessionId });
        } else if (event["type"] === "assistant") {
          const content = object(event["message"])["content"];
          for (const value of Array.isArray(content) ? content : []) {
            const block = object(value);
            if (block["type"] === "text" && text(block["text"])) {
              finalMessage = clip(text(block["text"]));
              emit({ kind: "agent.message", message: finalMessage });
            } else if (block["type"] === "tool_use") {
              const input = object(block["input"]);
              emit({
                kind: "agent.command_started",
                message: clip(
                  [
                    text(block["name"]),
                    text(input["command"]) ||
                      text(input["file_path"]) ||
                      text(input["target_file"]) ||
                      text(input["pattern"]),
                  ]
                    .filter(Boolean)
                    .join(": "),
                ),
              });
            }
          }
        } else if (event["type"] === "user") {
          const content = object(event["message"])["content"];
          for (const value of Array.isArray(content) ? content : []) {
            const block = object(value);
            if (block["type"] === "tool_result") {
              const output = block["content"];
              const message =
                typeof output === "string"
                  ? toolOutput(output)
                  : Array.isArray(output)
                    ? output
                        .map((part) => text(object(part)["text"]))
                        .filter(Boolean)
                        .join("\n")
                    : "";
              if (message) emit({ kind: "agent.command", message: clip(message) });
            }
          }
        } else if (event["type"] === "result") {
          completed = true;
          const errors = Array.isArray(event["errors"])
            ? event["errors"].map(text).filter(Boolean).join("; ")
            : "";
          if (
            event["is_error"] === true ||
            event["subtype"] !== "success" ||
            event["terminal_reason"] === "blocking_limit"
          )
            failure = errors || text(event["result"]) || `${name} could not complete the task`;
          const denials = event["permission_denials"];
          if (!failure && Array.isArray(denials) && denials.length) {
            const denied = new Set(
              denials.map((value) => {
                const denial = object(value);
                const input = object(denial["tool_input"]);
                const target =
                  text(input["command"]) ||
                  text(input["file_path"]) ||
                  text(input["path"]) ||
                  text(input["url"]);
                const name = text(denial["tool_name"]) || "Unknown tool";
                return target ? `${name}: ${target.slice(0, 200)}` : name;
              }),
            );
            failure = `${name} needs permission for tools this run cannot approve. Review the activity and CLI permission settings. Denied: ${[...denied].join("; ")}`;
          }
          const result = clip(text(event["result"]));
          if (result && result !== finalMessage && !failure)
            emit({ kind: "agent.message", message: result });
          finalMessage = result || finalMessage;
          if (failure) emit({ kind: "agent.error", message: clip(failure) });
          const sessionId = text(event["session_id"]);
          if (sessionId) emit({ kind: "run.session", message: `${name} session saved`, sessionId });
          const usage = object(event["usage"]);
          const count = (key: string) =>
            typeof usage[key] === "number" && Number.isSafeInteger(usage[key]) && usage[key] >= 0
              ? usage[key]
              : 0;
          const input =
            count("input_tokens") +
            count("cache_read_input_tokens") +
            count("cache_creation_input_tokens");
          const output = count("output_tokens");
          const cost = event["total_cost_usd"];
          emit({
            kind: "run.usage",
            message: `${name} turn completed`,
            tokens: { input, output, total: input + output },
            ...(typeof cost === "number" && Number.isFinite(cost) && cost >= 0
              ? { costUsd: cost }
              : {}),
          });
        } else if (event["type"] === "error") {
          failure =
            text(event["message"]) ||
            text(object(event["error"])["message"]) ||
            `${name} reported an error`;
          emit({ kind: "agent.error", message: clip(failure) });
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
            failure = `${name} returned an oversized activity record`;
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
              ? `${name} could not start. Check that ${name} is installed and the repository folder still exists.`
              : `${name} could not start: ${error.message}`;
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
                ? `${name} stopped`
                : ok
                  ? finalMessage || `${name} completed`
                  : failure ||
                    stderr.trim() ||
                    `${name} exited without completing (${exitSignal ?? code})`,
            ),
          });
        });
        child.stdin.end(request.prompt);
      });
      return { cancel, done, ...(child.pid === undefined ? {} : { processId: child.pid }) };
    },
  };
}
