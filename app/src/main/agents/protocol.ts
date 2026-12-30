import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

import type { ExecutionQuestion } from "#api";

import type { SessionRequest, SessionResult } from "./types.js";

export const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const string = (value: unknown): string => (typeof value === "string" ? value : "");
export const clipped = (value: string): string => value.slice(0, 16_000);
/** Several tasks' prompts don't fit the usual limit, and a cut list of them can't be read. */
const proposalLimit = 200_000;
export const replyLimit = ({ proposal }: Pick<SessionRequest, "proposal">): number =>
  proposal ? proposalLimit : 16_000;

/**
 * Normalizes native clarifying questions into the host shape. Returns an empty list
 * when any question is malformed, so the request stays unanswerable rather than partial.
 */
export function nativeQuestions(
  value: unknown,
  read: (question: Record<string, unknown>, index: number) => Partial<ExecutionQuestion>,
): ExecutionQuestion[] {
  if (!Array.isArray(value) || !value.length || value.length > 20) return [];
  const questions = value.map((item, index) => {
    const native = read(record(item), index);
    const options = (native.options ?? [])
      .filter((option) => option.label.trim())
      .slice(0, 50)
      .map((option) => ({
        label: option.label.trim().slice(0, 200),
        description: option.description.slice(0, 1000),
      }));
    return {
      id: (native.id ?? "").slice(0, 200),
      header: (native.header ?? "").slice(0, 100),
      question: (native.question ?? "").slice(0, 2000),
      options,
      multiSelect: native.multiSelect === true,
      // A question without choices can only be answered in free text.
      allowsOther: native.allowsOther === true || !options.length,
      secret: native.secret === true,
    };
  });
  const ids = new Set(questions.map((question) => question.id));
  return ids.size === questions.length &&
    questions.every((question) => question.id && (question.question || question.header))
    ? questions
    : [];
}
export const nativeOptions = (value: unknown) =>
  (Array.isArray(value) ? value : []).map((option) => ({
    label: string(record(option)["label"]),
    description: string(record(option)["description"]),
  }));

/** One owned process, a bounded JSON-lines stream, and correlated host requests. */
export function protocolProcess(options: {
  name: string;
  executable: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  jsonrpc?: boolean;
  control?: boolean;
  receive(message: Record<string, unknown>): void | Promise<void>;
}) {
  const child = spawn(options.executable, options.args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const decoder = new StringDecoder("utf8");
  const pending = new Map<
    number,
    {
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  let sequence = 0;
  let buffer = "";
  let stderr = "";
  let closed = false;
  let finishing = false;
  let result: SessionResult | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveDone: (result: SessionResult) => void;
  const done = new Promise<SessionResult>((resolve) => {
    resolveDone = resolve;
  });

  function signal(name: NodeJS.Signals) {
    if (closed || child.pid === undefined) return;
    try {
      if (process.platform === "win32") child.kill(name);
      else process.kill(-child.pid, name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill(name);
    }
  }
  function rejectPending() {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`${options.name} connection closed`));
    }
    pending.clear();
  }
  function finish(value: SessionResult) {
    if (finishing || closed) return;
    finishing = true;
    result = value;
    rejectPending();
    child.stdin.end();
    // A server may keep tool children alive after stdin closes.
    signal("SIGTERM");
    killTimer = setTimeout(() => signal("SIGKILL"), 3_000);
    killTimer.unref();
  }
  function fail(error: unknown) {
    finish({
      ok: false,
      cancelled: false,
      message: clipped(error instanceof Error ? error.message : `${options.name} protocol failed`),
    });
  }
  function send(value: unknown) {
    if (closed || finishing) throw new Error(`${options.name} connection is closed`);
    child.stdin.write(`${JSON.stringify(value)}\n`);
  }
  function request(method: string, params: unknown, timeoutMs = 20_000): Promise<unknown> {
    if (closed || finishing) return Promise.reject(new Error(`${options.name} connection closed`));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs
        ? setTimeout(() => {
            pending.delete(id);
            reject(new Error(`${options.name} ${method} timed out`));
          }, timeoutMs)
        : undefined;
      timer?.unref();
      pending.set(id, { resolve, reject, ...(timer ? { timer } : {}) });
      try {
        send(
          options.control
            ? {
                type: "control_request",
                request_id: `host_${id}`,
                request: { subtype: method, ...record(params) },
              }
            : { ...(options.jsonrpc ? { jsonrpc: "2.0" } : {}), id, method, params },
        );
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error instanceof Error ? error : new Error("Could not send request"));
      }
    });
  }
  function line(value: string) {
    if (!value.trim() || finishing) return;
    if (value.length > 2_000_000) throw new Error(`${options.name} returned an oversized record`);
    const message = record(JSON.parse(value));
    if (options.control && message["type"] === "control_response") {
      const response = record(message["response"]);
      const id = Number(string(response["request_id"]).replace(/^host_/, ""));
      const entry = pending.get(id);
      if (entry) {
        pending.delete(id);
        clearTimeout(entry.timer);
        if (response["subtype"] === "error")
          entry.reject(new Error(string(response["error"]) || "Native control request failed"));
        else entry.resolve(response["response"]);
      }
      return;
    }
    // Provider requests have their own ID space. Never consume one as a reply.
    if (message["method"] === undefined && typeof message["id"] === "number") {
      const entry = pending.get(message["id"]);
      if (entry) {
        pending.delete(message["id"]);
        clearTimeout(entry.timer);
        if (message["error"] !== undefined)
          entry.reject(
            new Error(
              string(record(message["error"])["message"]) || `${options.name} rejected request`,
            ),
          );
        else entry.resolve(message["result"]);
        return;
      }
    }
    Promise.resolve(options.receive(message)).catch(fail);
  }
  child.stdout.on("data", (chunk: Buffer) => {
    if (finishing) return;
    try {
      buffer += decoder.write(chunk);
      let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        line(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
      }
      if (buffer.length > 2_000_000)
        throw new Error(`${options.name} returned an oversized record`);
    } catch (error) {
      fail(error);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-8_000);
  });
  child.stdin.on("error", (error) => {
    if (!finishing) fail(error);
  });
  child.on("error", (error) =>
    fail(new Error(`${options.name} could not start: ${error.message}`)),
  );
  child.on("close", (code) => {
    if (!finishing && buffer.trim()) {
      try {
        line(buffer + decoder.end());
      } catch (error) {
        result = { ok: false, cancelled: false, message: String(error) };
      }
    }
    closed = true;
    clearTimeout(killTimer);
    rejectPending();
    resolveDone(
      result ?? {
        ok: false,
        cancelled: false,
        message: clipped(stderr.trim() || `${options.name} exited before completing (${code})`),
      },
    );
  });
  return {
    send,
    request,
    finish,
    fail,
    done,
    cancel: () => finish({ ok: false, cancelled: true, message: `${options.name} stopped` }),
    ...(child.pid === undefined ? {} : { processId: child.pid }),
  };
}
