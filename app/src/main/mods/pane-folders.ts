import { z } from "zod";

import type { SettingsService } from "../services/settings.js";

const identity = { scope: "app", projectId: null, key: "terminal.paneFolders" } as const;
/** Closed panes are never reopened under their ID, so old entries only need to age out. */
const maxPanes = 200;

const paneSchema = z.object({ paneId: z.string(), start: z.string(), folder: z.string() });

export interface PaneFolders {
  /** The folder a pane's shell was last in, if it started from `start`. */
  get(paneId: string, start: string): string | undefined;
  /** Remembers where a pane's shell went, or forgets the pane once it is back at `start`. */
  set(paneId: string, start: string, folder: string): void;
}

export function createPaneFolders(
  settings: Pick<SettingsService, "get" | "update">,
  deviceId: string,
): PaneFolders {
  // Paths only make sense on the device that saved them.
  const saved = z.object({ deviceId: z.literal(deviceId), panes: z.array(paneSchema) });
  const read = () => saved.safeParse(settings.get(identity)?.value).data?.panes ?? [];
  return {
    get: (paneId, start) =>
      read().find((pane) => pane.paneId === paneId && pane.start === start)?.folder,
    set(paneId, start, folder) {
      const before = read();
      const panes = before.filter((pane) => pane.paneId !== paneId);
      if (folder !== start) panes.push({ paneId, start, folder });
      else if (panes.length === before.length) return;
      settings.update({ ...identity, value: { deviceId, panes: panes.slice(-maxPanes) } });
    },
  };
}
