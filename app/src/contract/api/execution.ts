import { agentProviderSchema, timestampSchema, uuidV7Schema } from "#schema";
import { z } from "zod";

/** One native clarifying question. Free-text answers require `allowsOther`. */
export const executionQuestionSchema = z.object({
  id: z.string().min(1).max(200),
  header: z.string(),
  question: z.string(),
  options: z.array(z.object({ label: z.string().min(1), description: z.string() })).max(50),
  multiSelect: z.boolean(),
  allowsOther: z.boolean(),
  /** Secret answers reach the agent but are never written to the timeline. */
  secret: z.boolean(),
});
export type ExecutionQuestion = z.infer<typeof executionQuestionSchema>;

/** Answers keyed by question ID; each value is an option label or free text, such as plan feedback as long as a reply. */
export const questionAnswersSchema = z.record(
  z.string().min(1).max(200),
  z.array(z.string().trim().min(1).max(100_000)).min(1).max(50),
);
export type QuestionAnswers = z.infer<typeof questionAnswersSchema>;

export const executionStateSchema = z.object({
  taskId: uuidV7Schema,
  provider: agentProviderSchema,
  selectedMode: z.string().nullable(),
  effectiveMode: z.string().nullable(),
  pendingMode: z.string().nullable(),
  runId: uuidV7Schema.nullable(),
  sandboxEnabled: z.boolean().nullable(),
  modes: z.array(
    z.object({
      id: z.string().min(1),
      label: z.string().min(1),
      description: z.string(),
      documentationUrl: z.url(),
      available: z.boolean(),
      unavailableReason: z.string().nullable(),
    }),
  ),
  requests: z.array(
    z.object({
      id: uuidV7Schema,
      runId: uuidV7Schema,
      kind: z.enum(["tool", "permission", "question"]),
      title: z.string(),
      detail: z.string(),
      canAllow: z.boolean(),
      /** Answerable native questions; empty for approvals and unsupported questions. */
      questions: z.array(executionQuestionSchema).max(20),
      createdAt: timestampSchema,
    }),
  ),
});
export type ExecutionState = z.infer<typeof executionStateSchema>;
