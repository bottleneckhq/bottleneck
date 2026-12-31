import { expect, test } from "vitest";

import { groupRows, processRows, type Process } from "./groups";

const process = (pid: number, name: string, values: Partial<Process> = {}): Process => ({
  pid,
  parentPid: 1,
  name,
  app: null,
  cpuPercent: 0,
  memoryBytes: 1,
  taskId: null,
  ...values,
});
const list = [
  process(1, "Browser", { app: "Browser", cpuPercent: 5, memoryBytes: 50 }),
  process(2, "Browser Tab", { app: "Browser", cpuPercent: null, memoryBytes: 60 }),
  process(3, "node", { app: "Browser", taskId: "a", cpuPercent: 90, memoryBytes: 10 }),
  process(4, "logd", { cpuPercent: null }),
  process(5, "vitest", { taskId: "b", cpuPercent: 10, memoryBytes: 20 }),
];
const titles = new Map([["a", "Fix login"]]);

test("groups total a task or app, with a task taking its processes from their app", () => {
  const rows = groupRows(list, titles, "cpu");
  expect(rows.map(({ name, cpuPercent, memoryBytes }) => [name, cpuPercent, memoryBytes])).toEqual([
    ["Fix login", 90, 10],
    ["Task", 10, 20],
    ["Browser", 5, 110],
    ["logd", null, 1],
  ]);
  expect(groupRows(list, titles, "memory").map(({ name }) => name)).toEqual([
    "Browser",
    "Task",
    "Fix login",
    "logd",
  ]);
});

test("filtering finds groups by their processes without changing totals", () => {
  const [browser, ...others] = groupRows(list, titles, "cpu", " TAB ");
  expect(others).toEqual([]);
  expect(browser).toMatchObject({ name: "Browser", memoryBytes: 110, processes: [{ pid: 2 }] });
  expect(groupRows(list, titles, "cpu", "browser")[0]?.processes).toHaveLength(2);
  expect(groupRows(list, titles, "cpu", "zzz")).toEqual([]);
});

test("processes sort by the chosen column and filter by name, app, or ID", () => {
  const pids = (...args: [("cpu" | "memory")?, string?]) =>
    processRows(list, args[0] ?? "cpu", args[1]).map(({ processes }) => processes[0]!.pid);
  expect(pids()).toEqual([3, 5, 1, 2, 4]);
  expect(pids("memory")).toEqual([2, 1, 5, 3, 4]);
  expect(pids("cpu", "4")).toEqual([4]);
  expect(pids("cpu", "browser")).toEqual([3, 1, 2]);
});
