import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

import { readClaudeCacheEstimate } from "./claude-resume.js";

const sessionId = "e9a49111-ab0e-4496-8418-42117fba0789";
const responseTime = Date.parse("2026-12-20T18:39:49.944Z");
const response = {
  sessionId,
  timestamp: new Date(responseTime).toISOString(),
  type: "assistant",
  isSidechain: false,
  message: {
    model: "claude-opus-5-5",
    usage: {
      input_tokens: 2,
      cache_read_input_tokens: 13_655,
      cache_creation_input_tokens: 225_726,
      cache_creation: { ephemeral_1h_input_tokens: 225_726 },
    },
  },
};
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bottleneck-claude-resume-"));
});
afterEach(async () => rm(root, { recursive: true, force: true }));

async function save(rows: unknown[], directory = "-task-worktree") {
  const folder = join(root, "projects", directory);
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, `${sessionId}.jsonl`),
    rows.map((row) => JSON.stringify(row)).join("\n"),
  );
}

const read = (cwd = "/task/worktree") =>
  readClaudeCacheEstimate(sessionId, cwd, { CLAUDE_CONFIG_DIR: root });

test("estimates the cold retry from the last real response, ignoring the limit notice and sidechain", async () => {
  await save([
    response,
    { ...response, isSidechain: true },
    { ...response, message: { model: "<synthetic>" } },
  ]);
  await expect(read()).resolves.toEqual({
    contextTokens: 239_383,
    recacheTokens: 239_381,
    expiresAt: responseTime + 60 * 60_000,
  });
});

test("inherits a five-minute cache lifetime from the last write and starts it at the latest hit", async () => {
  await save([
    {
      ...response,
      message: {
        ...response.message,
        usage: {
          ...response.message.usage,
          cache_creation: { ephemeral_5m_input_tokens: 225_726 },
        },
      },
    },
    {
      ...response,
      timestamp: new Date(responseTime + 60_000).toISOString(),
      message: {
        ...response.message,
        usage: { input_tokens: 2, cache_read_input_tokens: 240_000 },
      },
    },
  ]);
  await expect(read()).resolves.toEqual({
    contextTokens: 240_002,
    recacheTokens: 240_000,
    expiresAt: responseTime + 6 * 60_000,
  });
});

test("can find a session after the original worktree is removed, but declines ambiguous copies", async () => {
  await save([response]);
  await expect(read("/original/repo")).resolves.toMatchObject({ contextTokens: 239_383 });
  await save([response], "duplicate-project");
  await expect(read("/original/repo")).resolves.toBeNull();
  await expect(read()).resolves.toMatchObject({ contextTokens: 239_383 });
});

test("suppresses a stale estimate after compaction and handles missing sessions", async () => {
  await expect(read()).resolves.toBeNull();
  await save([response, { sessionId, type: "system", subtype: "compact_boundary" }]);
  await expect(read()).resolves.toBeNull();
});
