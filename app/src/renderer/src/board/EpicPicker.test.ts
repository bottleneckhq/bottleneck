import { expect, test } from "vitest";
import { uuidv7, type Epic, type Task } from "#schema";

import { editedEpic } from "./composer-draft";
import { epicOptions } from "./EpicPicker";

const projectId = uuidv7();
function task(title: string, updatedAt: number, fields: Partial<Task> = {}): Task {
  return {
    id: uuidv7(),
    projectId,
    title,
    body: "",
    status: "draft",
    needsInputReason: null,
    provider: null,
    model: null,
    effortLevel: null,
    tags: [],
    createdAt: 1,
    updatedAt,
    deletedAt: null,
    deviceId: uuidv7(),
    ...fields,
  };
}
function epic(title: string, updatedAt: number, fields: Partial<Epic> = {}): Epic {
  return {
    id: uuidv7(),
    projectId,
    title,
    body: "",
    createdAt: 1,
    updatedAt,
    deletedAt: null,
    deviceId: uuidv7(),
    ...fields,
  };
}
const onboarding = epic("Onboarding", 1, { body: "Notes about usage" });
const usage = epic("Usage views", 2);
const epics = [onboarding, usage, epic("Elsewhere", 3, { projectId: uuidv7() })];
const tasks = [
  task("Welcome page", 4, { epicId: onboarding.id, status: "done" }),
  task("Sign-in", 5, { epicId: onboarding.id }),
];
const labels = (query: string, chosen?: Parameters<typeof epicOptions>[4]) =>
  epicOptions(epics, tasks, projectId, query, chosen).map(({ label }) => label);

test("lists the project's epics, most recent first, with their progress", () => {
  expect(epicOptions(epics, tasks, projectId, "")).toEqual([
    {
      key: usage.id,
      label: "Usage views",
      detail: "0/0",
      value: { projectId, id: usage.id, title: "Usage views" },
    },
    {
      key: onboarding.id,
      label: "Onboarding",
      detail: "1/2",
      value: { projectId, id: onboarding.id, title: "Onboarding" },
    },
  ]);
});

test("searches titles and offers to create an epic unless a title matches exactly", () => {
  expect(labels(" ONB ")).toEqual(["Onboarding", "Create “ONB”"]);
  expect(labels("onboarding")).toEqual(["Onboarding"]);
  expect(epicOptions(epics, tasks, projectId, " Billing ")).toEqual([
    {
      key: "create",
      label: "Create “Billing”",
      detail: "",
      value: { projectId, title: "Billing" },
    },
  ]);
});

test("can clear the choice and keeps an epic that is not created yet", () => {
  const existing = { projectId, id: usage.id, title: usage.title };
  expect(labels("", existing)).toEqual(["No epic", "Usage views", "Onboarding"]);
  const unsaved = { projectId, title: "Billing" };
  expect(labels("", unsaved)).toEqual(["No epic", "Billing", "Usage views", "Onboarding"]);
  expect(labels("billing", unsaved)).toEqual(["Billing"]);
});

test("an edited task keeps its epic until another choice or project replaces it", () => {
  const own = { projectId, epicId: usage.id };
  const usageChoice = { projectId, id: usage.id, title: "Usage views" };
  const elsewhere = { projectId: uuidv7(), title: "Elsewhere" };
  expect(editedEpic(own, epics, projectId, undefined)).toEqual(usageChoice);
  expect(editedEpic(own, epics, projectId, null)).toBeUndefined();
  expect(editedEpic(own, epics, elsewhere.projectId, undefined)).toBeUndefined();
  expect(editedEpic(own, epics, elsewhere.projectId, elsewhere)).toEqual(elsewhere);
  expect(editedEpic({ projectId }, epics, projectId, undefined)).toBeUndefined();
  expect(editedEpic({ projectId }, epics, projectId, elsewhere)).toBeUndefined();
});
