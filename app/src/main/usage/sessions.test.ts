import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";

import { createSessionReader, parseClaudeLog, parseCodexLog } from "./sessions.js";

const at = Date.parse("2026-12-20T10:00:00Z");
const lines = (...values: unknown[]) =>
  Buffer.from(values.map((value) => JSON.stringify(value)).join("\n"));

const claude = (id: string, fields: object = {}, model = "claude-opus-5-6") => ({
  type: "assistant",
  timestamp: "2026-12-20T10:00:00Z",
  sessionId: "session-1",
  requestId: `req-${id}`,
  message: {
    id,
    model,
    usage: {
      input_tokens: 2,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 30,
      cache_creation: { ephemeral_1h_input_tokens: 20, ephemeral_5m_input_tokens: 10 },
      output_tokens: 5,
      ...fields,
    },
  },
});
const codexCount = (total: number, usage: object, timestamp = "2026-12-20T10:00:00Z") => ({
  type: "event_msg",
  timestamp,
  payload: {
    type: "token_count",
    info: { total_token_usage: { total_tokens: total }, last_token_usage: usage },
  },
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bottleneck-usage-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const reader = () =>
  createSessionReader({
    CLAUDE_CONFIG_DIR: join(root, "claude"),
    CODEX_HOME: join(root, "codex"),
    XDG_DATA_HOME: join(root, "data"),
  });

test("counts a Claude response once, though each content block repeats its usage", () => {
  const log = lines(
    { type: "user", message: { content: 'text mentioning "usage"' } },
    claude("a"),
    claude("a"),
    claude("b", { speed: "fast" }),
    claude("c", {}, "<synthetic>"),
  );
  const entries = parseClaudeLog(Buffer.concat([log, Buffer.from('\n{"usage": partial')]));
  expect(entries.map(({ id, fast }) => [id, fast])).toEqual([
    ["claude:a:req-a", false],
    ["claude:b:req-b", true],
  ]);
  expect(entries[0]).toMatchObject({
    session: "session-1",
    at,
    input: 2,
    cacheRead: 100,
    cacheWrite: 30,
    hourCacheWrite: 20,
    output: 5,
  });
});

test("separates Codex's cached input, follows model changes, and skips repeated reports", () => {
  const usage = { input_tokens: 100, cached_input_tokens: 80, output_tokens: 7 };
  const entries = parseCodexLog(
    lines(
      { type: "session_meta", payload: { id: "thread-1", model_provider: "openai" } },
      { type: "turn_context", payload: { model: "gpt-6.2-sol" } },
      { type: "event_msg", payload: { type: "token_count", info: null } },
      codexCount(107, usage),
      codexCount(107, usage, "2026-12-20T10:00:05Z"),
      { type: "turn_context", payload: { model: "gpt-6-luna" } },
      codexCount(214, { ...usage, cache_write_input_tokens: 5 }),
    ),
  );
  expect(entries).toMatchObject([
    { session: "thread-1", model: "gpt-6.2-sol", input: 20, cacheRead: 80, output: 7 },
    { session: "thread-1", model: "gpt-6-luna", input: 15, cacheRead: 80, cacheWrite: 5 },
  ]);
});

test("reads every agent's logs, counts copied responses once, and rereads changed files", async () => {
  const projects = join(root, "claude", "projects", "repo", "session-1", "subagents");
  mkdirSync(projects, { recursive: true });
  writeFileSync(join(projects, "..", "..", "session-1.jsonl"), lines(claude("a")));
  writeFileSync(join(projects, "agent.jsonl"), lines(claude("a"), claude("b")));
  mkdirSync(join(root, "data", "opencode"), { recursive: true });
  const db = new DatabaseSync(join(root, "data", "opencode", "opencode.db"));
  db.exec(`
    CREATE TABLE session_v2 (id TEXT, parent_id TEXT);
    CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);
    INSERT INTO session_v2 VALUES ('parent', NULL), ('child', 'parent');
  `);
  db.prepare("INSERT INTO session_message VALUES ('m1', 'child', 'assistant', ?, ?)").run(
    at,
    JSON.stringify({
      model: { id: "big-pickle", providerID: "opencode" },
      tokens: { input: 10, output: 3, reasoning: 4, cache: { read: 6, write: 0 } },
    }),
  );
  db.close();

  const read = reader();
  const first = await read(at);
  // Codex was never used here, which is not an error.
  expect(first.unreadable).toEqual([]);
  expect(first.entries.map(({ id }) => id).sort()).toEqual([
    "claude:a:req-a",
    "claude:b:req-b",
    "opencode:m1",
  ]);
  expect(first.entries.find(({ provider }) => provider === "opencode")).toMatchObject({
    session: "parent",
    vendor: "opencode",
    input: 10,
    cacheRead: 6,
    output: 7,
  });
  expect((await read(at + 1)).entries).toEqual([]);

  writeFileSync(join(projects, "agent.jsonl"), lines(claude("a"), claude("b"), claude("c")));
  expect((await read(at)).entries).toHaveLength(4);
});

test("reports an agent whose logs cannot be read without losing the others", async () => {
  mkdirSync(join(root, "claude", "projects"), { recursive: true });
  writeFileSync(join(root, "claude", "projects", "a.jsonl"), lines(claude("a")));
  mkdirSync(join(root, "data", "opencode"), { recursive: true });
  writeFileSync(join(root, "data", "opencode", "opencode.db"), "not a database");
  const { entries, unreadable } = await reader()(at);
  expect(entries).toHaveLength(1);
  expect(unreadable).toEqual(["opencode"]);
});
