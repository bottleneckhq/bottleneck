export interface CardSelection {
  ids: ReadonlySet<string>;
  /** The last card clicked on its own, where a Shift+click range starts. */
  anchor: string | null;
}

export const noCards: CardSelection = { ids: new Set(), anchor: null };

/**
 * Selects cards the way a file list does. `order` lists the cards on screen, column by column.
 * With both modifiers, the range is added to the cards already selected.
 */
export function selectCard(
  { ids, anchor }: CardSelection,
  order: readonly string[],
  clicked: string,
  { range, toggle }: { range: boolean; toggle: boolean },
): CardSelection {
  const start = range && anchor !== null ? order.indexOf(anchor) : -1;
  if (start >= 0) {
    const end = order.indexOf(clicked);
    const between = order.slice(Math.min(start, end), Math.max(start, end) + 1);
    return { ids: new Set(toggle ? [...ids, ...between] : between), anchor };
  }
  if (!toggle) return { ids: new Set([clicked]), anchor: clicked };
  const next = new Set(ids);
  if (!next.delete(clicked)) next.add(clicked);
  return { ids: next, anchor: clicked };
}
