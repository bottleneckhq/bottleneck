import { expect, test } from "vitest";

import { initialVisibility } from "./agent-visibility";
import {
  defaultsValue,
  initialDefaults,
  readAgentSearch,
  readDefaults,
  readConversationWidth,
  readLinkPreferences,
  searchAgent,
  selectDefaultProvider,
} from "./preferences";

test("keeps legacy defaults when switching away and back before saving", () => {
  const legacy = { provider: "codex", model: "saved-model", effortLevel: "high" };
  const claude = selectDefaultProvider(readDefaults(legacy), "claude");
  expect(claude).toMatchObject({ provider: "claude", model: null, effortLevel: null });
  expect(selectDefaultProvider(claude, "codex")).toMatchObject(legacy);
});

test("remembers edited choices for both providers and explicit CLI defaults", () => {
  const codex = { ...initialDefaults, model: "codex-model", effortLevel: "xhigh" };
  const claude = {
    ...selectDefaultProvider(codex, "claude"),
    model: "claude-model",
    effortLevel: "high",
  };
  const back = selectDefaultProvider(claude, "codex");
  expect(back).toMatchObject(codex);
  const cleared = { ...back, model: null, effortLevel: null };
  const claudeAgain = selectDefaultProvider(cleared, "claude");
  expect(claudeAgain).toMatchObject({ model: "claude-model", effortLevel: "high" });
  expect(selectDefaultProvider(claudeAgain, "codex")).toMatchObject(initialDefaults);
});

test("saves the latest active choices while retaining other providers and unknown settings", () => {
  const previous = {
    provider: "codex",
    model: "old-model",
    effortLevel: "low",
    future: true,
    providerDefaults: {
      codex: { model: "stale-model", effortLevel: "low" },
      claude: { model: "opus", effortLevel: "high" },
      futureProvider: { model: "future-model" },
    },
  };
  const changed = { ...readDefaults(previous), model: "new-model", effortLevel: "xhigh" };
  const saved = defaultsValue(previous, changed);
  expect(saved).toMatchObject({
    future: true,
    model: "new-model",
    providerDefaults: {
      codex: { model: "new-model", effortLevel: "xhigh" },
      claude: { model: "opus", effortLevel: "high" },
      futureProvider: { model: "future-model" },
    },
  });
  const claude = selectDefaultProvider(readDefaults(saved), "claude");
  expect(claude).toMatchObject({ model: "opus", effortLevel: "high" });
  expect(selectDefaultProvider(claude, "codex")).toMatchObject({
    provider: "codex",
    model: "new-model",
    effortLevel: "xhigh",
  });
});

test("tolerates malformed saved provider choices", () => {
  for (const value of [null, [], "bad", { providerDefaults: [] }])
    expect(readDefaults(value)).toEqual(initialDefaults);
  const defaults = readDefaults({
    provider: "codex",
    providerDefaults: {
      claude: { model: " opus ", effortLevel: 42 },
      grok: "bad",
      custom: null,
    },
  });
  expect(selectDefaultProvider(defaults, "claude")).toMatchObject({
    model: "opus",
    effortLevel: null,
  });
  expect(selectDefaultProvider(defaults, "grok")).toMatchObject({
    model: null,
    effortLevel: null,
  });
});

test("link preferences fall back separately when missing or unknown", () => {
  expect(readLinkPreferences(undefined)).toEqual({ web: "pane", file: "app" });
  expect(readLinkPreferences({ web: "browser", file: "future" })).toEqual({
    web: "browser",
    file: "app",
  });
});

test("conversation width falls back to standard when missing or unknown", () => {
  expect(readConversationWidth(undefined)).toBe("standard");
  expect(readConversationWidth("future")).toBe("standard");
  expect(readConversationWidth("full")).toBe("full");
});

test("automatic agent search follows the default agent only when it can search", () => {
  expect(searchAgent(null, readDefaults({ provider: "claude" }), initialVisibility)).toEqual({
    provider: "claude",
    model: null,
  });
  expect(searchAgent(null, readDefaults({ provider: "opencode" }), initialVisibility)).toBeNull();
  expect(readAgentSearch({ provider: "grok", model: null })).toBeNull();
});

test("a saved search agent wins, but a hidden agent never searches", () => {
  const saved = readAgentSearch({ provider: "claude", model: "claude-sonnet-5-6" });
  expect(searchAgent(saved, initialDefaults, initialVisibility)).toEqual(saved);
  const hidden = { ...initialVisibility, disabledProviders: ["claude" as const] };
  expect(searchAgent(saved, initialDefaults, hidden)).toBeNull();
  expect(
    searchAgent(readAgentSearch({ provider: null }), initialDefaults, initialVisibility),
  ).toBeNull();
});
