import { expect, test } from "vitest";
import {
  initialVisibility,
  modelVisible,
  preferredPermissionMode,
  providerVisible,
  readVisibility,
  visibilityValue,
} from "./agent-visibility";

test("defaults to visible choices and tolerates malformed settings", () => {
  for (const value of [null, [], "invalid", { disabledProviders: 42, disabledModels: [] }]) {
    const visibility = readVisibility(value);
    expect(providerVisible(visibility, "grok")).toBe(true);
    expect(modelVisible(visibility, "claude", "opus")).toBe(true);
  }
});

test("only visible, recognized modes can override a provider's usual default", () => {
  const visibility = readVisibility({
    defaultModes: { codex: "fullAccess", claude: "unknown", opencode: "openCodeNative" },
  });
  expect(preferredPermissionMode(visibility, "codex")).toBe("fullAccess");
  expect(preferredPermissionMode(visibility, "claude")).toBe("manual");
  expect(preferredPermissionMode(visibility, "opencode")).toBeNull();
  expect(
    preferredPermissionMode({ ...visibility, disabledModes: { codex: ["fullAccess"] } }, "codex"),
  ).toBe("default");
});

test("provider and per-provider model exclusions survive JSON round trips", () => {
  const visibility = readVisibility(
    JSON.parse(
      JSON.stringify(
        visibilityValue(null, {
          disabledProviders: ["grok"],
          disabledModels: { claude: ["opus"] },
        }),
      ),
    ),
  );
  expect(providerVisible(visibility, "grok")).toBe(false);
  expect(modelVisible(visibility, "grok", "any-model")).toBe(false);
  expect(modelVisible(visibility, "claude", "opus")).toBe(false);
  expect(modelVisible(visibility, "codex", "opus")).toBe(true);
  expect(modelVisible(visibility, "claude", "sonnet")).toBe(true);
});

test("deduplicates exclusions and preserves future preference fields when saving", () => {
  const previous = {
    future: true,
    disabledProviders: ["grok", "unknown", "grok"],
    disabledModels: { claude: ["opus", "opus", null], futureProvider: ["future-model"] },
  };
  expect(readVisibility(previous)).toMatchObject({
    disabledProviders: ["grok"],
    disabledModels: { claude: ["opus"] },
  });
  expect(visibilityValue(previous, initialVisibility)).toMatchObject({
    future: true,
    disabledModels: { futureProvider: ["future-model"] },
  });
});
