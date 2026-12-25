import { beforeEach, expect, test, vi } from "vitest";

import { addTab, loadTabs, renameTab, tabName } from "./use-workspace-tabs";

const mocks = vi.hoisted(() => ({ saved: new Map<string, unknown>(), call: vi.fn() }));
vi.mock("../api", () => ({ api: { call: mocks.call } }));

beforeEach(() => {
  mocks.saved.clear();
  mocks.call.mockReset();
  mocks.call.mockImplementation(
    async (operation: string, { key, value }: { key: string; value?: unknown }) => {
      if (operation === "settings.update") mocks.saved.set(key, value);
      return { setting: mocks.saved.has(key) ? { value: mocks.saved.get(key) } : null };
    },
  );
});

const arranged = { paneId: "one", content: { kind: "task-list" } };

test("a new tab goes last and is numbered after the others", () => {
  const tabs = addTab(addTab(addTab([], "a"), "b"), "c");
  expect(tabs.map(({ number }) => number)).toEqual([1, 2, 3]);
  expect(addTab(tabs.slice(1), "d")).toEqual([
    { id: "b", number: 2 },
    { id: "c", number: 3 },
    { id: "d", number: 4 },
  ]);
  expect(addTab([], "e")).toEqual([{ id: "e", number: 1 }]);
});

test("a renamed tab keeps its number, and a blank name restores the numbered one", async () => {
  const tabs = addTab(addTab([], "a"), "b");
  const renamed = renameTab(tabs, "b", "  Release  ");
  expect(renamed).toEqual([
    { id: "a", number: 1 },
    { id: "b", number: 2, name: "Release" },
  ]);
  expect(renamed.map(tabName)).toEqual(["Workspace 1", "Release"]);
  expect(renameTab(renamed, "b", " ")).toEqual(tabs);
  expect(renameTab(renamed, "b", "Workspace 2")).toEqual(tabs);

  mocks.saved.set("ui.workspaceTabs", { tabs: renamed });
  expect(await loadTabs()).toEqual(renamed);
});

test("the old Workspace page becomes the first tab, once", async () => {
  mocks.saved.set("ui.workspaceLayout", arranged);
  const tabs = [{ id: "first", number: 1 }];
  expect(await loadTabs()).toEqual(tabs);
  expect(mocks.saved.get("ui.workspaceTabs.first")).toEqual(arranged);
  expect(await loadTabs()).toEqual(tabs);

  // Closing every tab doesn't bring the old page back.
  mocks.saved.set("ui.workspaceTabs", { tabs: [] });
  expect(await loadTabs()).toEqual([]);
});

test.each([undefined, { paneId: "one", content: null }, "damaged"])(
  "starts with no tabs when the old page holds %o",
  async (layout) => {
    if (layout !== undefined) mocks.saved.set("ui.workspaceLayout", layout);
    expect(await loadTabs()).toEqual([]);
    expect(mocks.saved.has("ui.workspaceTabs")).toBe(false);
  },
);
