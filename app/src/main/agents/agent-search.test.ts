import { existsSync } from "node:fs";

import { expect, test } from "vitest";

import {
  searchAnswer,
  searchPrompt,
  searchTasksWithAgent,
  smallCodexModel,
} from "./agent-search.js";

const tasks = [
  { id: "old", title: "Dark theme", body: "", updatedAt: 1 },
  { id: "new", title: "Resize the overlay", body: "Drag the borders", updatedAt: 2 },
];
const claude = { provider: "claude", model: null } as const;
const codex = { provider: "codex", model: "small" } as const;
const run = (agent: typeof claude | typeof codex, body: string, timeoutMs = 5_000) =>
  searchTasksWithAgent(agent, "popup size", tasks, {
    executable: process.execPath,
    args: ["-e", body],
    timeoutMs,
  });

test("numbers tasks from the newest, and shortens or drops them on large boards", () => {
  const { ids, prompt } = searchPrompt('say "hi"', tasks);
  expect(ids).toEqual(["new", "old"]);
  expect(prompt).toContain('Search: "say \\"hi\\""');
  expect(prompt).toContain('{"n":1,"title":"Resize the overlay","prompt":"Drag the borders"}');
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: String(index),
      title: "t".repeat(60),
      body: "b".repeat(1_000),
      updatedAt: index,
    }));
  const large = searchPrompt("x", many(1_000));
  expect(large.ids).toHaveLength(1_000);
  expect(large.prompt.length).toBeLessThan(201_000);
  const huge = searchPrompt("x", many(10_000));
  expect(huge.prompt.length).toBeLessThan(201_000);
  expect(huge.ids[0]).toBe("9999");
  expect(huge.prompt).toContain(`"n":${huge.ids.length},`);
  expect(huge.prompt).not.toContain(`"n":${huge.ids.length + 1},`);
});

test("sends the prompt on stdin and maps the answer to task IDs", async () => {
  const answer = `let input = "";
    process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
      const matches = input.includes("popup size") ? [2, 1, 2, 99, 0] : [];
      console.log(JSON.stringify(ANSWER));
    });`;
  await expect(run(codex, answer.replace("ANSWER", "{ matches }"))).resolves.toEqual([
    "old",
    "new",
  ]);
  await expect(
    run(claude, answer.replace("ANSWER", "{ structured_output: { matches } }")),
  ).resolves.toEqual(["old", "new"]);
});

test("runs in a temporary folder and removes it", async () => {
  const message = await run(codex, "console.error(process.cwd()); process.exit(1)").then(
    () => "",
    (error: Error) => error.message,
  );
  const folder = message.replace("Codex: ", "");
  expect(folder).toContain("bottleneck-search-");
  expect(existsSync(folder)).toBe(false);
});

test("explains failures", async () => {
  await expect(
    run(claude, `console.log('{"is_error":true,"result":"Please run /login"}'); process.exit(1)`),
  ).rejects.toThrow("Claude: Please run /login");
  await expect(run(codex, "console.log('no idea')")).rejects.toThrow("couldn't read");
  await expect(run(codex, "setInterval(() => {}, 1000)", 200)).rejects.toThrow("too long");
  await expect(
    searchTasksWithAgent(codex, "x", tasks, { executable: "/nonexistent/codex" }),
  ).rejects.toThrow("isn't installed");
});

test("returns at most five tasks", () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  expect(searchAnswer("codex", '{"matches":[1,2,3,4,5,6]}', ids)).toHaveLength(5);
});

test("picks Codex's newest small model", () => {
  const models = ["gpt-6-sol", "gpt-5.6-luna", "gpt-6-luna"].map((id) => ({ id }));
  expect(smallCodexModel(models)).toBe("gpt-6-luna");
  expect(smallCodexModel([{ id: "gpt-6-sol" }])).toBeNull();
});
