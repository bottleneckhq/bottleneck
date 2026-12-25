import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createModelPrices, parsePrices } from "./prices.js";

const day = 24 * 60 * 60 * 1000;
const response = (input: number) => ({
  anthropic: {
    name: "Anthropic",
    models: {
      "claude-next": { cost: { input, output: 20, cache_read: 0.2, cache_write: 5 } },
      "no-price": { name: "Free text only" },
      malformed: { cost: { input: "4" } },
    },
  },
  empty: { models: {} },
});

let folder: string;
let path: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "bottleneck-prices-"));
  path = join(folder, "model-prices.json");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test("keeps readable prices and rejects a list without any", () => {
  expect(parsePrices(response(4))).toEqual({
    anthropic: { "claude-next": { input: 4, output: 20, cache_read: 0.2, cache_write: 5 } },
  });
  expect(() => parsePrices({ anthropic: { models: {} } })).toThrow("no prices");
});

test("saves fetched prices, and serves them while a daily refresh loads", async () => {
  let time = 10 * day;
  const load = vi.fn(async () => response(4));
  const first = await createModelPrices(path, load, () => time).get();
  expect(first).toMatchObject({ source: "models.dev", updatedAt: 10 * day });
  expect(first.find("anthropic", "claude-next")?.input).toBe(4);
  // Models that models.dev does not list fall back to the bundled prices.
  expect(first.find("openai", "gpt-6.2-sol")?.input).toBe(2);
  expect(first.find("anthropic", "constructor")).toBeNull();

  time += day / 2;
  const offline = vi.fn(async () => Promise.reject(new Error("offline")));
  const restarted = createModelPrices(path, offline, () => time);
  expect((await restarted.get()).find("anthropic", "claude-next")?.input).toBe(4);
  expect(offline).not.toHaveBeenCalled();

  time += day;
  load.mockResolvedValue(response(9));
  const stale = createModelPrices(path, load, () => time);
  expect((await stale.get()).find("anthropic", "claude-next")?.input).toBe(4);
  await vi.waitFor(async () =>
    expect((await stale.get()).find("anthropic", "claude-next")?.input).toBe(9),
  );
});

test("uses the bundled prices offline and waits before trying again", async () => {
  let time = day;
  const load = vi.fn(async () => Promise.reject(new Error("offline")));
  const prices = createModelPrices(path, load, () => time);
  const lookup = await prices.get();
  expect(lookup.source).toBe("bundled");
  expect(lookup.find("anthropic", "claude-haiku-4-5-20251001")?.input).toBe(1);
  expect(lookup.find("anthropic", "claude-unknown")).toBeNull();
  await prices.get();
  expect(load).toHaveBeenCalledTimes(1);
  time += 6 * 60 * 1000;
  await prices.get();
  expect(load).toHaveBeenCalledTimes(2);
});
