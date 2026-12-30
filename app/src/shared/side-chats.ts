import { agentProviderSchema, uuidV7Schema, type AgentProvider } from "#schema";
import { z } from "zod";

/** The longest question, and the longest text selected from a response, in characters. */
export const maxSideQuestion = 20_000;
export const maxSideQuote = 8_000;

const chatRequest = { taskId: uuidV7Schema, chatId: uuidV7Schema };

export const sideChatRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), taskId: uuidV7Schema }),
  z.object({
    action: z.literal("ask"),
    taskId: uuidV7Schema,
    /** The question that started the chat this one continues. Without it, a new chat starts. */
    chatId: uuidV7Schema.optional(),
    /** The `run.exited` event a new chat is about. Without it, the chat has the whole conversation. */
    responseId: uuidV7Schema.optional(),
    quote: z.string().trim().min(1).max(maxSideQuote).optional(),
    question: z.string().trim().min(1).max(maxSideQuestion),
    /** Answers when the task's own agent shouldn't be sent replayed history. */
    fallback: z.object({
      provider: agentProviderSchema,
      model: z.string().min(1).nullable(),
      effortLevel: z.string().min(1).nullable(),
    }),
  }),
  z.object({ action: z.literal("stop"), ...chatRequest }),
]);
export type SideChatRequest = z.input<typeof sideChatRequestSchema>;

export interface SideExchange {
  /** The question's event. */
  id: string;
  question: string;
  quote: string | null;
  askedAt: number;
  state: "answering" | "answered" | "stopped" | "failed";
  /** The answer, or why there isn't one. While answering, what the agent is doing. */
  message: string | null;
}

/** A question asked beside a task's conversation, and its follow-ups. */
export interface SideChat {
  /** The first question's event. */
  id: string;
  responseId: string | null;
  provider: AgentProvider;
  /** The agent had only recent messages, not a copy of the session. */
  recentOnly: boolean;
  exchanges: SideExchange[];
}

/** The question in a reply that starts with `/btw` or `/side`, or null for any other reply. */
export function sideQuestion(reply: string): string | null {
  const match = /^\s*\/(?:btw|side)(?:\s+([\s\S]*))?$/i.exec(reply);
  return match ? (match[1] ?? "").trim() : null;
}
