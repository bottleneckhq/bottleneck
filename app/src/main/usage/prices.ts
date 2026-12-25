import { readFile, rename, writeFile } from "node:fs/promises";

import { z } from "zod";

/** The public model price list, https://github.com/anomalyco/models.dev (MIT). */
const PRICES_URL = "https://models.dev/api.json";
const maxAgeMs = 24 * 60 * 60 * 1000;
const retryAfterMs = 5 * 60 * 1000;

const rates = z.object({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cache_read: z.number().nonnegative().optional(),
  cache_write: z.number().nonnegative().optional(),
});
/** US dollars per million tokens. */
export type Rates = z.infer<typeof rates>;

const priceSchema = rates.extend({
  /** Rates for a request whose whole prompt is longer than `size` tokens. */
  tiers: z
    .array(rates.extend({ tier: z.object({ type: z.literal("context"), size: z.number() }) }))
    .optional()
    .catch(undefined),
});
export type Price = z.infer<typeof priceSchema>;
type PriceTable = Record<string, Record<string, Price>>;

const cacheFileSchema = z.object({
  updatedAt: z.number().int().nonnegative(),
  prices: z.record(z.string(), z.record(z.string(), priceSchema)),
});
type PriceList = z.infer<typeof cacheFileSchema>;

const price = (
  input: number,
  cache_read: number,
  output: number,
  cache_write = input * 1.25,
): Price => ({ input, output, cache_read, cache_write });

/** OpenAI's rates double, and output rises by half, for prompts over 272,000 tokens. */
const openAi = (input: number, cacheRead: number, output: number): Price => ({
  ...price(input, cacheRead, output),
  tiers: [
    {
      ...price(input * 2, cacheRead * 2, output * 1.5),
      tier: { type: "context", size: 272_000 },
    },
  ],
});

/**
 * Used until models.dev has been read once, and for models it does not list. Copied from
 * https://platform.claude.com/docs/en/about-claude/pricing and
 * https://developers.openai.com/api/docs/pricing.
 */
const bundled: PriceList = {
  updatedAt: Date.UTC(2026, 11, 23),
  prices: {
    anthropic: {
      "claude-fable-5-2": price(8, 0.2, 40),
      "claude-fable-5-1": price(10, 0.25, 50),
      "claude-fable-5": price(10, 1, 50),
      "claude-opus-5-6": price(4, 0.2, 20),
      "claude-opus-5-5": price(4, 0.2, 20),
      "claude-opus-5": price(5, 0.5, 25),
      "claude-opus-4-8": price(5, 0.5, 25),
      "claude-opus-4-7": price(5, 0.5, 25),
      "claude-opus-4-6": price(5, 0.5, 25),
      "claude-opus-4-5": price(5, 0.5, 25),
      "claude-sonnet-5-6": price(2, 0.1, 10),
      "claude-sonnet-5-5": price(2, 0.1, 10),
      "claude-sonnet-5": price(2, 0.2, 10),
      "claude-sonnet-4-6": price(3, 0.3, 15),
      "claude-sonnet-4-5": price(3, 0.3, 15),
      "claude-haiku-5-5": {
        ...price(0.1, 0.01, 0.5),
        tiers: [{ ...price(0.5, 0.05, 2.5), tier: { type: "context", size: 100_000 } }],
      },
      "claude-haiku-4-5": price(1, 0.1, 5),
    },
    openai: {
      "gpt-6.3-astra": openAi(8, 0.4, 40),
      "gpt-6.2-astra": openAi(8, 0.4, 40),
      "gpt-6-astra": openAi(10, 1, 50),
      "gpt-6.2-sol": openAi(2, 0.1, 10),
      "gpt-6.1-sol": openAi(2, 0.1, 10),
      "gpt-6-sol": openAi(2, 0.2, 10),
      "gpt-6.1-terra": openAi(1, 0.05, 5),
      "gpt-6-luna": openAi(0.1, 0.01, 0.5),
    },
  },
};

/** Keeps the prices from a models.dev response, skipping entries it cannot read. */
export function parsePrices(response: unknown): PriceTable {
  const vendors = z
    .record(
      z.string(),
      z.object({ models: z.record(z.string(), z.unknown()) }).catch({ models: {} }),
    )
    .parse(response);
  const table: PriceTable = {};
  for (const [vendor, { models }] of Object.entries(vendors)) {
    const priced = Object.entries(models).flatMap(([id, model]) => {
      const cost = z.object({ cost: priceSchema }).safeParse(model);
      return cost.success ? [[id, cost.data.cost] as const] : [];
    });
    if (priced.length > 0) table[vendor] = Object.fromEntries(priced);
  }
  if (Object.keys(table).length === 0) throw new Error("The price list has no prices.");
  return table;
}

function find(list: PriceList, vendor: string, model: string): Price | null {
  const models = Object.hasOwn(list.prices, vendor) ? list.prices[vendor]! : {};
  // Dated releases, such as claude-haiku-4-5-20251001, cost the same as their alias.
  for (const id of [model, model.replace(/-\d{8}$/, "")])
    if (Object.hasOwn(models, id)) return models[id]!;
  return null;
}

async function download(): Promise<unknown> {
  const response = await fetch(PRICES_URL, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Prices could not be read (status ${response.status})`);
  return response.json();
}

export interface PriceLookup {
  source: "models.dev" | "bundled";
  updatedAt: number;
  find: (vendor: string, model: string) => Price | null;
}

export interface ModelPrices {
  get: () => Promise<PriceLookup>;
}

/**
 * Prices from models.dev, saved at `path` and refreshed at most daily, only when asked for.
 * A saved list is used at once while a newer one loads; without one, this waits for the first.
 */
export function createModelPrices(
  path: string,
  load: () => Promise<unknown> = download,
  now: () => number = Date.now,
): ModelPrices {
  let current: PriceList | null = null;
  let saved: Promise<void> | null = null;
  let refreshing: Promise<void> | null = null;
  let failedAt = -Infinity;

  async function readSaved() {
    try {
      current = cacheFileSchema.parse(JSON.parse(await readFile(path, "utf8")));
    } catch {
      /* Not saved yet, or written by another version. */
    }
  }

  async function refresh() {
    try {
      const next = { updatedAt: now(), prices: parsePrices(await load()) };
      current = next;
      await writeFile(`${path}.tmp`, JSON.stringify(next));
      await rename(`${path}.tmp`, path);
    } catch {
      // Offline, or the folder is not writable. The list in memory or the bundled one still works.
      failedAt = now();
    }
  }

  return {
    async get() {
      await (saved ??= readSaved());
      const age = now() - (current?.updatedAt ?? -Infinity);
      if ((age > maxAgeMs || age < 0) && now() - failedAt > retryAfterMs)
        refreshing ??= refresh().finally(() => {
          refreshing = null;
        });
      if (!current) await refreshing;
      const list = current;
      return {
        source: list ? "models.dev" : "bundled",
        updatedAt: (list ?? bundled).updatedAt,
        find: (vendor, model) =>
          (list && find(list, vendor, model)) ?? find(bundled, vendor, model),
      };
    },
  };
}
