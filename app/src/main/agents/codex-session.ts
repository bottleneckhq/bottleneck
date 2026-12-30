import { codexObservation } from "./cache.js";
import type { PromptImage } from "../services/attachments.js";
import type { AgentAdapter, SessionRequest } from "./types.js";
import { codexEnvironment, resolveCodexExecutable } from "./codex.js";
import {
  protocolProcess,
  record,
  string,
  clipped,
  replyLimit,
  nativeOptions,
  nativeQuestions,
} from "./protocol.js";
import { credentialPaths, inside, modeEnvironment } from "./boundary.js";
import { fullAccessMode, modeSandboxed } from "../../shared/permission-modes.js";
import { isAbsolute } from "node:path";

export function codexPolicy(request: SessionRequest, mode: string) {
  if (mode === fullAccessMode) return { type: "dangerFullAccess" };
  return mode === "plan"
    ? { type: "readOnly", networkAccess: false }
    : {
        type: "workspaceWrite",
        writableRoots: [request.cwd, ...request.extraDirectories],
        networkAccess: false,
        excludeSlashTmp: false,
        excludeTmpdirEnvVar: false,
      };
}
// Keep approval/reviewer behavior native while forbidding requests that can
// execute wholly outside the sandbox or expand its access behind the host.
// Full Access has no sandbox to escape, so it never asks.
export const codexApprovals = {
  granular: {
    sandbox_approval: false,
    request_permissions: false,
    rules: true,
    mcp_elicitations: true,
    skill_approval: true,
  },
};

const approvalPolicy = (mode: string) => (mode === fullAccessMode ? "never" : codexApprovals);

export function scopedCodexRequest(value: unknown, request: SessionRequest): boolean {
  const profile = record(value);
  if (
    !Object.keys(profile).length ||
    Object.keys(profile).some((key) => key !== "fileSystem" && key !== "network")
  )
    return false;
  const fs = record(profile["fileSystem"]),
    network = record(profile["network"]);
  if (
    Object.keys(fs).some((key) => key !== "read" && key !== "write") ||
    Object.keys(network).some((key) => key !== "enabled")
  )
    return false;
  const paths: string[] = [];
  for (const key of ["read", "write"]) {
    const list = fs[key];
    if (list !== undefined && list !== null) {
      if (!Array.isArray(list) || list.some((path) => typeof path !== "string")) return false;
      paths.push(...(list as string[]));
    }
  }
  if (
    network["enabled"] !== undefined &&
    network["enabled"] !== null &&
    typeof network["enabled"] !== "boolean"
  )
    return false;
  return (
    (paths.length > 0 || network["enabled"] === true) &&
    paths.every(
      (path) =>
        isAbsolute(path) &&
        [request.cwd, ...request.extraDirectories].some((root) => inside(path, root)) &&
        !credentialPaths().some((root) => inside(path, root)),
    )
  );
}

export const codexSessionAdapter: AgentAdapter = {
  start(request, onEvent) {
    if (request.compact && !request.resumeSessionId)
      throw new Error("Compaction needs an existing Codex session.");
    let mode = request.permissionMode ?? (request.sandbox === "read-only" ? "plan" : "default");
    let threadId = "";
    let turnId = "";
    let model = request.model ?? "";
    let finalMessage = "";
    let compacted = false;
    let providerError = "";
    let switching = false;
    let interrupted: (() => void) | undefined;
    let acknowledgedTurn = Promise.resolve();
    function turnParams(prompt: string, next: string, images: PromptImage[]) {
      return {
        threadId,
        input: [
          ...images.map((image) => ({ type: "localImage", path: image.path })),
          ...(prompt || images.length === 0 ? [{ type: "text", text: prompt }] : []),
        ],
        approvalPolicy: approvalPolicy(next),
        approvalsReviewer: next === "auto_review" ? "auto_review" : "user",
        sandboxPolicy: codexPolicy(request, next),
        collaborationMode: {
          mode: next === "plan" && !request.aside ? "plan" : "default",
          settings: { model, reasoning_effort: request.effort, developer_instructions: null },
        },
      };
    }
    const env = modeEnvironment(codexEnvironment(), mode === fullAccessMode);
    const connection = protocolProcess({
      name: "Codex",
      executable: request.executable ?? resolveCodexExecutable(env),
      args: ["app-server", "--stdio"],
      cwd: request.cwd,
      env,
      async receive(message) {
        const method = string(message["method"]);
        const params = record(message["params"]);
        if (method === "serverRequest/resolved") {
          request.permissions?.expire(String(params["requestId"]));
          return;
        }
        if (message["id"] !== undefined && method) {
          // A start acknowledgement and its first approval can share a stdout
          // chunk. Confirm the policy before exposing that approval to the host.
          await acknowledgedTurn;
          const id = message["id"];
          if (
            params["threadId"] !== threadId ||
            (turnId && params["turnId"] && params["turnId"] !== turnId)
          )
            throw new Error("Codex sent a request for an unexpected thread or turn.");
          const network = record(params["networkApprovalContext"]);
          const scoped = scopedCodexRequest(params["additionalPermissions"], request);
          const command = method === "item/commandExecution/requestApproval";
          const file = method === "item/fileChange/requestApproval";
          const permissions = method === "item/permissions/requestApproval";
          const question = method === "item/tool/requestUserInput";
          if (!command && !file && !permissions && !question) {
            connection.send({
              id,
              error: { code: -32601, message: "This host request is not supported." },
            });
            return;
          }
          if (!modeSandboxed(mode) && !question) {
            connection.send({
              id,
              result: permissions
                ? { permissions: record(params["permissions"]), scope: "turn" }
                : { decision: "accept" },
            });
            return;
          }
          // Legacy exec approvals can run wholly outside the sandbox. Only an
          // explicit per-command scoped profile or managed network request is eligible.
          const canAllow = mode !== "plan" && command && (scoped || Boolean(network["host"]));
          const questions = question
            ? nativeQuestions(params["questions"], (value) => ({
                id: string(value["id"]),
                header: string(value["header"]),
                question: string(value["question"]),
                options: nativeOptions(value["options"]),
                allowsOther: value["isOther"] === true,
                secret: value["isSecret"] === true,
              }))
            : [];
          const detail =
            string(params["command"]) ||
            string(network["host"]) ||
            string(params["reason"]) ||
            (questions.length
              ? questions.map((value) => value.question || value.header).join("\n")
              : "This request needs access or a response that Bottleneck cannot safely grant. Stop and adjust the task's access or send a follow-up.");
          const answer = (await request.permissions?.ask({
            key: String(id),
            kind: question ? "question" : permissions ? "permission" : "tool",
            title: question ? "Codex needs an answer" : "Codex requests permission",
            detail: clipped(detail),
            canAllow,
            ...(questions.length ? { questions } : {}),
          })) ?? { decision: "deny" as const };
          // Only host-validated answers to the listed questions reach Codex.
          const answers =
            question && answer.decision === "allow" && answer.answers
              ? Object.fromEntries(
                  questions.map((value) => [
                    value.id,
                    { answers: answer.answers?.[value.id] ?? [] },
                  ]),
                )
              : {};
          const accepted = canAllow && answer.decision === "allow";
          connection.send({
            id,
            result: permissions
              ? { permissions: {}, scope: "turn" }
              : question
                ? { answers }
                : { decision: accepted ? "accept" : "decline" },
          });
          return;
        }
        if (params["threadId"] && threadId && params["threadId"] !== threadId) return;
        if (method === "thread/compacted")
          onEvent({ kind: "session.cache", message: "", cache: null });
        if (method === "turn/started") turnId = string(record(params["turn"])["id"]);
        if (method === "item/started") {
          const item = record(params["item"]);
          if (item["type"] === "contextCompaction")
            onEvent({
              kind: "run.usage",
              message: "Codex context is being compacted",
              context: null,
            });
          if (item["type"] === "commandExecution")
            onEvent({
              kind: "agent.command_started",
              message: clipped(`Running: ${string(item["command"])}`),
            });
        }
        if (method === "item/completed") {
          const item = record(params["item"]);
          if (item["type"] === "contextCompaction") {
            compacted = true;
            onEvent({ kind: "agent.context_compacted", message: "Context compacted" });
          }
          // Plan mode returns its final answer as a separate plan item.
          if (item["type"] === "agentMessage" || item["type"] === "plan") {
            finalMessage = string(item["text"]).slice(0, replyLimit(request));
            onEvent({ kind: "agent.message", message: finalMessage });
          }
          if (item["type"] === "commandExecution")
            onEvent({ kind: "agent.command", message: clipped(string(item["aggregatedOutput"])) });
          if (item["type"] === "fileChange")
            onEvent({
              kind: "agent.files",
              message: clipped(
                (Array.isArray(item["changes"]) ? item["changes"] : [])
                  .map((value) => string(record(value)["path"]))
                  .join("\n"),
              ),
            });
        }
        if (method === "thread/tokenUsage/updated") {
          if (turnId && params["turnId"] && params["turnId"] !== turnId) return;
          const report = record(params["tokenUsage"]);
          const cache = codexObservation(record(report["last"]), request.model);
          if (cache) onEvent({ kind: "session.cache", message: "", cache });
          const usage = record(report["total"]);
          const used = record(report["last"])["totalTokens"];
          const limit = report["modelContextWindow"];
          const count = (key: string) =>
            typeof usage[key] === "number" && Number.isSafeInteger(usage[key]) && usage[key] >= 0
              ? (usage[key] as number)
              : 0;
          const input = count("inputTokens"),
            output = count("outputTokens");
          onEvent({
            kind: "run.usage",
            message: "Codex usage updated",
            tokens: { input, output, total: input + output },
            context:
              typeof used === "number" &&
              Number.isSafeInteger(used) &&
              used >= 0 &&
              typeof limit === "number" &&
              Number.isSafeInteger(limit) &&
              limit > 0
                ? { used, limit }
                : null,
          });
        }
        if (method === "error") {
          providerError = string(record(params["error"])["message"]);
          onEvent({
            kind: "agent.error",
            message: clipped(providerError || "Codex reported an error"),
          });
        }
        if (method === "turn/completed") {
          if (switching) {
            interrupted?.();
            return;
          }
          const turn = record(params["turn"]);
          const completed = turn["status"] === "completed";
          connection.finish({
            ok: completed && (!request.compact || compacted),
            cancelled: false,
            message: (
              string(record(turn["error"])["message"]) ||
              finalMessage ||
              (request.compact
                ? providerError ||
                  (completed && !compacted ? "Codex did not compact the context." : "")
                : "") ||
              `Codex turn ${string(turn["status"])}`
            ).slice(0, replyLimit(request)),
          });
        }
      },
    });
    function startTurn(prompt: string, next: string, images: PromptImage[] = []) {
      acknowledgedTurn = connection
        .request("turn/start", turnParams(prompt, next, images))
        .then((value) => {
          const result = record(value);
          turnId = string(record(result["turn"])["id"]);
          if (!turnId) throw new Error("Codex did not acknowledge the turn.");
          mode = next;
          request.permissions?.ready(mode, modeSandboxed(mode));
        });
      return acknowledgedTurn;
    }
    void (async () => {
      await connection.request("initialize", {
        clientInfo: { name: "bottleneck", version: "0.0.0" },
        capabilities: { experimentalApi: true },
      });
      connection.send({ method: "initialized" });
      const config = {
        model: request.model,
        cwd: request.cwd,
        sandbox:
          mode === fullAccessMode
            ? "danger-full-access"
            : mode === "plan"
              ? "read-only"
              : "workspace-write",
        approvalPolicy: approvalPolicy(mode),
        approvalsReviewer: mode === "auto_review" ? "auto_review" : "user",
        runtimeWorkspaceRoots: [request.cwd, ...request.extraDirectories],
        config: {
          ...(modeSandboxed(mode)
            ? {
                "sandbox_workspace_write.writable_roots": request.extraDirectories,
                "sandbox_workspace_write.network_access": false,
              }
            : {}),
          // Off by default, but the user can turn Codex's memories on for all threads.
          ...(request.providerMemory === false
            ? { "memories.use_memories": false, "memories.generate_memories": false }
            : {}),
        },
      };
      const result = record(
        await connection.request(
          request.forkAt || request.copySession
            ? "thread/fork"
            : request.resumeSessionId
              ? "thread/resume"
              : "thread/start",
          {
            ...config,
            // Codex ignores a turn's developer_instructions. It saves these with a new thread, and
            // needs them again on resume because compaction rebuilds them from the launch.
            ...(request.instructions ? { developerInstructions: request.instructions } : {}),
            ...(request.resumeSessionId ? { threadId: request.resumeSessionId } : {}),
            ...(request.forkAt ? { lastTurnId: request.forkAt } : {}),
          },
        ),
      );
      threadId = string(record(result["thread"])["id"]);
      // A copy gets its own ID.
      const copies = Boolean(request.forkAt || request.copySession);
      if (!copies && request.resumeSessionId && threadId !== request.resumeSessionId)
        throw new Error("Codex did not resume the requested session.");
      if (copies && threadId === request.resumeSessionId)
        throw new Error("Codex did not copy the session. Update Codex and try again.");
      model = request.model || string(result["model"]);
      const sandbox = record(result["sandbox"]);
      const approval = record(record(result["approvalPolicy"])["granular"]);
      if (!modeSandboxed(mode)) {
        if (
          !threadId ||
          !model ||
          sandbox["type"] !== "dangerFullAccess" ||
          result["approvalPolicy"] !== "never"
        )
          throw new Error("Codex did not confirm Full Access. Your Codex policy may not allow it.");
      } else if (
        !threadId ||
        !model ||
        sandbox["type"] !== (mode === "plan" ? "readOnly" : "workspaceWrite") ||
        sandbox["networkAccess"] === true ||
        (Array.isArray(sandbox["writableRoots"]) &&
          sandbox["writableRoots"].some(
            (root) =>
              typeof root !== "string" ||
              ![request.cwd, ...request.extraDirectories].some((allowed) => inside(root, allowed)),
          )) ||
        approval["sandbox_approval"] !== false ||
        approval["request_permissions"] !== false
      )
        throw new Error(
          "Codex did not confirm the required sandbox and no-escape approval policy.",
        );
      onEvent({ kind: "run.session", message: "Codex session started", sessionId: threadId });
      if (request.compact) await connection.request("thread/compact/start", { threadId });
      else await startTurn(request.prompt, mode, request.images);
    })().catch(connection.fail);
    return {
      cancel: connection.cancel,
      done: connection.done,
      ...(connection.processId ? { processId: connection.processId } : {}),
      async setMode(next) {
        if (!threadId || !turnId || switching)
          throw new Error("Codex is not ready to switch modes.");
        if (modeSandboxed(mode) !== modeSandboxed(next))
          throw new Error("Stop this turn before entering or leaving Full Access.");
        switching = true;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          const completed = new Promise<void>((resolve, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Codex did not stop its turn for the mode change.")),
              20_000,
            );
            interrupted = () => {
              clearTimeout(timeout);
              resolve();
            };
          });
          await Promise.all([
            connection.request("turn/interrupt", { threadId, turnId }),
            completed,
          ]);
          await startTurn(
            "Continue the current task from its present state under the newly selected mode. Do not repeat completed actions.",
            next,
          );
        } catch (error) {
          connection.fail(error);
          throw error;
        } finally {
          clearTimeout(timeout);
          switching = false;
          interrupted = undefined;
        }
      },
    };
  },
};
