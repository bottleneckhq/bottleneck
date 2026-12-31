import type { Epic, Project, Task } from "#schema";
import { createElement, type ReactNode } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";

import { SearchDialog } from "./SearchDialog";

const state = vi.hoisted(() => ({ values: [] as unknown[] }));
vi.mock("./Modal", () => ({ Modal: ({ children }: { children: ReactNode }) => children }));
// Renders the dialog as it looks after typing and searching: query, highlight, agent search.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: (initial: unknown) => [state.values.length ? state.values.shift() : initial, vi.fn()],
}));

const tasks = [
  { id: "resize", title: "Resize the overlay", body: "Drag its borders", status: "done" },
  { id: "popup", title: "Popup colors", body: "", status: "draft" },
].map((task) => ({ ...task, createdAt: 0, updatedAt: 0, projectId: "p" }) as Task);
const epics = [
  {
    id: "drag",
    title: "Drag and drop",
    body: "Pointer interactions",
    createdAt: 0,
    updatedAt: 0,
    projectId: "p",
  } as Epic,
];
const claude = { provider: "claude", model: null } as const;
const render = (agent: typeof claude | null = claude) =>
  renderToStaticMarkup(
    createElement(SearchDialog, {
      tasks,
      epics,
      projects: [{ id: "p", name: "Desktop" } as Project],
      showProjects: true,
      agent,
      onSelect: vi.fn(),
      onClose: vi.fn(),
    }),
  );
beforeEach(() => {
  state.values = [];
});

test("offers the agent after the matches, only for a search and when it's on", () => {
  expect(render()).not.toContain("Ask Claude");
  state.values = ["popup", null, null];
  const html = render();
  expect(html).toContain("<mark>Popup</mark> colors");
  expect(html.indexOf("Ask Claude to find “popup”")).toBeGreaterThan(html.indexOf("colors"));
  state.values = ["popup", null, null];
  expect(render(null)).not.toContain("Ask");
});

test("highlights the agent's row when nothing matches, and shows the prompt that did", () => {
  state.values = ["zebra", null, null];
  expect(render()).toMatch(
    /No matching tasks or epics.*data-highlighted="true"[^>]*><span>Ask Claude/,
  );
  state.values = ["borders", null, null];
  expect(render()).toContain("<small>Drag its <mark>borders</mark></small>");
});

test("shows matching epic titles ahead of matching task prompts", () => {
  expect(render()).not.toContain("Drag and drop");
  state.values = ["drag", null, null];
  const html = render();
  expect(html).toMatch(/data-highlighted="true"[^>]*>.*?<mark>Drag<\/mark> and drop/);
  expect(html).toMatch(/and drop.*?>Desktop<\/span>.*?>Epic<\/span>/);
  expect(html.indexOf("and drop")).toBeLessThan(html.indexOf("its borders"));
  state.values = ["pointer", null, null];
  expect(render()).toContain("No matching tasks or epics");
});

test("lists the agent's tasks first, until the search changes", () => {
  const search = { query: "popup", status: "done", ids: ["resize", "gone"], error: "" };
  state.values = ["popup", null, search];
  const html = render();
  expect(html.indexOf("Resize")).toBeLessThan(html.indexOf("Popup"));
  expect(html).toContain("Claude found 1 likely task.");
  expect(html).not.toContain("Ask Claude");
  state.values = ["popup colors", null, search];
  expect(render()).not.toContain("Resize");
});

test("shows why the agent failed and offers to try again", () => {
  state.values = [
    "popup",
    null,
    { query: "popup", status: "failed", ids: [], error: "Signed out" },
  ];
  const html = render();
  expect(html).toContain("Signed out");
  expect(html).toContain("Ask Claude again");
});
