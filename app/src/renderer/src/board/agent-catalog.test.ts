import { expect, test, vi, beforeEach } from "vitest";
import { api } from "../api";
import { loadCatalog, selectedModel, cachedCatalog, effortAfterModelChange } from "./agent-catalog";
vi.mock("../api", () => ({ api: { call: vi.fn() } }));
const catalog = {
  provider: "codex" as const,
  models: [
    {
      id: "new",
      label: "Newest",
      isDefault: true,
      supportedEfforts: ["low", "max"],
      defaultEffort: "low",
    },
    {
      id: "fast",
      label: "Fast",
      isDefault: false,
      supportedEfforts: ["low"],
      defaultEffort: "low",
    },
  ],
};
beforeEach(() => vi.mocked(api.call).mockReset());
test("deduplicates pending discovery and retains last catalog after errors", async () => {
  vi.mocked(api.call).mockResolvedValueOnce(catalog);
  const first = loadCatalog("codex");
  expect(loadCatalog("codex")).toBe(first);
  await first;
  expect(cachedCatalog("codex")).toEqual(catalog);
  vi.mocked(api.call).mockRejectedValueOnce(new Error("offline"));
  await expect(loadCatalog("codex")).rejects.toThrow("offline");
  expect(cachedCatalog("codex")).toEqual(catalog);
});
test("uses per-model capabilities and never substitutes for an unknown saved model", () => {
  expect(selectedModel(catalog, null)?.id).toBe("new");
  expect(selectedModel(catalog, "missing")).toBeUndefined();
  expect(effortAfterModelChange(catalog, "fast", "max")).toBe("low");
  expect(effortAfterModelChange(catalog, "fast", "low")).toBe("low");
  expect(effortAfterModelChange(undefined, "new", "low")).toBe("");
});
