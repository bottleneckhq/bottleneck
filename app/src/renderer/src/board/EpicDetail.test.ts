import { uuidv7, type Epic, type Project, type Task } from "#schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { prerequisitesLeft } from "../../../shared/task-dependencies";
import { EpicDetail } from "./EpicDetail";
import { ProjectEpics } from "./ProjectEpics";
import { referenceLabel } from "./TaskReferences";
import type { BoardState } from "./use-board";

const record = { createdAt: 1, updatedAt: 1, deletedAt: null, deviceId: uuidv7() };
const project: Project = { ...record, id: uuidv7(), name: "Bottleneck", defaultBranch: null };
const epic: Epic = {
  ...record,
  id: uuidv7(),
  projectId: project.id,
  title: "Launch plan",
  body: "",
};
const task = (title: string, changes: Partial<Task> = {}): Task => ({
  ...record,
  id: uuidv7(),
  projectId: project.id,
  epicId: epic.id,
  title,
  body: "",
  status: "draft",
  needsInputReason: null,
  provider: null,
  model: null,
  effortLevel: null,
  tags: [],
  ...changes,
});
const unrelated = task("Unrelated");
delete unrelated.epicId;
const tasks = [
  task("Older draft"),
  task("Shipped", { status: "done", updatedAt: 9 }),
  unrelated,
  task("In another epic", { epicId: uuidv7() }),
];

function render(shown: Task[], shownEpic = epic) {
  const board: Partial<BoardState> = {
    projects: [project],
    tasks: shown,
    runningTaskIds: new Set<string>(),
    cliTaskIds: new Set<string>(),
    activityPreviews: new Map(),
    waitingFor: prerequisitesLeft(shown),
    runs: [],
    cardWorkspaces: new Map(),
    busy: false,
  };
  return renderToStaticMarkup(
    createElement(EpicDetail, {
      epic: shownEpic,
      board: board as BoardState,
      onClose: vi.fn(),
      onOpenProject: vi.fn(),
      onSelectTask: vi.fn(),
      onDirtyChange: vi.fn(),
    }),
  );
}

test("shows the epic's progress and all its tasks, newest activity first", () => {
  const html = render(tasks);
  expect(html).toContain("Launch plan</button>");
  expect(html).toContain("1 of 2 done");
  expect(
    [...html.matchAll(/aria-label="Remove ([^"]+) from epic"/g)].map(([, name]) => name),
  ).toEqual(["Shipped", "Older draft"]);
  expect(html).not.toContain("Unrelated");
  expect(html).not.toContain("In another epic");
  expect(render([])).toContain("0 of 0 done");
});

test("lists a plan by step, and offers to start only what is ready", () => {
  const schema = task("Schema", { dependsOn: [], status: "done", createdAt: 1, updatedAt: 9 });
  const api = task("API", { dependsOn: [schema.id], createdAt: 2 });
  const screen = task("Screen", { dependsOn: [api.id], createdAt: 3, updatedAt: 20 });
  const html = render([screen, api, schema]);
  expect(
    [...html.matchAll(/<h4>([^<]+)<|aria-label="Remove ([^"]+) from epic"/g)].map(
      ([, step, name]) => step ?? name,
    ),
  ).toEqual(["Step 1", "Schema", "Step 2", "API", "Step 3", "Screen"]);
  expect(html).toContain("Start 1 ready task</button>");
  expect(html).toContain(">Ready</span>");
  expect(html).toContain(">Waiting for API</span>");
  // Without a known order, starting everything could start it in the wrong one.
  expect(render(tasks)).not.toContain("ready");
});

test("offers to set a branch, or to rename the one the epic has", () => {
  const without = render(tasks);
  expect(without).toContain("Set branch</button>");
  expect(without).not.toContain("Stop using");
  const html = render(tasks, { ...epic, branch: "epic/launch" });
  expect(html).toContain("<code>epic/launch</code>");
  expect(html).toContain("Rename</button>");
  expect(html).toContain("Stop using</button>");
});

test("offers the epic's own reference to copy", () => {
  const html = render(tasks);
  expect(html).toContain('aria-label="Copy epic reference"');
  expect(html).toContain(`title="bottleneck-epic#${epic.id}"`);
  expect(html).toContain(referenceLabel({ kind: "epic", id: epic.id }));
});

test("lists a project's epics with their progress", () => {
  const html = renderToStaticMarkup(
    createElement(ProjectEpics, {
      project,
      epics: [epic],
      tasks,
      onOpen: vi.fn(),
      onCreate: vi.fn(),
    }),
  );
  expect(html).toMatch(/Launch plan<\/span><span[^>]*>1 of 2 done/);
});
