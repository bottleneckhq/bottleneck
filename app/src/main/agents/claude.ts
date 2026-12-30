import { accessSync, constants, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { claudeObservation } from "./cache.js";
import { uuidv7 } from "#schema";

import { claudeModelVersion } from "../../shared/claude-models.js";
import { fullAccessMode, modeSandboxed, permissionModes } from "../../shared/permission-modes.js";
import type { AgentAdapter, SessionRequest } from "./types.js";
import {
  protocolProcess,
  record,
  string,
  clipped,
  replyLimit,
  nativeOptions,
  nativeQuestions,
} from "./protocol.js";
import { canonical, credentialPaths, inside, modeEnvironment } from "./boundary.js";
import { resolve } from "node:path";

/** Runs with no chosen model use the newest Opus. */
export const claudeDefaultModel = "opus";

export function claudeEnvironment(): NodeJS.ProcessEnv {
  const extra = [join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const env = {
    ...process.env,
    PATH: [process.env["PATH"], ...extra].filter(Boolean).join(delimiter),
  };
  return env;
}

export function resolveClaudeExecutable(env = claudeEnvironment()): string {
  for (const directory of (env["PATH"] ?? "").split(delimiter).filter(Boolean)) {
    const path = join(directory, process.platform === "win32" ? "claude.exe" : "claude");
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      /* Try the next PATH entry. */
    }
  }
  return "claude";
}

/** Full Access is Claude's Bypass permissions without Bottleneck's sandbox or host boundary. */
const nativeMode = (mode: string) => (modeSandboxed(mode) ? mode : "bypassPermissions");

/** A side question isn't planning anything, so Plan mode would only get in the way of an answer. */
const startingMode = (request: SessionRequest) =>
  request.permissionMode ?? (request.sandbox === "read-only" && !request.aside ? "plan" : "manual");

/** What a side question may use. Bash is also limited by the sandbox and Claude's own checks. */
const asideTools = new Set([
  "Bash",
  "Glob",
  "Grep",
  "LS",
  "LSP",
  "NotebookRead",
  "Read",
  "ToolSearch",
  "WebFetch",
  "WebSearch",
]);

/** A run with its own memory must not also read or write Claude's. */
function sessionEnvironment(request: SessionRequest, fullAccess: boolean): NodeJS.ProcessEnv {
  const env = modeEnvironment(claudeEnvironment(), fullAccess);
  return request.providerMemory === false ? { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } : env;
}

export function claudeArgs(request: SessionRequest): string[] {
  const fullAccess = request.permissionMode === fullAccessMode;
  const args = [
    "--print",
    "--verbose",
    "--output-format",
    "stream-json",
    "--input-format",
    "stream-json",
    "--permission-prompts",
    "host",
    // Claude offers AskUserQuestion and ExitPlanMode only when stdio answers its prompts.
    "--permission-prompt-tool",
    "stdio",
    "--permission-mode",
    nativeMode(startingMode(request)),
    "--settings",
    JSON.stringify({
      disableAllHooks: false,
      sandbox: fullAccess
        ? { enabled: false }
        : {
            enabled: true,
            failIfUnavailable: true,
            // Claude may retry a blocked command outside the sandbox; the host hook asks the user
            // in every sandboxed mode. Plan never leaves the sandbox.
            allowUnsandboxedCommands: request.sandbox !== "read-only",
            autoAllowBashIfSandboxed: false,
            excludedCommands: [],
            filesystem: {
              denyRead: credentialPaths(),
              ...(request.sandbox === "read-only"
                ? { denyWrite: [request.cwd, ...request.extraDirectories] }
                : {}),
            },
          },
    }),
  ];
  // Plan keeps Claude's native tools; the sandbox and host hook block source writes.
  if (request.sandbox !== "read-only" || request.aside)
    for (const directory of request.extraDirectories) args.push("--add-dir", directory);
  if (request.sandbox !== "read-only") {
    // Claude refuses a live switch to bypassPermissions unless launch offered it.
    args.push("--allow-dangerously-skip-permissions");
  }
  const model = request.model || claudeDefaultModel;
  args.push("--model", model);
  const effort = request.effort || claudeEffort(model);
  if (effort) args.push("--effort", effort);
  // Claude records its system prompt when a session starts, so on resume this waits for compaction.
  if (request.instructions) args.push("--append-system-prompt", request.instructions);
  if (request.resumeSessionId) args.push("--resume", request.resumeSessionId);
  if (request.forkAt || request.copySession) args.push("--fork-session");
  if (request.forkAt) args.push("--resume-session-at", request.forkAt);
  return args;
}

/** Images go before the text, as Claude recommends. */
export function claudeContent(request: Pick<SessionRequest, "prompt" | "images">) {
  if (!request.images?.length) return request.prompt;
  return [
    ...request.images.map((image) => ({
      type: "image",
      source: {
        type: "base64",
        media_type: image.mediaType,
        data: readFileSync(image.path).toString("base64"),
      },
    })),
    ...(request.prompt ? [{ type: "text", text: request.prompt }] : []),
  ];
}

/** Claude saves plan files here unless the user moved its config directory. */
function claudePlans(): string {
  return join(process.env["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude"), "plans");
}
const isPlanFile = (path: string) =>
  Boolean(path) && path.endsWith(".md") && inside(path, claudePlans());

/** The app's fixed default; models without effort levels (and unknown ids) get none. */
export function claudeEffort(model: string): string | null {
  // Haiku gained effort levels in version 5. A bare alias doesn't say which version runs.
  if (model === "haiku" || /^claude-haiku-[1-4](?!\d)/.test(model)) return null;
  return claudeModelVersion(model) || ["fable", "opus", "sonnet"].includes(model) ? "high" : null;
}

export const claudeAdapter: AgentAdapter = {
  start(request, onEvent) {
    if (request.compact && !request.resumeSessionId)
      throw new Error("Compaction needs an existing Claude session.");
    if (process.platform === "win32")
      throw new Error(
        "Claude's required sandbox is unavailable on native Windows. Use a supported environment.",
      );
    let mode = startingMode(request);
    let ready = false;
    let finalMessage = "";
    let compacted = false;
    let autoSupported = true;
    // Claude echoes this on the result for Bottleneck's prompt; results for its own queued
    // notices (such as stopped background agents on resume) carry other ids.
    const promptId = uuidv7();
    let answered = false;
    // Background agents report back in a later turn of this process, so the run stays open.
    // Shell and Monitor tasks can run indefinitely and still end with the run.
    const seenResponses = new Set<string>();
    let activeSession = "";
    const agents = new Set<string>();
    const roots = [request.cwd, ...request.extraDirectories].map(canonical);
    // A plan run cannot write, so approving one resumes the session in the chosen mode.
    async function reviewPlan(key: string, args: Record<string, unknown>) {
      let plan = string(args["plan"]);
      const file = string(args["planFilePath"]);
      if (!plan && isPlanFile(file))
        try {
          plan = readFileSync(file, "utf8");
        } catch {
          /* Claude's earlier messages still describe the plan. */
        }
      if (plan) onEvent({ kind: "agent.message", message: clipped(plan) });
      const choices = permissionModes("claude").filter(
        (value) =>
          value.id === "manual" ||
          value.id === "acceptEdits" ||
          (value.id === "auto" && autoSupported) ||
          value.id === "bypassPermissions" ||
          value.id === fullAccessMode,
      );
      const keep = "Keep planning";
      const approval = (label: string) => `Approve with ${label}`;
      const answer = (await request.permissions?.ask({
        key,
        kind: "question",
        title: "Claude finished planning",
        detail: clipped(plan || "Approve Claude's plan?"),
        canAllow: false,
        questions: [
          {
            id: "plan",
            header: "Plan",
            question: "Approve this plan and start implementing?",
            options: [
              ...choices.map((value) => ({
                label: approval(value.label),
                description: value.description,
              })),
              {
                label: keep,
                description: "Stay in Plan mode. Type feedback in the reply box to revise it.",
              },
            ],
            multiSelect: false,
            allowsOther: true,
            secret: false,
          },
        ],
        planModes: Object.fromEntries(choices.map((value) => [approval(value.label), value.id])),
      })) ?? { decision: "deny" as const };
      const reply = answer.decision === "allow" ? (answer.answers?.["plan"]?.[0] ?? "") : "";
      const approved = choices.find((value) => reply === approval(value.label));
      if (approved) request.permissions?.approvePlan(approved.id);
      return {
        behavior: "deny",
        message: approved
          ? `The user approved this plan. Bottleneck will resume this session in ${approved.label} mode, where you can make changes, and send the go-ahead as the next message. End your turn now without calling more tools or repeating the plan.`
          : reply && reply !== keep
            ? `The user wants changes before approving the plan: ${reply}`
            : answer.note ||
              "The user wants to keep planning. Refine the plan or ask what to change.",
      };
    }
    // One command the sandbox blocked, retried with full access only if the user allows it.
    async function reviewUnsandboxed(key: string, args: Record<string, unknown>) {
      const answer = (await request.permissions?.ask({
        key,
        kind: "tool",
        title: "Run outside the sandbox (full access to this computer)",
        detail: clipped(
          [string(args["description"]), string(args["command"])].filter(Boolean).join("\n\n"),
        ),
        canAllow: true,
      })) ?? { decision: "deny" as const };
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          ...(answer.decision === "allow"
            ? { permissionDecision: "allow" }
            : {
                permissionDecision: "deny",
                permissionDecisionReason:
                  answer.note ||
                  "The user declined running this outside the sandbox. Find a way that works inside it, or ask the user.",
              }),
        },
      };
    }
    const controls = protocolProcess({
      name: "Claude",
      executable: request.executable ?? resolveClaudeExecutable(),
      args: claudeArgs(request),
      cwd: request.cwd,
      env: sessionEnvironment(request, mode === fullAccessMode),
      control: true,
      async receive(event) {
        if (event["type"] === "control_cancel_request") {
          request.permissions?.expire(string(event["request_id"]));
          return;
        }
        if (event["type"] === "control_request") {
          const id = string(event["request_id"]);
          const input = record(event["request"]);
          const respond = (response: unknown) =>
            controls.send({
              type: "control_response",
              response: { subtype: "success", request_id: id, response },
            });
          if (input["subtype"] === "hook_callback") {
            const hook = record(input["input"]);
            const tool = string(hook["tool_name"]);
            const args = record(hook["tool_input"]);
            const target =
              string(args["file_path"]) || string(args["notebook_path"]) || string(args["path"]);
            const path = target ? resolve(request.cwd, target) : "";
            const fileWrite = /^(Write|Edit|MultiEdit|NotebookEdit)$/i.test(tool);
            // Plan mode may write only Claude's own plan file.
            const planFile = mode === "plan" && tool !== "NotebookEdit" && isPlanFile(path);
            const unsandboxed = args["dangerouslyDisableSandbox"] === true;
            // Mode changes go through Bottleneck so the badge and sandbox stay accurate.
            const reason = request.compact
              ? "Context compaction does not require tools."
              : request.noTools
                ? "Answer from the conversation without tools."
                : request.aside && (unsandboxed || !asideTools.has(tool))
                  ? "A side question can only read. Answer with what you can find that way."
                  : tool === "EnterPlanMode"
                    ? "Bottleneck sets Plan mode. Ask the user to switch this task to Plan mode."
                    : tool === "ExitPlanMode" && mode !== "plan"
                      ? "This task is not in Plan mode."
                      : modeSandboxed(mode) &&
                          ((unsandboxed && (mode === "plan" || tool !== "Bash")) ||
                            (path && credentialPaths().some((root) => inside(path, root))) ||
                            (fileWrite &&
                              !planFile &&
                              (!path ||
                                mode === "plan" ||
                                !roots.some((root) => inside(path, root)))))
                        ? "Bottleneck keeps this action outside the permitted sandbox boundary."
                        : "";
            // Hooks run before Claude's own mode checks, so Auto and Bypass cannot skip this ask.
            if (!reason && unsandboxed && modeSandboxed(mode)) {
              respond(await reviewUnsandboxed(id, args));
              return;
            }
            respond(
              reason
                ? {
                    hookSpecificOutput: {
                      hookEventName: "PreToolUse",
                      permissionDecision: "deny",
                      permissionDecisionReason: reason,
                    },
                  }
                : {},
            );
            return;
          }
          if (input["subtype"] !== "can_use_tool") {
            controls.send({
              type: "control_response",
              response: { subtype: "error", request_id: id, error: "Unsupported host request" },
            });
            return;
          }
          const args = record(input["input"]);
          const tool = string(input["tool_name"]);
          if (request.aside) {
            // Claude only asks when it can't tell that a command just reads.
            respond({
              behavior: "deny",
              message:
                "Nobody can approve this in a side question. Use Read, or one simple command that only reads, such as grep or git log, without substitutions or pipes.",
            });
            return;
          }
          if (tool === "ExitPlanMode" && mode === "plan" && request.proposal === "required") {
            respond({
              behavior: "deny",
              message:
                "The user asked for a list of tasks, not a plan to approve. End your reply with the list instead.",
            });
            return;
          }
          if (tool === "ExitPlanMode" && mode === "plan") {
            respond(await reviewPlan(id, args));
            return;
          }
          const question = tool === "AskUserQuestion";
          const canAllow =
            !question &&
            tool !== "ExitPlanMode" &&
            tool !== "EnterPlanMode" &&
            (args["dangerouslyDisableSandbox"] !== true ||
              !modeSandboxed(mode) ||
              (tool === "Bash" && mode !== "plan"));
          // Claude can still ask about a few protected actions while bypassing permissions.
          if (canAllow && !modeSandboxed(mode)) {
            respond({ behavior: "allow", updatedInput: args });
            return;
          }
          const native = Array.isArray(args["questions"]) ? (args["questions"] as unknown[]) : [];
          // Claude always offers free text beside its choices.
          const questions = question
            ? nativeQuestions(native, (value, index) => ({
                id: String(index + 1),
                header: string(value["header"]),
                question: string(value["question"]),
                options: nativeOptions(value["options"]),
                multiSelect: value["multiSelect"] === true,
                allowsOther: true,
              }))
            : [];
          const answer = (await request.permissions?.ask({
            key: id,
            kind: question ? "question" : "tool",
            title: question
              ? "Claude needs an answer"
              : string(input["title"]) || tool || "Claude requests permission",
            detail: clipped(
              string(args["command"]) ||
                string(args["file_path"]) ||
                string(args["url"]) ||
                string(input["description"]) ||
                (question
                  ? questions.map((value) => value.question || value.header).join("\n") ||
                    "This native question needs a structured answer. Skip it, or stop and send a follow-up."
                  : "Allow this single tool call?"),
            ),
            canAllow,
            ...(questions.length ? { questions } : {}),
          })) ?? { decision: "deny" as const };
          const answers = answer.answers;
          respond(
            answer.decision === "allow" && canAllow
              ? { behavior: "allow", updatedInput: args }
              : question && answer.decision === "allow" && answers && questions.length
                ? {
                    behavior: "allow",
                    // Claude reads answers keyed by the original question text.
                    updatedInput: {
                      ...args,
                      answers: Object.fromEntries(
                        questions.map((value, index) => [
                          string(record(native[index])["question"]),
                          (answers[value.id] ?? []).join(", "),
                        ]),
                      ),
                    },
                  }
                : { behavior: "deny", message: answer.note || "User declined this action." },
          );
          return;
        }
        if (event["type"] === "system" && event["subtype"] === "init") {
          const sessionId = string(event["session_id"]);
          // A copy gets its own ID.
          const copies = Boolean(request.forkAt || request.copySession);
          if (!copies && request.resumeSessionId && sessionId !== request.resumeSessionId)
            throw new Error("Claude did not resume the requested session.");
          if (
            event["permissionMode"] &&
            event["permissionMode"] !== nativeMode(mode) &&
            !(mode === "manual" && event["permissionMode"] === "default")
          )
            throw new Error("Claude did not activate the requested permission mode.");
          ready = true;
          request.permissions?.ready(mode, modeSandboxed(mode));
          const tools = Array.isArray(event["tools"]) ? event["tools"].map(string) : [];
          if (mode === "plan" && tools.length && !tools.includes("ExitPlanMode"))
            onEvent({
              kind: "agent.status",
              message:
                "This Claude version did not offer plan approval. Switch this task out of Plan mode yourself when the plan is ready.",
            });
          if (copies && sessionId === request.resumeSessionId)
            throw new Error("Claude did not copy the session. Update Claude Code and try again.");
          activeSession = sessionId;
          const model = string(event["model"]).trim();
          if (sessionId)
            onEvent({
              kind: "run.session",
              message: model
                ? `Claude session started with ${clipped(model)}`
                : "Claude session started",
              sessionId,
              ...(model ? { model } : {}),
            });
        } else if (
          event["type"] === "system" &&
          event["subtype"] === "compact_boundary" &&
          !event["parent_tool_use_id"]
        ) {
          compacted = true;
          onEvent({ kind: "agent.context_compacted", message: "Context compacted" });
        } else if (event["type"] === "system" && event["subtype"] === "task_started") {
          const task = string(event["task_type"]);
          if (task === "local_agent" || task === "local_workflow")
            agents.add(string(event["task_id"]));
        } else if (event["type"] === "system" && event["subtype"] === "task_notification") {
          agents.delete(string(event["task_id"]));
        } else if (event["type"] === "system" && event["subtype"] === "task_updated") {
          if (/^(completed|failed|stopped|killed)$/.test(string(record(event["patch"])["status"])))
            agents.delete(string(event["task_id"]));
        } else if (event["type"] === "assistant") {
          const message = record(event["message"]);
          const id = string(message["id"]);
          if (
            !event["parent_tool_use_id"] &&
            !event["isSidechain"] &&
            !event["error"] &&
            !event["isApiErrorMessage"] &&
            (!event["session_id"] || event["session_id"] === activeSession) &&
            !seenResponses.has(id)
          ) {
            const cache = claudeObservation(message);
            if (cache) {
              if (id) seenResponses.add(id);
              onEvent({ kind: "session.cache", message: "", cache });
            }
          }
          for (const value of Array.isArray(record(event["message"])["content"])
            ? (record(event["message"])["content"] as unknown[])
            : []) {
            const block = record(value);
            if (block["type"] === "text") {
              finalMessage = string(block["text"]).slice(0, replyLimit(request));
              onEvent({ kind: "agent.message", message: finalMessage });
            }
            if (block["type"] === "tool_use") {
              const input = record(block["input"]);
              onEvent({
                kind: "agent.command_started",
                message: clipped(
                  `${string(block["name"])}: ${string(input["command"]) || string(input["file_path"])}`,
                ),
              });
            }
          }
        } else if (event["type"] === "result") {
          const failed = event["subtype"] !== "success" || event["is_error"] === true;
          const echoed = [
            ...(Array.isArray(event["user_message_uuids"])
              ? event["user_message_uuids"].map(string)
              : []),
            string(event["user_message_uuid"]),
          ].filter(Boolean);
          // Older CLIs echo no ids; follow-up turns started by Claude's own notices carry none.
          if (!failed && !answered && echoed.length && !echoed.includes(promptId)) return;
          if (request.compact) {
            controls.finish({
              ok: !failed && compacted,
              cancelled: false,
              message: clipped(
                string(event["result"]) ||
                  (compacted && !failed
                    ? "Context compacted"
                    : "Claude did not compact the context."),
              ),
            });
            return;
          }
          answered = true;
          const queued =
            typeof event["queued_turn_count"] === "number" ? event["queued_turn_count"] : 0;
          const waiting = !failed && (agents.size > 0 || queued > 0);
          const message = (
            string(event["result"]) ||
            finalMessage ||
            (waiting ? "" : "Claude completed")
          ).slice(0, replyLimit(request));
          if (message && message !== finalMessage) onEvent({ kind: "agent.message", message });
          const usage = record(event["usage"]);
          const count = (key: string) =>
            typeof usage[key] === "number" && Number.isSafeInteger(usage[key]) && usage[key] >= 0
              ? (usage[key] as number)
              : 0;
          const input =
              count("input_tokens") +
              count("cache_read_input_tokens") +
              count("cache_creation_input_tokens"),
            output = count("output_tokens");
          const cost = event["total_cost_usd"];
          onEvent({
            kind: "run.usage",
            message: "Claude turn completed",
            tokens: { input, output, total: input + output },
            ...(typeof cost === "number" && Number.isFinite(cost) && cost >= 0
              ? { costUsd: cost }
              : {}),
          });
          if (waiting) {
            // The next turn's text becomes the final message.
            finalMessage = "";
            onEvent({
              kind: "agent.status",
              message: agents.size
                ? `Waiting for ${agents.size} background ${agents.size === 1 ? "agent" : "agents"} to finish`
                : "Claude is continuing with queued messages",
            });
            return;
          }
          const errors = Array.isArray(event["errors"])
            ? event["errors"].map(string).join("; ")
            : "";
          controls.finish({
            ok: ready && event["subtype"] === "success" && event["is_error"] !== true,
            cancelled: false,
            message: errors || message,
          });
        }
      },
    });
    void controls
      .request("initialize", {
        hooks: { PreToolUse: [{ matcher: "", hookCallbackIds: ["sandbox-boundary"] }] },
      })
      .then((value) => {
        const commands = record(value)["commands"];
        if (
          request.compact &&
          (!Array.isArray(commands) ||
            !commands.some((command) => record(command)["name"] === "compact"))
        )
          throw new Error("This Claude CLI does not advertise the compact command.");
        // Claude reports Auto support per model; unknown models keep every mode offered.
        const model = request.model || claudeDefaultModel;
        const models = record(value)["models"];
        const found = (Array.isArray(models) ? models : [])
          .map(record)
          .find((item) => item["value"] === model || item["resolvedModel"] === model);
        if (typeof found?.["supportsAutoMode"] === "boolean") {
          autoSupported = found["supportsAutoMode"];
          request.permissions?.modes(
            permissionModes("claude").map((mode) =>
              mode.id === "auto" && !autoSupported
                ? {
                    ...mode,
                    available: false,
                    unavailableReason:
                      "Claude reports Auto is unavailable for this model or account.",
                  }
                : mode,
            ),
          );
        }
        controls.send({
          type: "user",
          session_id: request.forkAt || request.copySession ? "" : (request.resumeSessionId ?? ""),
          uuid: promptId,
          message: { role: "user", content: request.compact ? "/compact" : claudeContent(request) },
          parent_tool_use_id: null,
        });
      })
      .catch(controls.fail);
    return {
      cancel: controls.cancel,
      done: controls.done,
      ...(controls.processId ? { processId: controls.processId } : {}),
      async setMode(next) {
        if (!ready) throw new Error("Claude is still starting.");
        if ((mode === "plan") !== (next === "plan"))
          throw new Error(
            "Stop this turn before entering or leaving Plan mode so the sandbox can be rebuilt.",
          );
        if (modeSandboxed(mode) !== modeSandboxed(next))
          throw new Error("Stop this turn before entering or leaving Full Access.");
        await controls.request("set_permission_mode", { mode: next });
        mode = next;
      },
    };
  },
};
