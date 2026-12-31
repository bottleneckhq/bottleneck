import { expect, test } from "vitest";

import { formatBytes, formatDuration, formatPercent } from "./format";
import { addSample, historyLength, sampleAt, segments, type Sample } from "./history";

const sample = (at: number): Sample => ({ at, cpu: 0, memory: 0 });
const times = (samples: readonly Sample[]) => samples.map(({ at }) => at);

test("history keeps five minutes, ignores repeats, and restarts if the clock goes back", () => {
  let samples = addSample([], sample(1000));
  samples = addSample(samples, sample(1000));
  expect(times(samples)).toEqual([1000]);
  samples = addSample(samples, sample(3000));
  samples = addSample(samples, sample(3000 + historyLength));
  expect(times(samples)).toEqual([3000, 3000 + historyLength]);
  expect(times(addSample(samples, sample(500)))).toEqual([500]);
});

test("time while hidden breaks the line", () => {
  const runs = segments([0, 2000, 4000, 60_000, 62_000].map(sample));
  expect(runs.map(times)).toEqual([
    [0, 2000, 4000],
    [60_000, 62_000],
  ]);
  expect(segments([])).toEqual([]);
});

test("hovering picks the nearest sample", () => {
  const samples = [0, historyLength / 2, historyLength].map(sample);
  expect(sampleAt(samples, 0.1)?.at).toBe(0);
  expect(sampleAt(samples, 0.6)?.at).toBe(historyLength / 2);
  expect(sampleAt(samples, 1)?.at).toBe(historyLength);
  expect(sampleAt([], 1)).toBeUndefined();
});

test("values are short and keep small amounts visible", () => {
  expect([null, 0, 0.42, 9.96, 150.4].map(formatPercent)).toEqual([
    "–",
    "0%",
    "0.4%",
    "10%",
    "150%",
  ]);
  expect(formatBytes(18 * 1024 ** 3, 1024)).toBe("18.0 GB");
  expect(formatBytes(494_384_795_648, 1000)).toBe("494 GB");
  expect(formatBytes(999.6, 1000)).toBe("1 KB");
  expect([59, 3_700, 90_000].map(formatDuration)).toEqual(["0m", "1h 1m", "1d 1h"]);
});
