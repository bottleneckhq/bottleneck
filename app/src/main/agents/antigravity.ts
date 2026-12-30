import { accessSync, constants, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import type { AgentAdapter, SessionRequest, SessionResult } from "./types.js";
import { acpInitialize, acpPrompt } from "./acp.js";
import { credentialPaths, inside, modeEnvironment } from "./boundary.js";
import { clipped, protocolProcess, record, replyLimit, string } from "./protocol.js";
import { fullAccessMode, modeSandboxed, permissionModes } from "../../shared/permission-modes.js";

export function antigravityEnvironment(): NodeJS.ProcessEnv {
  const extra = [join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  return {
    ...process.env,
    PATH: [process.env["PATH"], ...extra].filter(Boolean).join(delimiter),
  };
}

export function resolveAntigravityExecutable(env = antigravityEnvironment()): string {
  for (const directory of (env["PATH"] ?? "").split(delimiter).filter(Boolean)) {
    const path = join(directory, process.platform === "win32" ? "agy.exe" : "agy");
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      /* Try the next PATH entry. */
    }
  }
  return "agy";
}

/** Google Cloud sign-in needs these; agy has no other way to receive them. */
const signInVariables = [
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
];
function runEnvironment(fullAccess: boolean): NodeJS.ProcessEnv {
  const base = antigravityEnvironment();
  const env = modeEnvironment(base, fullAccess);
  for (const key of signInVariables) if (base[key] !== undefined) env[key] = base[key];
  return env;
}

/** Full Access is agy's default mode with its permission checks and sandbox off. */
const nativeMode = (mode: string) => (modeSandboxed(mode) ? mode : "default");

export function antigravityArgs(request: SessionRequest): string[] {
  // --dangerously-skip-permissions also disables --sandbox, so they never combine.
  return [
    "acp",
    request.permissionMode === fullAccessMode ? "--dangerously-skip-permissions" : "--sandbox",
    ...request.extraDirectories.flatMap((directory) => ["--add-dir", directory]),
  ];
}

/**
 * agy silently runs without its sandbox when it is unavailable or overridden, so
 * a sandboxed mode must be refused before launch.
 */
function requireSandbox() {
  try {
    accessSync("/usr/bin/sandbox-exec", constants.X_OK);
  } catch {
    throw new Error("Antigravity's required sandbox is unavailable on this computer.");
  }
  let settings: unknown;
  try {
    const path = join(homedir(), ".gemini/antigravity-cli/settings.json");
    settings = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(
      "Could not read Antigravity's settings.json to confirm its sandbox stays enabled.",
      { cause: error },
    );
  }
  if (record(settings)["toolPermission"] === "always-proceed")
    throw new Error(
      'Antigravity\'s settings.json sets toolPermission to "always-proceed", which turns off its sandbox. Change it, or use Full Access.',
    );
}

/** Returns why an approval would leave the boundary, or null when it may be offered. */
export function outsideBoundary(
  toolCall: Record<string, unknown>,
  request: Pick<SessionRequest, "cwd" | "extraDirectories">,
  mode: string,
): string | null {
  const kind = string(toolCall["kind"]);
  const inputs = [record(toolCall["rawInput"]), record(toolCall["args"])];
  // The approval looks like any other command; only this flag marks the escape.
  if (inputs.some((input) => "BypassSandbox" in input && input["BypassSandbox"] !== false))
    return "This command would run outside the sandbox. Use Full Access to allow it.";
  if (mode === "plan" && !["execute", "read", "search", "fetch"].includes(kind))
    return "Plan mode cannot change files.";
  if (kind === "execute") return null;
  const paths = [
    ...inputs.map((input) => input["Path"]),
    ...[toolCall["locations"], toolCall["content"]].flatMap((list) =>
      Array.isArray(list) ? list.map((item) => record(item)["path"]) : [],
    ),
  ]
    .map(string)
    .filter(Boolean)
    .map((path) => resolve(request.cwd, path));
  if (["edit", "delete", "move"].includes(kind)) {
    const roots = [request.cwd, ...request.extraDirectories];
    if (!paths.length || paths.some((path) => !roots.some((root) => inside(path, root))))
      return "This change is outside the project's folders.";
  }
  if (paths.some((path) => credentialPaths().some((root) => inside(path, root))))
    return "This would access a credentials folder.";
  return null;
}

export const antigravityAdapter: AgentAdapter = {
  start(request, onEvent) {
    if (process.platform !== "darwin")
      throw new Error("Antigravity is only supported on macOS for now.");
    const mode = request.permissionMode ?? (request.sandbox === "read-only" ? "plan" : "default");
    if (!permissionModes("antigravity").some((value) => value.id === mode))
      throw new Error("The selected Antigravity mode is not supported.");
    if (modeSandboxed(mode)) requireSandbox();
    const env = runEnvironment(mode === fullAccessMode);
    let sessionId = "";
    let finalMessage = "";
    let cancelling = false;
    /** agy ends its turn, reporting success, after a request is denied. */
    let denied: "none" | "silent" | "noted" = "none";

    const connection = protocolProcess({
      name: "Antigravity",
      executable: request.executable ?? resolveAntigravityExecutable(env),
      args: antigravityArgs({ ...request, permissionMode: mode }),
      cwd: request.cwd,
      env,
      jsonrpc: true,
      async receive(message) {
        const method = string(message["method"]);
        const params = record(message["params"]);
        if (message["id"] !== undefined && method) {
          if (
            method !== "session/request_permission" ||
            !sessionId ||
            params["sessionId"] !== sessionId
          ) {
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
          await permission(message["id"], params);
          return;
        }
        if (method === "session/update" && sessionId && params["sessionId"] === sessionId)
          update(record(params["update"]));
      },
    });

    async function permission(id: unknown, params: Record<string, unknown>) {
      const options = (Array.isArray(params["options"]) ? params["options"] : []).map(record);
      const allow = options.find((value) => value["kind"] === "allow_once");
      const deny = options.find((value) => value["kind"] === "reject_once");
      const reply = (choice: Record<string, unknown> | undefined) =>
        connection.send({
          jsonrpc: "2.0",
          id,
          result: {
            outcome: choice
              ? { outcome: "selected", optionId: choice["optionId"] }
              : { outcome: "cancelled" },
          },
        });
      if (!modeSandboxed(mode) && allow) return reply(allow);
      const tool = record(params["toolCall"]);
      const refusal = outsideBoundary(tool, request, mode);
      const title = string(tool["title"]) || "Antigravity requests permission";
      const command = string(record(tool["rawInput"])["CommandLine"]);
      const changes = (Array.isArray(tool["content"]) ? tool["content"] : [])
        .map(record)
        .filter((item) => item["type"] === "diff")
        .map((item) => `${string(item["path"])}\n${string(item["newText"])}`);
      const canAllow = Boolean(allow) && refusal === null;
      const answer = (await request.permissions?.ask({
        key: String(id),
        kind: "tool",
        title,
        detail: clipped(
          [refusal, command || changes.join("\n\n") || title].filter(Boolean).join("\n\n"),
        ),
        canAllow,
      })) ?? { decision: "deny" as const };
      if (cancelling) return;
      if (answer.decision === "allow" && canAllow) return reply(allow);
      denied = answer.note?.trim() ? "noted" : "silent";
      reply(deny);
    }

    function update(value: Record<string, unknown>) {
      const kind = string(value["sessionUpdate"]);
      const title = string(value["title"]) || "Antigravity tool";
      if (kind === "agent_message_chunk") {
        finalMessage = (finalMessage + string(record(value["content"])["text"])).slice(
          0,
          replyLimit(request),
        );
        denied = "none";
      }
      if (kind === "tool_call") onEvent({ kind: "agent.command_started", message: clipped(title) });
      if (kind === "tool_call_update" && ["completed", "failed"].includes(string(value["status"])))
        onEvent({ kind: "agent.command", message: clipped(title) });
      if (kind === "current_mode_update" && value["currentModeId"] !== nativeMode(mode))
        throw new Error("Antigravity changed its mode without a host acknowledgement.");
    }

    /** Closing first lets agy save the conversation before the process is signalled. */
    async function close(result: SessionResult) {
      if (sessionId)
        await connection.request("session/close", { sessionId }, 3_000).catch(() => {});
      connection.finish(result);
    }

    async function run() {
      const initialized = record(await connection.request("initialize", acpInitialize));
      const capabilities = record(initialized["agentCapabilities"]);
      if (
        request.resumeSessionId &&
        record(capabilities["sessionCapabilities"])["resume"] === undefined
      )
        throw new Error("This Antigravity version cannot resume the task's exact saved session.");
      if (request.images?.length && record(capabilities["promptCapabilities"])["image"] !== true)
        throw new Error(
          "This Antigravity version does not accept images. Update Antigravity or remove them.",
        );
      const result = record(
        await connection.request(
          request.resumeSessionId ? "session/resume" : "session/new",
          {
            cwd: request.cwd,
            mcpServers: [],
            ...(request.resumeSessionId ? { sessionId: request.resumeSessionId } : {}),
          },
          60_000,
        ),
      );
      const id = string(result["sessionId"]) || request.resumeSessionId || "";
      if (!id) throw new Error("Antigravity did not acknowledge its session.");
      if (request.resumeSessionId && id !== request.resumeSessionId)
        throw new Error("Antigravity opened a different session.");

      const available = record(result["modes"])["availableModes"];
      const modes = (Array.isArray(available) ? available : []).map((item) => record(item)["id"]);
      request.permissions?.modes(
        permissionModes("antigravity").map((value) => {
          const found = modes.includes(nativeMode(value.id));
          return {
            ...value,
            available: found,
            unavailableReason: found ? null : "Not advertised by this Antigravity session.",
          };
        }),
      );
      if (!modes.includes(nativeMode(mode)))
        throw new Error("Antigravity did not advertise the requested native mode.");
      // A resumed session restores neither, so both are set on every turn.
      await connection.request("session/set_mode", { sessionId: id, modeId: nativeMode(mode) });
      if (request.model)
        await connection.request("session/set_model", { sessionId: id, modelId: request.model });
      sessionId = id;
      request.permissions?.ready(mode, modeSandboxed(mode));
      onEvent({ kind: "run.session", message: "Antigravity session started", sessionId });

      const turn = record(
        await connection.request("session/prompt", { sessionId, prompt: acpPrompt(request) }, 0),
      );
      if (cancelling) return;
      const usage = record(turn["usage"]);
      const count = (key: string) => (typeof usage[key] === "number" ? usage[key] : 0);
      const input = count("inputTokens") + count("cachedReadTokens") + count("cachedWriteTokens");
      const output = count("outputTokens");
      if (input || output)
        onEvent({
          kind: "run.usage",
          message: "Antigravity usage updated",
          tokens: { input, output, total: input + output },
        });
      if (finalMessage) onEvent({ kind: "agent.message", message: finalMessage });
      const ended = turn["stopReason"] === "end_turn";
      // A note is queued as the next reply, so only a bare denial needs the user.
      const stopped = ended && denied === "silent";
      await close({
        ok: ended && !stopped,
        cancelled: false,
        message: stopped
          ? "Antigravity stopped after a request was denied. Reply to continue."
          : finalMessage || `Antigravity turn ended: ${string(turn["stopReason"])}`,
      });
    }
    void run().catch((error: unknown) => {
      if (cancelling) return;
      connection.fail(
        error instanceof Error && /authentication required/i.test(error.message)
          ? new Error("Antigravity is not signed in. Run agy in a terminal to sign in.")
          : error,
      );
    });

    return {
      cancel() {
        if (cancelling) return;
        cancelling = true;
        if (!sessionId) return connection.cancel();
        try {
          connection.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
        } catch {
          /* Already closing. */
        }
        void connection
          .request("session/close", { sessionId }, 2_000)
          .catch(() => {})
          .finally(connection.cancel);
      },
      done: connection.done,
      ...(connection.processId ? { processId: connection.processId } : {}),
      async setMode(next) {
        if (next === mode) return;
        throw new Error("Stop this Antigravity turn before changing its mode.");
      },
    };
  },
};
