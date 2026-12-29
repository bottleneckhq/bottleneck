import { z } from "zod";

import { uuidV7Schema } from "#schema";

const dimensions = {
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(1).max(300),
};
const session = { sessionId: z.uuid() };

export const terminalRequestSchema = z.discriminatedUnion("action", [
  // Without a project, main starts the shell in the folder from Settings → General.
  // `directory` is one of the project's names from `projects.directories`.
  z.object({
    action: z.literal("open"),
    projectId: uuidV7Schema.optional(),
    directory: z.string().min(1).optional(),
    ...dimensions,
  }),
  z.object({ action: z.literal("write"), ...session, data: z.string().max(65_536) }),
  z.object({ action: z.literal("resize"), ...session, ...dimensions }),
  z.object({ action: z.literal("read"), ...session }),
  z.object({ action: z.literal("close"), ...session }),
]);

export type TerminalRequest = z.infer<typeof terminalRequestSchema>;

export interface TerminalOutput {
  data: string;
  truncated: boolean;
  exitCode: number | null;
}
