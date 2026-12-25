import { z } from "zod";

import { diffComparisonSchema, directorySchema } from "./workspace.js";

/** Comments one reply can carry. */
export const MAX_COMMENTS = 50;

/** A line in one version of a file. Removed lines are only in the `old` one. */
const diffLineSchema = z.object({
  side: z.enum(["old", "new"]),
  line: z.number().int().positive(),
});
export type DiffLine = z.infer<typeof diffLineSchema>;

/** What the user says about some lines of a diff, sent to the agent with a reply. */
export const diffCommentSchema = z.object({
  path: z.string().min(1).max(4096),
  /** The extra directory `path` is in; leave it out for the project folder's repository. */
  directory: z.exactOptional(directorySchema.max(255)),
  /** The comparison the lines were read from. */
  compare: diffComparisonSchema,
  /** The first and last lines, in the order the diff shows them. */
  start: diffLineSchema,
  end: diffLineSchema,
  /** Those lines as the diff shows them, each after its " ", "+", or "-". */
  excerpt: z.string().min(1).max(20_000),
  text: z.string().trim().min(1).max(10_000),
});
export type DiffComment = z.infer<typeof diffCommentSchema>;
