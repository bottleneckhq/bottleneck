import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { AgentVisibilityContext } from "./agent-visibility";
import type { AgentDiscovery } from "./use-agent-catalog";
import { AgentFields, RefreshModelsButton } from "./TaskFields";
const discovery = vi.hoisted((): AgentDiscovery => ({
  catalog: {
    provider: "codex",
    models: [
      {
        id: "new-model",
        label: "New Model",
        isDefault: true,
        supportedEfforts: ["low", "max"],
        defaultEffort: "low",
      },
      {
        id: "fast",
        label: "Fast Model",
        isDefault: false,
        supportedEfforts: ["low"],
        defaultEffort: "low",
      },
    ],
  },
  loading: false,
  error: "",
  refresh: vi.fn(),
}));
function render(model: string, effortLevel = "", modelLocked = false) {
  return renderToStaticMarkup(
    createElement(AgentFields, {
      value: { provider: "codex", model, effortLevel },
      onChange: vi.fn(),
      discovery,
      defaults: { provider: "codex", model: null, effortLevel: null },
      allowDefault: false,
      modelLocked,
    }),
  );
}
test("renders discovered model dropdown and only selected model efforts", () => {
  const html = render("fast");
  expect(html).toContain('name="model"');
  expect(html).toContain("New Model");
  expect(html).toContain("Fast Model");
  expect(html).toContain('value="low"');
  expect(html).not.toContain('value="max"');
  expect(html).not.toContain("not connected");
});
test("preserves saved values absent from discovery", () => {
  const html = render("old-model", "old-effort");
  expect(html).toContain("old-model (saved, unverified)");
  expect(html).toContain("old-effort (saved)");
});
test("shows a discovery error and leaves refreshing to the dialog's footer", () => {
  const html = renderToStaticMarkup(
    createElement(AgentFields, {
      value: { provider: "codex", model: "fast", effortLevel: "" },
      onChange: vi.fn(),
      discovery: { ...discovery, error: "CLI unavailable" },
      defaults: { provider: "codex", model: null, effortLevel: null },
    }),
  );
  expect(html).toContain("CLI unavailable");
  expect(html).not.toContain("<button");
});

test("the refresh icon names its action and is disabled while models load", () => {
  const button = (changes: Partial<AgentDiscovery> = {}) =>
    renderToStaticMarkup(
      createElement(RefreshModelsButton, { discovery: { ...discovery, ...changes } }),
    );
  expect(button()).toContain('type="button"');
  expect(button()).toContain('aria-label="Refresh models"');
  expect(button()).not.toContain("disabled");
  expect(button({ error: "CLI unavailable" })).toContain('aria-label="Retry model discovery"');
  expect(button({ loading: true })).toContain("disabled");
});

test("locks the agent and model after work starts while keeping effort editable", () => {
  const html = render("fast", "low", true);
  expect(html).toMatch(/<select name="provider"[^>]*disabled/);
  expect(html).toMatch(/<select name="model"[^>]*disabled/);
  expect(html).toMatch(/<select name="effortLevel"(?![^>]*disabled)/);
});

test("a started task can only move to agents that can take it over", () => {
  const html = renderToStaticMarkup(
    createElement(AgentFields, {
      value: { provider: "codex", model: "fast", effortLevel: "" },
      onChange: vi.fn(),
      discovery,
      defaults: { provider: "codex", model: null, effortLevel: null },
      allowDefault: false,
      movableTo: ["claude", "codex"],
    }),
  );
  expect(html).toMatch(/<option value="claude">Claude<\/option>/);
  expect(html).toMatch(/<option value="opencode" disabled="">OpenCode \(new tasks only\)/);
});
test("agent fields select concrete defaults without offering App default entries", () => {
  const html = renderToStaticMarkup(
    createElement(AgentFields, {
      value: { provider: "codex", model: "fast", effortLevel: "low" },
      onChange: vi.fn(),
      discovery,
      defaults: { provider: "codex", model: "fast", effortLevel: "low" },
      allowDefault: false,
    }),
  );
  expect(html).not.toContain("App default");
  expect(html).toContain('<option value="codex" selected="">Codex</option>');
  expect(html).toContain('<option value="fast" selected="">Fast Model</option>');
  expect(html).toContain('<option value="low" selected="">low</option>');
});

test("filters disabled choices but keeps a task's saved disabled assignment visible", () => {
  const visibility = { disabledProviders: ["grok" as const], disabledModels: { codex: ["fast"] } };
  const html = renderToStaticMarkup(
    createElement(
      AgentVisibilityContext,
      { value: visibility },
      createElement(AgentFields, {
        value: { provider: "codex", model: "new-model", effortLevel: "" },
        onChange: vi.fn(),
        discovery,
        defaults: { provider: "codex", model: null, effortLevel: null },
        allowDefault: false,
      }),
    ),
  );
  expect(html).not.toContain('value="grok"');
  expect(html).not.toContain('value="fast"');
  const saved = renderToStaticMarkup(
    createElement(
      AgentVisibilityContext,
      { value: visibility },
      createElement(AgentFields, {
        value: { provider: "codex", model: "fast", effortLevel: "low" },
        onChange: vi.fn(),
        discovery,
        defaults: { provider: "codex", model: null, effortLevel: null },
        allowDefault: false,
      }),
    ),
  );
  expect(saved).toContain('<option value="fast" disabled="" selected="">fast (disabled)</option>');
  expect(saved).toContain('value="low"');
});
