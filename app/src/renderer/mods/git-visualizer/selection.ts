/** The most commits one comparison accepts, set by the `commits` diff comparison. */
export const maxSelected = 200;

export interface Selection {
  ids: ReadonlySet<string>;
  /** Where a Shift+click range starts. */
  anchor: string | null;
}

export const noSelection: Selection = { ids: new Set(), anchor: null };

/** `history` lists the commit IDs on screen, in order. */
export function select(
  { ids, anchor }: Selection,
  history: readonly string[],
  clicked: string,
  { range, toggle }: { range: boolean; toggle: boolean },
): Selection {
  const start = range && anchor !== null ? history.indexOf(anchor) : -1;
  if (start >= 0) {
    const end = history.indexOf(clicked);
    const between = history.slice(Math.min(start, end), Math.max(start, end) + 1);
    return { ids: new Set(toggle ? [...ids, ...between] : between), anchor };
  }
  if (!toggle) return { ids: new Set([clicked]), anchor: clicked };
  const next = new Set(ids);
  // The last commit stays selected, because Code Diff is still showing it.
  if (!next.delete(clicked) || next.size === 0) next.add(clicked);
  return { ids: next, anchor: clicked };
}

/** Drops commits that a refresh no longer lists. */
export function keepListed({ ids, anchor }: Selection, history: readonly string[]): Selection {
  return {
    ids: new Set(history.filter((id) => ids.has(id))),
    anchor: anchor !== null && history.includes(anchor) ? anchor : null,
  };
}
