import type { HistoryView } from "./history";

export type PaneChoice = { projectId?: string; historyView?: HistoryView };

/** Reads the choice saved with the pane, ignoring anything else. */
export function readChoice(data: unknown): PaneChoice {
  if (!data || typeof data !== "object") return {};
  const { projectId, historyView } = data as Record<string, unknown>;
  return {
    ...(typeof projectId === "string" && { projectId }),
    ...((historyView === "current" || historyView === "local" || historyView === "all") && {
      historyView,
    }),
  };
}
