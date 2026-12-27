import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { AgentsSettings } from "./AgentsSettings";
import { DefaultAgentPicker } from "./AgentPicker";
import type { BoardState } from "./use-board";

vi.mock("./use-agent-catalog", () => ({
  useAgentCatalog: (provider: string) => ({
    catalog:
      provider === "claude"
        ? {
            provider,
            models: [
              {
                id: "opus",
                label: "Opus",
                isDefault: true,
                supportedEfforts: ["high"],
                defaultEffort: "high",
              },
            ],
          }
        : undefined,
    loading: false,
    error: provider === "claude" ? "" : "Model discovery unavailable",
    refresh: vi.fn(),
  }),
  useCachedAgentCatalog: () => undefined,
}));

const board = {
  defaults: { provider: "claude", model: "opus", effortLevel: "high" },
  visibility: { disabledProviders: ["grok"], disabledModels: { claude: ["opus", "old-model"] } },
  busy: false,
  saveVisibility: vi.fn(),
  saveDefaults: vi.fn(),
} as unknown as BoardState;

test("settings lists all agents and disabled models with toggles, including discovery failures", () => {
  const html = renderToStaticMarkup(createElement(AgentsSettings, { board }));
  for (const provider of ["Codex", "Claude", "Grok", "Custom"]) expect(html).toContain(provider);
  expect(html).toContain('type="checkbox"');
  expect(html).toContain("Opus");
  expect(html).toContain("old-model (saved, unverified)");
  expect(html).toContain("Model discovery unavailable");
  expect(html).not.toContain('name="provider"');
  expect(html).not.toContain("Use agent");
});

test("the navbar picker changes the default agent, model and effort in a dropdown, not a dialog", () => {
  const html = renderToStaticMarkup(createElement(DefaultAgentPicker, { board }));
  expect(html).toContain('aria-label="Agent for new tasks: Claude, Opus, high"');
  expect(html).toMatch(/popover="auto".*aria-label="Refresh models".*name="provider"/);
  expect(html).toContain('name="model"');
  expect(html).toContain('name="effortLevel"');
  expect(html).not.toContain("<dialog");
  expect(html).not.toContain('role="tab"');
  expect(html).not.toContain('type="checkbox"');
});
