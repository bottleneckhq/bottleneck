import type { Task } from "#schema";
import { expect, test } from "vitest";

import { highlightMatches, isTypo, matchExcerpt, searchTasks, stem } from "./task-search";

const task = (id: string, updatedAt: number, title: string, body = "") =>
  ({ id, updatedAt, createdAt: 0, title, body }) as Task;
const ids = (tasks: Task[], query: string) => searchTasks(tasks, query).map(({ id }) => id);

// The CLI has the same cases, in cli/internal/board/match_test.go.
test("ranks the exact text, then every word, then some words, with titles before prompts", () => {
  const tasks = [
    task("some", 9, "Model prices"),
    task("every-body", 8, "Agents", "Switching the model"),
    task("every-title", 1, "Switching the model"),
    task("exact-body", 7, "Agents", "Plan model switching"),
    task("exact-title", 2, "Model switching"),
    task("none", 10, "Dark theme"),
  ];
  expect(ids(tasks, " Model  switching ")).toEqual([
    "exact-title",
    "exact-body",
    "every-title",
    "every-body",
    "some",
  ]);
  expect(ids(tasks, "model changing")).toContain("exact-title");
  expect(ids(tasks, "missing")).toEqual([]);
});

test("breaks ties by recent activity, and lists every task without a search", () => {
  const tasks = [
    task("older", 1, "Login page"),
    task("newer", 2, "Login form"),
    task("other", 3, "x"),
  ];
  expect(ids(tasks, "login")).toEqual(["newer", "older"]);
  expect(ids(tasks, " ")).toEqual(["other", "newer", "older"]);
});

test("finds a task by its ID, a copied link, or either end of the ID", () => {
  const id = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
  const tasks = [
    task("0190ffff-0000-7000-8000-000000000000", 3, "Other task"),
    task(id, 1, "Wanted"),
    task("mention", 2, "Follow up", `After bottleneck-task#${id}`),
  ];
  for (const query of [id, ` ${id.toUpperCase()} `, `bottleneck-task#${id}`])
    expect(ids(tasks, query)).toEqual([id, "mention"]);
  expect(ids(tasks, "2e3f4a5b")[0]).toBe(id);
  expect(ids(tasks, "0190a1b2")[0]).toBe(id);
  expect(ids(tasks.slice(0, 2), "3f4a5b")).toEqual([]);
  expect(highlightMatches("Other task", `bottleneck-task#${id}`)).toEqual([
    { text: "Other task", match: false },
  ]);
});

test.each([
  ["switch", "Model switching", true],
  ["switches", "Model switching", true],
  ["swiching", "Model switch", true],
  ["ogin", "Login", true],
  ["page log", "Login page", true],
  ["語", "日本語", true],
  ["c++", "Port to C++", true],
  ["a (b", "Dark theme", false],
  // Common and very short words can't make a match alone.
  ["fix the x", "Move the xylophone", false],
])("searching %s in %s matches: %s", (query, title, matches) => {
  expect(ids([task("a", 1, title)], query)).toHaveLength(matches ? 1 : 0);
});

test.each([
  ["switching", "switch"],
  ["changes", "chang"],
  ["changing", "chang"],
  ["running", "run"],
  ["calls", "cal"],
  ["call", "cal"],
  ["queries", "query"],
  ["process", "proces"],
  ["string", "string"],
  ["used", "used"],
])("stems %s to %s", (word, expected) => {
  expect(stem(word)).toBe(expected);
});

test("accepts one wrong letter in longer words", () => {
  for (const other of ["serch", "seaarch", "seerch", "saerch", "searchs"])
    expect(isTypo("search", other)).toBe(true);
  for (const other of ["perch", "srhc", "research", "sea"])
    expect(isTypo("search", other)).toBe(false);
});

test("highlights what matched, and shows the prompt when the title doesn't", () => {
  const marked = (text: string, query: string) =>
    highlightMatches(text, query)
      .map((part) => (part.match ? `[${part.text}]` : part.text))
      .join("");
  expect(marked("Model switching", "model sw")).toBe("[Model sw]itching");
  expect(marked("Switching the model", "the model switch")).toBe("[Switch]ing the [model]");
  expect(marked("Model switching", "swiching")).toBe("Model [switching]");
  expect(marked("Dark theme", "")).toBe("Dark theme");
  expect(matchExcerpt({ title: "Login", body: "Fix login" }, "login")).toBeNull();
  const excerpt = matchExcerpt(
    { title: "Usage", body: `${"filler ".repeat(30)}\nthe login page ${"more ".repeat(100)}` },
    "login",
  )!;
  expect(excerpt[0]!.text).toMatch(/^…filler/);
  expect(excerpt[1]).toEqual({ text: "login", match: true });
  expect(excerpt.map(({ text }) => text).join("").length).toBeLessThanOrEqual(200);
});
