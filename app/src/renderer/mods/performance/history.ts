export interface Sample {
  at: number;
  /** Percent of all cores. */
  cpu: number;
  /** Percent of installed memory. */
  memory: number;
}

export const historyLength = 5 * 60_000;
/** Samples arrive every few seconds, so a longer break means the pane was hidden or paused. */
const gapAfter = 10_000;

/** Adds a sample and drops ones too old to show. A repeat of the last sample is ignored. */
export function addSample(samples: readonly Sample[], sample: Sample): Sample[] {
  const last = samples.at(-1);
  if (last?.at === sample.at) return [...samples];
  // The clock was set back, so the earlier times no longer fit on the axis.
  if (last && last.at > sample.at) return [sample];
  return [...samples.filter(({ at }) => at >= sample.at - historyLength), sample];
}

/** Runs of samples without a break, each drawn as its own line. */
export function segments(samples: readonly Sample[]): Sample[][] {
  const runs: Sample[][] = [];
  let previous: Sample | undefined;
  for (const sample of samples) {
    if (previous && sample.at - previous.at <= gapAfter) runs.at(-1)!.push(sample);
    else runs.push([sample]);
    previous = sample;
  }
  return runs;
}

/** The sample nearest a point on the axis, from 0 (oldest) to 1 (latest). */
export function sampleAt(samples: readonly Sample[], position: number): Sample | undefined {
  const end = samples.at(-1)?.at;
  if (end === undefined) return undefined;
  const at = end - (1 - position) * historyLength;
  return samples.reduce((best, sample) =>
    Math.abs(sample.at - at) < Math.abs(best.at - at) ? sample : best,
  );
}
