import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

import type { AgentModel } from "./catalog.js";
import { openCodeMode } from "../../shared/permission-modes.js";
import { acpInitialize, acpPrompt } from "./acp.js";
import { clipped, protocolProcess, record, replyLimit, string } from "./protocol.js";
import type { AgentAdapter } from "./types.js";

function openCodeEnvironment() {
  const paths = [
    process.env["PATH"],
    join(homedir(), ".opencode/bin"),
    join(homedir(), ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  return { ...process.env, PATH: paths.filter(Boolean).join(delimiter) };
}

/** Device-wide discovery must not initialize a session in the active repository. */
export async function listOpenCodeModels(executable = "opencode"): Promise<AgentModel[]> {
  const { stdout } = await promisify(execFile)(executable, ["models", "--standalone"], {
    cwd: homedir(),
    env: openCodeEnvironment(),
    timeout: 20_000,
    maxBuffer: 1_000_000,
  }).catch((error: NodeJS.ErrnoException) => {
    throw new Error(
      error.code === "ENOENT"
        ? "OpenCode was not found. Install OpenCode 2 and retry."
        : "Could not list OpenCode models. Check opencode models --standalone in a terminal.",
      { cause: error },
    );
  });
  const ids = new Set(
    stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((id) => /^[^\s/]+\/\S+$/.test(id)),
  );
  if (!ids.size) throw new Error("No OpenCode models found. Run opencode auth login and refresh.");
  return [...ids].map((id) => ({
    id,
    label: id.replace("/", " / "),
    isDefault: false,
    supportedEfforts: [],
    defaultEffort: null,
  }));
}

function modelOption(response: unknown) {
  const options = record(response)["configOptions"];
  return (Array.isArray(options) ? options : [])
    .map(record)
    .find((option) => option["id"] === "model");
}

const replyTailLength = 1_000;

export const openCodeAdapter: AgentAdapter = {
  start(request, onEvent) {
    if (request.permissionMode !== openCodeMode)
      throw new Error("Choose OpenCode's unsandboxed mode before starting.");
    const replyChunkLimit = replyLimit(request);
    let sessionId = "";
    let cancelling = false;
    let text = "";
    let lastMessage = "";
    function flush(length = text.length) {
      if (!length) return;
      lastMessage = text.slice(0, length);
      text = text.slice(length);
      onEvent({ kind: "agent.message", message: lastMessage });
    }
    const connection = protocolProcess({
      name: "OpenCode",
      executable: request.executable ?? "opencode",
      args: ["acp"],
      cwd: request.cwd,
      env: openCodeEnvironment(),
      jsonrpc: true,
      async receive(message) {
        const method = message["method"];
        const params = record(message["params"]);
        const id = message["id"];
        const active = sessionId && params["sessionId"] === sessionId && !cancelling;
        if (id !== undefined) {
          if (!active || method !== "session/request_permission") {
            connection.send({
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: "Unsupported host request" },
            });
            return;
          }
          const options = (Array.isArray(params["options"]) ? params["options"] : []).map(record);
          const option = (kind: string) =>
            string(options.find((o) => o["kind"] === kind)?.["optionId"]);
          const allow = option("allow_once");
          const tool = record(params["toolCall"]);
          const title = string(tool["title"]) || "OpenCode requests permission";
          const answer =
            allow &&
            (await request.permissions?.ask({
              key: String(id),
              kind: "tool",
              title: clipped(title),
              detail: clipped(
                JSON.stringify(tool["rawInput"] ?? tool["content"] ?? title, null, 2),
              ),
              canAllow: true,
            }));
          if (cancelling) return;
          const optionId = answer && answer.decision === "allow" ? allow : option("reject_once");
          connection.send({
            jsonrpc: "2.0",
            id,
            result: {
              outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" },
            },
          });
          return;
        }
        if (!active || method !== "session/update") return;
        const update = record(params["update"]);
        const kind = update["sessionUpdate"];
        if (kind === "agent_message_chunk" && !record(update["_meta"])["opencode/child-session"]) {
          text += string(record(update["content"])["text"]);
          while (text.length > replyChunkLimit) {
            // Leave room for the last line even when it straddles the size limit.
            let end = Math.min(replyChunkLimit, text.length - replyTailLength);
            const newline = text.lastIndexOf("\n", end - 1);
            if (newline >= end - replyTailLength) end = newline + 1;
            const next = text.charCodeAt(end);
            if (next >= 0xdc00 && next <= 0xdfff) end--;
            flush(end);
          }
        }
        if (
          kind === "tool_call" ||
          (kind === "tool_call_update" &&
            ["completed", "failed"].includes(string(update["status"])))
        ) {
          flush();
          onEvent({
            kind: kind === "tool_call" ? "agent.command_started" : "agent.command",
            message: clipped(string(update["title"]) || "OpenCode tool"),
          });
        }
      },
    });
    async function run() {
      const init = record(await connection.request("initialize", acpInitialize));
      const capabilities = record(init["agentCapabilities"]);
      const sessions = record(capabilities["sessionCapabilities"]);
      const resume = request.resumeSessionId;
      if (resume && !sessions["resume"])
        throw new Error("Update OpenCode to resume this task's saved session.");
      if (request.extraDirectories.length && !sessions["additionalDirectories"])
        throw new Error("Update OpenCode to support additional directories.");
      if (request.images?.length && record(capabilities["promptCapabilities"])["image"] !== true)
        throw new Error("This OpenCode version cannot receive images.");
      const result = record(
        await connection.request(
          resume ? "session/resume" : "session/new",
          {
            cwd: request.cwd,
            mcpServers: [],
            additionalDirectories: request.extraDirectories,
            ...(resume ? { sessionId: resume } : {}),
          },
          60_000,
        ),
      );
      sessionId = string(result["sessionId"]) || resume || "";
      if (!sessionId || (resume && sessionId !== resume))
        throw new Error("OpenCode did not open the requested session.");
      const option = modelOption(result);
      let model = string(option?.["currentValue"]);
      if (request.model) {
        const choices = option?.["options"];
        if (
          !Array.isArray(choices) ||
          !choices.some((choice) => record(choice)["value"] === request.model)
        )
          throw new Error(
            "OpenCode model " +
              request.model +
              " is unavailable in this folder. Check your connection and refresh models.",
          );
        const selected = await connection.request("session/set_config_option", {
          sessionId,
          configId: "model",
          value: request.model,
        });
        model = string(modelOption(selected)?.["currentValue"]);
        if (model !== request.model)
          throw new Error("OpenCode did not confirm the selected model.");
      }
      if (cancelling) return;
      request.permissions?.ready(openCodeMode, false);
      onEvent({
        kind: "run.session",
        message: "OpenCode session started with " + (model || "CLI default"),
        sessionId,
      });
      const turn = record(
        await connection.request("session/prompt", { sessionId, prompt: acpPrompt(request) }, 0),
      );
      if (cancelling) return;
      flush();
      const usage = record(turn["usage"]);
      const count = (key: string) => (typeof usage[key] === "number" ? usage[key] : 0);
      const input = count("inputTokens") + count("cachedReadTokens") + count("cachedWriteTokens");
      const output = count("outputTokens");
      if (input || output)
        onEvent({
          kind: "run.usage",
          message: "OpenCode usage updated",
          tokens: { input, output, total: input + output },
        });
      const ok = turn["stopReason"] === "end_turn";
      if (sessions["close"])
        await connection.request("session/close", { sessionId }, 3000).catch(() => {});
      if (!cancelling)
        connection.finish({
          ok,
          cancelled: false,
          message:
            ok && lastMessage ? lastMessage : "OpenCode turn ended: " + string(turn["stopReason"]),
        });
    }
    void run().catch((error: unknown) => {
      if (!cancelling) connection.fail(error);
    });
    return {
      done: connection.done,
      ...(connection.processId ? { processId: connection.processId } : {}),
      cancel() {
        if (cancelling) return;
        cancelling = true;
        if (!sessionId) return connection.cancel();
        try {
          connection.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
        } catch {
          return connection.cancel();
        }
        void connection
          .request("session/close", { sessionId }, 2000)
          .catch(() => {})
          .finally(connection.cancel);
      },
    };
  },
};
