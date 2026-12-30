import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";

import { findForkPoint } from "./fork-point.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const id = "0199c0f2-51a1-7c21-9474-7832d12d8989";
const time = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const at = (second: number) => Date.parse(time(second));

function logs(provider: "claude" | "codex", entries: object[], folders = ["one"]) {
  const root = mkdtempSync(join(tmpdir(), "bottleneck-fork-"));
  roots.push(root);
  for (const folder of folders) {
    const path = join(root, provider === "claude" ? "projects" : "sessions", folder);
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, provider === "claude" ? `${id}.jsonl` : `rollout-2026-01-01-${id}.jsonl`),
      // A writer can be partway through the last line.
      [...entries.map((entry) => JSON.stringify(entry)), '{"type":"assistant","task_started"'].join(
        "\n",
      ),
    );
  }
  return { CLAUDE_CONFIG_DIR: root, CODEX_HOME: root };
}

const reply = (uuid: string, second: number, more: object = {}) => ({
  type: "assistant",
  uuid,
  timestamp: time(second),
  ...more,
});
const compacted = (second: number) => ({
  type: "system",
  subtype: "compact_boundary",
  uuid: "compacted",
  timestamp: time(second),
});

test("Claude is cut at its last message by then, not a subagent's", async () => {
  const env = logs("claude", [
    reply("first", 1),
    { type: "user", uuid: "user", timestamp: time(2), message: 'about "assistant"' },
    reply("child", 3, { isSidechain: true }),
    reply("later", 9),
  ]);
  expect(await findForkPoint("claude", id, at(5), env)).toBe("first");
  expect(await findForkPoint("claude", id, at(9), env)).toBe("later");
  expect(await findForkPoint("claude", id, at(0), env)).toBeNull();
});

test("Claude can't be cut before a compaction, only after it", async () => {
  const env = logs("claude", [reply("before", 1), compacted(3), reply("after", 5)]);
  expect(await findForkPoint("claude", id, at(2), env)).toBeNull();
  expect(await findForkPoint("claude", id, at(6), env)).toBe("after");
});

test("Codex is cut at the last turn started by then", async () => {
  const turn = (turn_id: string, second: number) => ({
    type: "event_msg",
    timestamp: time(second),
    payload: { type: "task_started", turn_id },
  });
  const env = logs("codex", [turn("one", 1), turn("two", 4)]);
  expect(await findForkPoint("codex", id, at(3), env)).toBe("one");
  expect(await findForkPoint("codex", id, at(8), env)).toBe("two");
});

test("a missing, ambiguous, or malformed session has no fork point", async () => {
  const env = logs("claude", [reply("first", 1)], ["one", "two"]);
  expect(await findForkPoint("claude", id, at(5), env)).toBeNull();
  expect(await findForkPoint("codex", id, at(5), env)).toBeNull();
  expect(await findForkPoint("claude", "../secrets", at(5), env)).toBeNull();
});
