import { uuidv7, type Task } from "#schema";
import { expect, test } from "vitest";

import { planSteps, prerequisitesLeft, reaches } from "./task-dependencies.js";

let created = 0;
const task = (title: string, dependsOn?: Task[], status: Task["status"] = "draft"): Task => ({
  id: uuidv7(),
  projectId: uuidv7(),
  title,
  body: "",
  status,
  needsInputReason: null,
  provider: null,
  model: null,
  effortLevel: null,
  tags: [],
  createdAt: ++created,
  updatedAt: 1,
  deletedAt: null,
  deviceId: uuidv7(),
  ...(dependsOn && { dependsOn: dependsOn.map(({ id }) => id) }),
});
const titles = (steps: Task[][] | null) => steps?.map((step) => step.map(({ title }) => title));

test("puts each task right after the last one it needs", () => {
  const schema = task("Schema", []);
  const api = task("API", [schema]);
  const settings = task("Settings", [schema]);
  const screen = task("Screen", [schema, api]);
  const docs = task("Docs");
  expect(titles(planSteps([screen, docs, settings, api, schema]))).toEqual([
    ["Schema", "Docs"],
    ["API", "Settings"],
    ["Screen"],
  ]);
  expect(planSteps([docs, task("Other")])).toBeNull();
});

test("still lists tasks that need each other", () => {
  const a = task("A", []);
  const b = task("B", [a]);
  const c = task("C", [b]);
  b.dependsOn = [c.id];
  expect(titles(planSteps([a, b, c]))).toEqual([["A"], ["B", "C"]]);
  expect(reaches(b.id, a.id, (id) => [a, b, c].find((item) => item.id === id)!.dependsOn!)).toBe(
    false,
  );
});

test("a draft waits until its prerequisites are done, or archived", () => {
  const done = task("Done", [], "done");
  const review = task("In review", [], "pending_approval");
  const archived = task("Archived");
  const waiting = task("Waiting", [done, review, archived]);
  const ready = task("Ready", [done]);
  const unknown = task("Unknown");
  const left = prerequisitesLeft([done, review, waiting, ready, unknown]);
  expect([...left]).toEqual([
    [waiting.id, [review]],
    [ready.id, []],
  ]);
});
