import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { uuidv7 } from "#schema";
import { readCodexCacheEstimate } from "./codex-resume.js";

test("older Codex sessions use only the matching rollout's last request until compaction", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-resume-"));
  try {
    const id = uuidv7();
    const folder = join(root, "2026", "12", "21");
    await mkdir(folder, { recursive: true });
    const file = join(folder, `rollout-date-${id}.jsonl`);
    const line = JSON.stringify({
      type: "event_msg",
      timestamp: new Date(1000).toISOString(),
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 900000 },
          last_token_usage: { input_tokens: 210000, cached_input_tokens: 186000 },
        },
      },
    });
    await writeFile(file, line + '\n{"partial"');
    expect(await readCodexCacheEstimate(uuidv7(), root)).toBeNull();
    expect(await readCodexCacheEstimate(id, root)).toEqual({
      contextTokens: 210000,
      cachedTokens: 186000,
      observedAt: 1000,
      expiresAt: null,
    });
    await writeFile(file, line + '\n{"type":"compacted"}\n');
    expect(await readCodexCacheEstimate(id, root)).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
