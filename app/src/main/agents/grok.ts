import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import type { AgentAdapter, SessionRequest } from "./types.js";
import { acpInitialize, acpPrompt } from "./acp.js";
import { protocolProcess, record, replyLimit, string, clipped } from "./protocol.js";
import { modeEnvironment } from "./boundary.js";
import { fullAccessMode, modeSandboxed, permissionModes } from "../../shared/permission-modes.js";

export function grokEnvironment(): NodeJS.ProcessEnv {
  const extra = [
    join(homedir(), ".local/bin"),
    join(homedir(), ".grok/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const env = {
    ...process.env,
    PATH: [process.env["PATH"], ...extra].filter(Boolean).join(delimiter),
  };
  return env;
}

export function resolveGrokExecutable(env = grokEnvironment()): string {
  for (const directory of (env["PATH"] ?? "").split(delimiter).filter(Boolean)) {
    const path = join(directory, process.platform === "win32" ? "grok.exe" : "grok");
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      /* Try the next PATH entry. */
    }
  }
  return "grok";
}

/** Full Access is Grok's always-approve with its sandbox profile off. */
const nativeMode = (mode: string) => (modeSandboxed(mode) ? mode : "bypassPermissions");
function sandboxProfile(request: SessionRequest) {
  if (request.permissionMode === fullAccessMode) return "off";
  return request.sandbox === "read-only" ? "read-only" : "workspace";
}

export function grokArgs(request: SessionRequest): string[] {
  const args = [
    "--sandbox",
    sandboxProfile(request),
    "--permission-mode",
    nativeMode(request.permissionMode ?? (request.sandbox === "read-only" ? "plan" : "default")),
    "agent",
    "--no-leader",
  ];
  if (request.model) args.push("--model", request.model);
  if (request.effort) args.push("--reasoning-effort", request.effort);
  args.push("stdio");
  return args;
}

/** Grok reports tool results as JSON; show the text the model saw. */
export function grokToolOutput(content: string): string {
  try {
    const result: unknown = JSON.parse(content);
    if (result !== null && typeof result === "object") {
      const record = result as Record<string, unknown>;
      if (typeof record["output_for_prompt"] === "string") return record["output_for_prompt"];
      const file = record["FileContent"];
      if (file !== null && typeof file === "object") {
        const text = (file as Record<string, unknown>)["content"];
        if (typeof text === "string") return text;
      }
    }
  } catch {
    /* Not JSON: show it as is. */
  }
  return content;
}

export const grokAdapter: AgentAdapter = {
  start(request, onEvent) {
    if (process.platform !== "darwin" && process.platform !== "linux")
      throw new Error("Grok's required sandbox is unavailable on this platform.");
    if (request.extraDirectories.length && request.permissionMode !== fullAccessMode)
      onEvent({
        kind: "agent.status",
        message: "Grok's workspace sandbox may deny writes to extra folders and home caches.",
      });
    let mode = request.permissionMode ?? (request.sandbox === "read-only" ? "plan" : "default");
    let sessionId = "";
    let finalMessage = "";
    let modes: unknown[] = [];
    let changing: string | null = null;
    const env = modeEnvironment(grokEnvironment(), mode === fullAccessMode);
    env["GROK_SANDBOX"] = sandboxProfile(request);
    const connection = protocolProcess({
      name: "Grok",
      executable: request.executable ?? resolveGrokExecutable(env),
      args: grokArgs(request),
      cwd: request.cwd,
      env,
      jsonrpc: true,
      async receive(message) {
        const method = string(message["method"]);
        const params = record(message["params"]);
        if (message["id"] !== undefined && method) {
          if (method !== "session/request_permission" || params["sessionId"] !== sessionId) {
            connection.send({
              jsonrpc: "2.0",
              id: message["id"],
              error: {
                code: -32601,
                message: "Host filesystem, terminal, and unknown requests are disabled.",
              },
            });
            return;
          }
          const options = (Array.isArray(params["options"]) ? params["options"] : []).map(record);
          const allow = options.find((value) => value["kind"] === "allow_once");
          const deny = options.find((value) => value["kind"] === "reject_once");
          if (!modeSandboxed(mode) && allow) {
            connection.send({
              jsonrpc: "2.0",
              id: message["id"],
              result: { outcome: { outcome: "selected", optionId: allow["optionId"] } },
            });
            return;
          }
          const tool = record(params["toolCall"]);
          const answer = (await request.permissions?.ask({
            key: String(message["id"]),
            kind: "tool",
            title: string(tool["title"]) || "Grok requests permission",
            detail: clipped(
              string(record(tool["rawInput"])["command"]) ||
                string(tool["title"]) ||
                "Allow this single tool call?",
            ),
            canAllow: Boolean(allow) && mode !== "plan",
          })) ?? { decision: "deny" as const };
          const choice = answer.decision === "allow" && mode !== "plan" ? allow : deny;
          connection.send({
            jsonrpc: "2.0",
            id: message["id"],
            result: {
              outcome: choice
                ? { outcome: "selected", optionId: choice["optionId"] }
                : { outcome: "cancelled" },
            },
          });
          return;
        }
        if (method === "session/update" && params["sessionId"] === sessionId) {
          const update = record(params["update"]);
          const kind = string(update["sessionUpdate"]);
          if (kind === "agent_message_chunk")
            finalMessage = (finalMessage + string(record(update["content"])["text"])).slice(
              0,
              replyLimit(request),
            );
          if (kind === "tool_call")
            onEvent({
              kind: "agent.command_started",
              message: clipped(
                string(update["title"]) ||
                  string(record(update["rawInput"])["command"]) ||
                  "Grok tool",
              ),
            });
          if (kind === "tool_call_update")
            onEvent({
              kind: "agent.command",
              message: clipped(string(update["title"]) || "Grok tool completed"),
            });
          if (
            kind === "current_mode_update" &&
            update["currentModeId"] !== nativeMode(mode) &&
            update["currentModeId"] !== changing
          )
            throw new Error("Grok changed its mode without a host acknowledgement.");
        }
      },
    });
    async function select(next: string) {
      const modeId = nativeMode(next);
      if (!modes.some((value) => record(value)["id"] === modeId))
        throw new Error("Grok did not advertise the requested native mode.");
      changing = modeId;
      try {
        await connection.request("session/set_mode", { sessionId, modeId });
        mode = next;
      } finally {
        changing = null;
      }
    }
    void (async () => {
      const initialized = record(await connection.request("initialize", acpInitialize));
      const capabilities = record(initialized["agentCapabilities"]);
      if (request.resumeSessionId && !capabilities["loadSession"])
        throw new Error("This Grok version cannot load the task's exact saved session.");
      if (request.images?.length && record(capabilities["promptCapabilities"])["image"] !== true)
        throw new Error("This Grok version does not accept images. Update Grok or remove them.");
      const result = record(
        await connection
          .request(request.resumeSessionId ? "session/load" : "session/new", {
            cwd: request.cwd,
            mcpServers: [],
            ...(request.resumeSessionId ? { sessionId: request.resumeSessionId } : {}),
            _meta: {
              yoloMode: nativeMode(mode) === "bypassPermissions",
              autoMode: mode === "auto",
            },
          })
          .catch((error: unknown) => {
            // Grok's sandbox profile is fixed when a session is created.
            if (request.resumeSessionId && error instanceof Error && /sandbox/i.test(error.message))
              throw new Error(
                `Grok would not resume this session with a different sandbox setting. Use the task's earlier mode, or start a new task in this mode. (${error.message})`,
              );
            throw error;
          }),
      );
      sessionId = string(result["sessionId"]) || request.resumeSessionId || "";
      if (!sessionId) throw new Error("Grok did not acknowledge its session.");
      if (request.resumeSessionId && sessionId !== request.resumeSessionId)
        throw new Error("Grok did not resume the requested session.");
      const state = record(result["modes"]);
      if (Array.isArray(state["availableModes"])) {
        modes = state["availableModes"];
        const advertised = permissionModes("grok").map((value) => ({
          ...value,
          available: modes.some((item) => record(item)["id"] === nativeMode(value.id)),
          unavailableReason: modes.some((item) => record(item)["id"] === nativeMode(value.id))
            ? null
            : "Not advertised by this Grok session.",
        }));
        request.permissions?.modes(advertised);
        await select(mode);
      }
      // Grok 1.0.70+ reports no ACP modes; --permission-mode and _meta set the
      // session's mode at launch, and Grok refuses to start without a requested sandbox.
      request.permissions?.ready(mode, modeSandboxed(mode));
      onEvent({ kind: "run.session", message: "Grok session started", sessionId });
      const resultPrompt = record(
        await connection.request("session/prompt", { sessionId, prompt: acpPrompt(request) }, 0),
      );
      if (finalMessage) onEvent({ kind: "agent.message", message: finalMessage });
      connection.finish({
        ok: resultPrompt["stopReason"] === "end_turn",
        cancelled: false,
        message: finalMessage || `Grok turn ended: ${string(resultPrompt["stopReason"])}`,
      });
    })().catch(connection.fail);
    return {
      cancel: connection.cancel,
      done: connection.done,
      ...(connection.processId ? { processId: connection.processId } : {}),
      async setMode(next) {
        if (next === mode) return;
        throw new Error(
          "Stop this Grok turn before changing its native mode. This connection cannot confirm a change to the active turn's policy.",
        );
      },
    };
  },
};
