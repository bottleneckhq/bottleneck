import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { StringDecoder } from "node:string_decoder";

import type { operations } from "#api";
import { z } from "zod";

import { claudeModelVersion, isClaudeAlias } from "../../shared/claude-models.js";
import { antigravityEnvironment, resolveAntigravityExecutable } from "./antigravity.js";
import {
  claudeDefaultModel,
  claudeEffort,
  claudeEnvironment,
  resolveClaudeExecutable,
} from "./claude.js";
import { codexEnvironment, resolveCodexExecutable } from "./codex.js";
import { grokEnvironment, resolveGrokExecutable } from "./grok.js";
import { listOpenCodeModels } from "./opencode.js";
import { record, string } from "./protocol.js";

export type AgentCatalog = z.infer<(typeof operations)["agents.catalog"]["output"]>;
export type AgentModel = AgentCatalog["models"][number];

const pageSchema = z.object({
  data: z.array(
    z.object({
      model: z.string().trim().min(1),
      displayName: z.string().optional(),
      hidden: z.boolean().optional(),
      isDefault: z.boolean().optional(),
      supportedReasoningEfforts: z
        .array(z.object({ reasoningEffort: z.string().trim().min(1) }))
        .optional(),
      defaultReasoningEffort: z.string().nullable().optional(),
    }),
  ),
  nextCursor: z.string().nullable().optional(),
});

const grokInitializeSchema = z.object({
  _meta: z
    .object({
      modelState: z
        .object({
          currentModelId: z.string().nullable().optional(),
          availableModels: z.array(
            z.object({
              modelId: z.string().trim().min(1),
              name: z.string().optional(),
              _meta: z
                .object({
                  supportsReasoningEffort: z.boolean().optional(),
                  reasoningEfforts: z
                    .array(
                      z.object({
                        value: z.string().trim().min(1),
                        default: z.boolean().optional(),
                      }),
                    )
                    .optional(),
                })
                .nullable()
                .optional(),
            }),
          ),
        })
        .optional(),
    })
    .nullable()
    .optional(),
});

const envelopeSchema = z.object({
  id: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
  type: z.unknown().optional(),
  response: z.unknown().optional(),
});
type Envelope = z.infer<typeof envelopeSchema>;
type Send = (message: unknown) => void;

interface StdioDiscovery {
  name: string;
  login: string;
  executable: string;
  args: string[];
  cwd?: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** Grace period after SIGTERM before the child is killed. */
  killAfterMs?: number;
  start(send: Send): void;
  /** Returns the catalog once discovery is complete; throwing ends discovery. */
  receive(message: Envelope, send: Send): AgentCatalog | undefined;
}

/** Runs a JSON-lines CLI protocol with bounded output, a timeout, and child cleanup. */
function discoverOverStdio({
  name,
  login,
  executable,
  args,
  cwd,
  env,
  timeoutMs,
  killAfterMs = 500,
  start,
  receive,
}: StdioDiscovery): Promise<AgentCatalog> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    let bytes = 0;
    let done = false;
    const finish = (result: AgentCatalog | Error) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      child.stdin.end();
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), killAfterMs);
      force.unref();
      child.once("close", () => clearTimeout(force));
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const timeout = setTimeout(
      () =>
        finish(
          new Error(
            `${name} model discovery timed out. Check that ${name} is installed and signed in.`,
          ),
        ),
      timeoutMs,
    );
    const send: Send = (message) => {
      if (!done) child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    child.on("error", () =>
      finish(new Error(`Could not start ${name}. Install the CLI and sign in with ${login}.`)),
    );
    child.stdin.on("error", () => finish(new Error(`${name} discovery connection closed.`)));
    child.on("close", () =>
      finish(new Error(`${name} exited before returning its model catalog.`)),
    );
    child.stderr.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 1_000_000) finish(new Error(`${name} discovery exceeded its output limit.`));
    });
    child.stdout.on("data", (chunk: Buffer) => {
      if (done) return;
      bytes += chunk.length;
      if (bytes > 1_000_000)
        return finish(new Error(`${name} discovery exceeded its output limit.`));
      buffer += decoder.write(chunk);
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (done) break;
        if (!line.trim()) continue;
        try {
          const catalog = receive(envelopeSchema.parse(JSON.parse(line)), send);
          if (catalog) finish(catalog);
        } catch (error) {
          finish(
            error instanceof z.ZodError || error instanceof SyntaxError
              ? new Error(`${name} returned an invalid model catalog.`)
              : (error as Error),
          );
        }
      }
    });
    start(send);
  });
}

export interface ClaudeDiscovery {
  catalog: AgentCatalog;
  /** The exact model each alias, such as `opus`, currently means. */
  aliases: Map<string, string>;
}

/**
 * Lists the exact versions Claude reports, so a choice never changes when an alias moves.
 * Reuses the Claude adapter's initialize request and closes before sending a prompt.
 */
export async function discoverClaude(
  executable = resolveClaudeExecutable(),
  args = [
    "--safe-mode",
    "--print",
    "--verbose",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--no-session-persistence",
    "--strict-mcp-config",
  ],
  timeoutMs = 12_000,
): Promise<ClaudeDiscovery> {
  const requestId = "bottleneck_models";
  const aliases = new Map<string, string>();
  const catalog = await discoverOverStdio({
    name: "Claude",
    login: "claude auth login",
    executable,
    args,
    cwd: homedir(),
    env: claudeEnvironment(),
    timeoutMs,
    start: (send) =>
      send({
        type: "control_request",
        request_id: requestId,
        request: { subtype: "initialize" },
      }),
    receive(message) {
      if (message.type !== "control_response") return;
      const response = record(message.response);
      if (response["request_id"] !== requestId) return;
      const reported = record(response["response"])["models"];
      if (response["subtype"] !== "success" || !Array.isArray(reported))
        throw new Error("Claude did not report its models. Check the CLI version and sign-in.");
      const models = new Map<string, AgentModel>();
      for (const value of reported) {
        const model = record(value);
        const choice = string(model["value"]).trim();
        let id = string(model["resolvedModel"]).trim() || choice;
        // Without a resolved version, an alias doesn't say what would run.
        if (!id || isClaudeAlias(id.replace(/\[1m\]$/, ""))) continue;
        if (choice.endsWith("[1m]") && !id.endsWith("[1m]")) id += "[1m]";
        if (choice !== id) aliases.set(choice, id);
        // "default" repeats another entry under a name that isn't a model's.
        if (choice === "default" || models.has(id)) continue;
        const levels = model["supportedEffortLevels"];
        const supportedEfforts = Array.isArray(levels)
          ? [...new Set(levels.map(string).filter(Boolean))]
          : [];
        const effort = claudeEffort(id);
        models.set(id, {
          id,
          label: claudeModelVersion(id)?.label ?? id,
          isDefault: false,
          supportedEfforts,
          defaultEffort: effort && supportedEfforts.includes(effort) ? effort : null,
        });
      }
      if (!models.size)
        throw new Error("Claude did not report any model versions. Update the Claude CLI.");
      const fallback = models.get(aliases.get(claudeDefaultModel) ?? "");
      if (fallback) fallback.isDefault = true;
      return { provider: "claude", models: [...models.values()] };
    },
  });
  return { catalog, aliases };
}

/** No thread or turn is created: only initialization and model/list requests. */
export function discoverCodexModels(
  executable = resolveCodexExecutable(),
  args = ["app-server", "--stdio"],
  timeoutMs = 12_000,
): Promise<AgentCatalog> {
  let requestId = 0;
  const models = new Map<string, AgentModel>();
  const cursors = new Set<string>();
  const requestPage = (send: Send, cursor?: string) => {
    requestId++;
    send({
      id: requestId,
      method: "model/list",
      params: { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) },
    });
  };
  return discoverOverStdio({
    name: "Codex",
    login: "codex login",
    executable,
    args,
    env: codexEnvironment(),
    timeoutMs,
    start: (send) =>
      send({
        id: 0,
        method: "initialize",
        params: { clientInfo: { name: "bottleneck", version: "0.0.0" } },
      }),
    receive(message, send) {
      if (message.id !== requestId) return;
      if (message.error)
        throw new Error(
          "Codex rejected the model discovery request. Check the CLI version and sign-in.",
        );
      if (requestId === 0) {
        send({ method: "initialized" });
        requestPage(send);
        return;
      }
      const page = pageSchema.parse(message.result);
      for (const model of page.data) {
        if (model.hidden) continue;
        models.set(model.model, {
          id: model.model,
          label: model.displayName?.trim() || model.model,
          isDefault: model.isDefault ?? false,
          supportedEfforts: [
            ...new Set(
              model.supportedReasoningEfforts?.map((effort) => effort.reasoningEffort) ?? [],
            ),
          ],
          defaultEffort: model.defaultReasoningEffort ?? null,
        });
      }
      if (!page.nextCursor) return { provider: "codex", models: [...models.values()] };
      if (cursors.has(page.nextCursor)) throw new Error("Codex repeated a model catalog page.");
      cursors.add(page.nextCursor);
      requestPage(send, page.nextCursor);
      return;
    },
  });
}

/**
 * The ACP initialize response reports the signed-in account's models and their
 * reasoning efforts. No session is created and no prompt is sent.
 */
export function discoverGrokModels(
  executable = resolveGrokExecutable(),
  args = ["agent", "--no-leader", "stdio"],
  timeoutMs = 12_000,
): Promise<AgentCatalog> {
  return discoverOverStdio({
    name: "Grok",
    login: "grok login",
    executable,
    args,
    env: grokEnvironment(),
    timeoutMs,
    // Grok takes a few seconds to stop the MCP servers it starts on initialize.
    killAfterMs: 5_000,
    start: (send) =>
      send({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "bottleneck", version: "0.0.0" },
        },
      }),
    receive(message) {
      if (message.id !== 0) return;
      if (message.error)
        throw new Error(
          "Grok rejected the model discovery request. Check the CLI version and sign-in.",
        );
      const state = grokInitializeSchema.parse(message.result)._meta?.modelState;
      if (!state)
        throw new Error(
          "Grok did not report its models. Check that Grok is signed in with grok login.",
        );
      const models = new Map<string, AgentModel>();
      for (const model of state.availableModels) {
        const efforts =
          model._meta?.supportsReasoningEffort === false
            ? []
            : (model._meta?.reasoningEfforts ?? []);
        models.set(model.modelId, {
          id: model.modelId,
          label: model.name?.trim() || model.modelId,
          isDefault: model.modelId === state.currentModelId,
          supportedEfforts: [...new Set(efforts.map((effort) => effort.value))],
          defaultEffort: efforts.find((effort) => effort.default)?.value ?? null,
        });
      }
      return { provider: "grok", models: [...models.values()] };
    },
  });
}

/**
 * ACP lists models only inside a session, so this reads `agy models`, which creates
 * none. Effort is part of most model IDs and is not reported separately.
 */
export function discoverAntigravityModels(
  executable = resolveAntigravityExecutable(),
  args = ["models"],
  timeoutMs = 20_000,
): Promise<AgentCatalog> {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      { env: antigravityEnvironment(), timeout: timeoutMs, maxBuffer: 1_000_000 },
      (error, stdout) => {
        if (error)
          return reject(
            new Error(
              "Could not list Antigravity models. Check that agy is installed, and run agy to sign in.",
            ),
          );
        const models = new Map<string, AgentModel>();
        for (const line of stdout.split(/\r?\n/)) {
          const [id, label] = line.split("\t").map((part) => part.trim());
          if (!id || !label) continue;
          models.set(id, {
            id,
            label,
            isDefault: false,
            supportedEfforts: [],
            defaultEffort: null,
          });
        }
        if (!models.size)
          return reject(
            new Error("Antigravity did not report its models. Run agy to check your sign-in."),
          );
        resolve({ provider: "antigravity", models: [...models.values()] });
      },
    ).stdin?.end();
  });
}

/** Providers whose installed CLI reports its model catalog. */
export const modelDiscovery = {
  claude: async (path?: string) => (await discoverClaude(path)).catalog,
  codex: discoverCodexModels,
  grok: discoverGrokModels,
  antigravity: discoverAntigravityModels,
  opencode: async (path?: string): Promise<AgentCatalog> => ({
    provider: "opencode",
    models: await listOpenCodeModels(path),
  }),
} satisfies Partial<Record<AgentCatalog["provider"], (path?: string) => Promise<AgentCatalog>>>;
export type DiscoverableProvider = keyof typeof modelDiscovery;
export const isDiscoverable = (provider: string): provider is DiscoverableProvider =>
  Object.hasOwn(modelDiscovery, provider);
