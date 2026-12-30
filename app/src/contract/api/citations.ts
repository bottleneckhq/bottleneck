import { z } from "zod";

/** Citations one reply can carry. */
export const MAX_CITATIONS = 20;

/** A passage of an agent's response that the user replies to. */
export const citationSchema = z.object({
  /** The passage as Markdown, so its links and references still work. */
  excerpt: z.string().trim().min(1).max(20_000),
  /** What the user says about it. */
  comment: z.exactOptional(z.string().trim().max(10_000)),
});
export type Citation = z.infer<typeof citationSchema>;
