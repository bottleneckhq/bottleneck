import { describe, expect, it } from "vitest";
import { uuidv7, type Project } from "#schema";
import type { ComposerDraft } from "./composer-draft";
import {
  applyPromptOption,
  promptOptions,
  promptQuery,
  type PromptCatalogs,
} from "./prompt-shortcuts";

const defaults = { provider: "codex" as const, model: "deep", effortLevel: "high" };
const projects: Project[] = ["Bottleneck", "My Project"].map((name) => ({
  id: uuidv7(),
  name,
  defaultBranch: "main",
  deviceId: uuidv7(),
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
}));
const catalogs: PromptCatalogs = {
  codex: {
    provider: "codex",
    models: [
      {
        id: "fast",
        label: "Fast Model",
        isDefault: true,
        supportedEfforts: ["low"],
        defaultEffort: "low",
      },
      {
        id: "deep",
        label: "Deep Model",
        isDefault: false,
        supportedEfforts: ["low", "high"],
        defaultEffort: "high",
      },
    ],
  },
  claude: {
    provider: "claude",
    models: [
      {
        id: "opus",
        label: "Opus",
        isDefault: true,
        supportedEfforts: ["high", "max"],
        defaultEffort: "high",
      },
    ],
  },
};
const draft: ComposerDraft = {
  body: "",
  projectId: projects[0]!.id,
  provider: "",
  model: "",
  effortLevel: "",
};

function options(body: string, changes: Partial<ComposerDraft> = {}, available = catalogs) {
  const query = promptQuery(body, body.length)!;
  return promptOptions(query, projects, { ...draft, ...changes }, defaults, available);
}

function apply(body: string, id: string, changes: Partial<ComposerDraft> = {}) {
  const value = { ...draft, ...changes, body };
  const query = promptQuery(body, body.length)!;
  const option = promptOptions(query, projects, value, defaults, catalogs).find(
    (item) => item.id === id,
  )!;
  expect(option).toBeDefined();
  return applyPromptOption(value, query, option, defaults, catalogs);
}

describe("task prompt shortcuts", () => {
  it("finds shortcuts at the caret, including multiword projects and multiline prompts", () => {
    expect(promptQuery("Fix this\n@My Pro", 16)).toEqual({
      trigger: "@",
      query: "My Pro",
      start: 9,
      end: 16,
    });
    expect(promptQuery("Use #opus then continue", 9)).toEqual({
      trigger: "#",
      query: "opus",
      start: 4,
      end: 9,
    });
    expect(promptQuery("#", 1)?.query).toBe("");
  });

  it("finds a complete slash command at the caret without including surrounding text", () => {
    expect(promptQuery("Fix /worktree the bug", 8, 8, true)).toEqual({
      trigger: "/",
      start: 4,
      end: 13,
      query: "worktree",
    });
    expect(promptQuery("Use /worktree/src", 13, 13, true)).toBeNull();
    expect(promptQuery("/wor", 4)).toBeNull();
  });

  it("triggers without a preceding space", () => {
    expect(promptQuery("fix this@Bott", 13)).toEqual({
      trigger: "@",
      query: "Bott",
      start: 8,
      end: 13,
    });
    expect(promptQuery("use(#opus", 9)).toEqual({ trigger: "#", query: "opus", start: 4, end: 9 });
  });

  it.each(["# heading", "plain"])("leaves ordinary text alone: %s", (body) =>
    expect(promptQuery(body, body.length)).toBeNull(),
  );

  it("does not replace a selected range", () => {
    expect(promptQuery("@Bottleneck", 2, 5)).toBeNull();
  });

  it("filters projects without case sensitivity and applies names with spaces by ID", () => {
    expect(options("@bOtT").map((item) => item.label)).toEqual(["Bottleneck"]);
    const next = apply("Fix this\n@My Pro", `project:${projects[1]!.id}`);
    expect(next).toEqual({ ...draft, body: "Fix this\n", projectId: projects[1]!.id });
    expect(options("@unknown")).toEqual([]);
  });

  it("filters #agent, #model, and #effort, and searches model labels and IDs across agents", () => {
    expect(options("#agent").every((item) => item.kind === "agent")).toBe(true);
    expect(options("#model").map((item) => item.value)).toEqual(["fast", "deep"]);
    expect(options("#model", { provider: "claude" }).map((item) => item.value)).toEqual(["opus"]);
    expect(options("#FAST").map((item) => item.value)).toEqual(["fast"]);
    expect(options("#opus")[0]?.detail).toBe("Model · Claude");
    expect(options("#task:42")).toEqual([]);
  });

  it("offers efforts only for the effective model, including inherited app defaults", () => {
    expect(options("#effort").map((item) => item.value)).toEqual(["low", "high"]);
    expect(options("#effort", { model: "fast" }).map((item) => item.value)).toEqual(["low"]);
    expect(options("#effort", { provider: "claude" }).map((item) => item.value)).toEqual([
      "high",
      "max",
    ]);
    expect(options("#effort", { model: "missing" })).toEqual([]);
  });

  it("keeps agent selection usable without model discovery", () => {
    expect(options("#agent", {}, {})).toHaveLength(6);
    expect(options("#model", {}, {})).toEqual([]);
    expect(options("#effort", {}, {})).toEqual([]);
  });

  it("uses the assigned CLI default for replies rather than today's app model", () => {
    const query = promptQuery("#effort", 7)!;
    const choices = promptOptions(query, projects, draft, defaults, catalogs, {
      inheritDefaults: false,
    });
    expect(choices.map((option) => option.value)).toEqual(["low"]);
  });

  it("marks locked choices unavailable and refuses to consume their prompt text", () => {
    const value = { ...draft, body: "#claude" };
    const query = promptQuery(value.body, value.body.length)!;
    const option = promptOptions(query, projects, value, defaults, catalogs, {
      modelLocked: "Already started.",
    })[0]!;
    expect(option.disabledReason).toBe("Already started.");
    expect(applyPromptOption(value, query, option, defaults, catalogs)).toBe(value);
  });

  it("offers a started task only the agents that can take it over", () => {
    const reasonFor = (body: string) =>
      promptOptions(promptQuery(body, body.length)!, projects, draft, defaults, catalogs, {
        movableTo: ["claude", "codex"],
      })[0]!.disabledReason;
    expect(reasonFor("#claude")).toBeUndefined();
    expect(reasonFor("#antigravity")).toBe("Antigravity can only run new tasks.");
  });

  it("clears stale model and effort choices when switching agents", () => {
    expect(apply("#claude", "agent:claude", { model: "deep", effortLevel: "high" })).toEqual({
      ...draft,
      provider: "claude",
    });
    expect(apply("#codex", "agent:codex", { model: "deep", effortLevel: "high" })).toEqual({
      ...draft,
      provider: "codex",
      model: "deep",
      effortLevel: "high",
    });
  });

  it("selects a model and its agent together, using the model's default effort", () => {
    expect(apply("#opus", "model:claude:opus", { model: "deep", effortLevel: "low" })).toEqual({
      ...draft,
      provider: "claude",
      model: "opus",
      effortLevel: "high",
    });
    expect(apply("#fast", "model:codex:fast", { effortLevel: "high" }).effortLevel).toBe("low");
    expect(apply("#fast", "model:codex:fast", { effortLevel: "low" }).effortLevel).toBe("low");
  });

  it("updates only effort when choosing an effort shortcut", () => {
    expect(apply("Do the work #high", "effort:high")).toEqual({
      ...draft,
      body: "Do the work ",
      effortLevel: "high",
    });
  });

  it("preserves text after the caret and applies settings without mutating the original draft", () => {
    const value = { ...draft, body: "Fix #opus the bug" };
    const query = promptQuery(value.body, 9)!;
    const option = promptOptions(query, projects, value, defaults, catalogs)[0]!;
    const next = applyPromptOption(value, query, option, defaults, catalogs);
    expect(next.body).toBe("Fix  the bug");
    expect(next.provider).toBe("claude");
    expect(value.body).toBe("Fix #opus the bug");
    expect(value.provider).toBe("");
  });
});

it("hides disabled agents and models from cross-agent prompt suggestions", () => {
  const visibility = {
    disabledProviders: ["claude" as const, "grok" as const],
    disabledModels: { codex: ["deep"] },
  };
  const choices = promptOptions(
    promptQuery("#", 1)!,
    projects,
    draft,
    defaults,
    catalogs,
    {},
    visibility,
  );
  expect(choices.filter((option) => option.kind === "agent").map((option) => option.value)).toEqual(
    ["codex", "antigravity", "opencode", "custom"],
  );
  expect(choices.filter((option) => option.kind === "model").map((option) => option.value)).toEqual(
    ["fast"],
  );
});
