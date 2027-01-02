import { uuidV7Schema } from "#schema";
import { z } from "zod";

import { arrangeSteps } from "../../shared/task-dependencies.js";
import { agentName } from "./agent-switch.js";

/** The kind of the event that lists the drafts a turn created. */
export const delegatedKind = "task.delegated";

/** More phases than this is a sign the agent split too finely. */
const taskLimit = 20;

const modelSchema = z.object({
  provider: z.enum(["claude", "codex", "grok", "antigravity"]),
  id: z.string().min(1),
  label: z.string().min(1),
  efforts: z.array(z.string().min(1)),
});
/** A model the agent can suggest. */
export type DelegateModel = z.infer<typeof modelSchema>;

const delegateSchema = z.object({
  /** The epic the drafts join, `new` for one made for them, or null for none. */
  epic: z.union([z.literal("new"), uuidV7Schema]).nullable(),
  /** What was available when the user asked, so a suggestion can be checked when it arrives. */
  models: z.array(modelSchema),
});
/** Saved as `delegate` in the data of the reply that asks for the split, and of its run. */
export type Delegate = z.infer<typeof delegateSchema>;

export function readDelegate(value: unknown): Delegate | null {
  const parsed = delegateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const suggestion = z
  .string()
  .trim()
  .nullish()
  .transform((value) => value || null);

const proposalSchema = z.object({
  epic: z
    .object({ title: z.string().trim().default(""), notes: z.string().trim().default("") })
    .nullish(),
  tasks: z
    .array(
      z.object({
        title: z.string().trim().min(1),
        prompt: z.string().trim().min(1),
        /** Titles of other tasks in the list. */
        dependsOn: z
          .array(z.string().trim().min(1))
          .nullish()
          .transform((value) => value ?? []),
        provider: suggestion,
        model: suggestion,
        effort: suggestion,
      }),
    )
    .min(1)
    .max(taskLimit),
});
export type Proposal = z.infer<typeof proposalSchema>;

/**
 * Added to the prompt of a turn that splits its work. The agent only describes the tasks, because
 * a sandboxed one can't write to Bottleneck's database.
 */
export function delegateInstruction({ epic, models }: Delegate, followUp: boolean): string {
  const shape = {
    ...(epic === "new" ? { epic: { title: "…", notes: "…" } } : {}),
    tasks: [{ title: "…", prompt: "…", dependsOn: ["…"], provider: "…", model: "…", effort: "…" }],
  };
  return [
    followUp
      ? "The user asked you to split this work into tasks, and has replied since. If they now want something else, do that and leave out the block described below. Otherwise:"
      : "",
    `Split the work we planned into tasks for other agents. Don't implement any of it or change any files. Bottleneck creates each task as a draft, which the user can edit before starting it. Reply directly, even in plan mode, rather than submitting a plan for approval.`,
    `- Give each task one outcome that can be reviewed and merged alone. Use as few as make sense, in the order to do them, and at most ${taskLimit}.
- Each agent starts in a fresh session and sees only its own prompt. Include the goal, the decisions and context it needs, the files and names involved, any limits, and how to tell it's done.
- Give each task a different title. In \`dependsOn\`, list the exact titles of the tasks that must be merged before it can start, or leave it empty. Tasks that don't depend on each other may run at the same time, so add a dependency when two would change the same code, but not just because one comes first in the list. Also say in the first line of its prompt which earlier work it builds on.`,
    epic === "new"
      ? "- The tasks go in a new epic. Give it a short title, and Markdown notes with the goal and the decisions the tasks share. Bottleneck shows their order, so leave it out. Don't repeat the whole plan."
      : "",
    models.length > 0
      ? `- For each task, suggest the cheapest model and lowest effort that will do it well, and keep the strongest for the hardest work. Leave out \`provider\`, \`model\`, and \`effort\` to use the user's defaults. Choose from:\n${models.map(modelLine).join("\n")}`
      : "- Leave out `provider`, `model`, and `effort`, so the tasks use the user's defaults.",
    `End your final reply with the tasks as JSON between these tags, with nothing after them. The user sees the list, so don't repeat it.

<bottleneck-tasks>
${JSON.stringify(shape)}
</bottleneck-tasks>`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const modelLine = ({ provider, id, label, efforts }: DelegateModel) =>
  `  - provider \`${provider}\`, model \`${id}\`${label === id ? "" : ` (${label})`}${efforts.length > 0 ? `, effort ${efforts.join(", ")}` : ""}`;

// JSON escapes line breaks, so the braces nearest the tags are always the block's own. An agent may
// also wrap the block, or the JSON inside it, in a code fence.
const block =
  /(?:```\w*\s*)?<bottleneck-tasks>\s*(?:```\w*\s*)?(\{[\s\S]*\})\s*(?:```\s*)?<\/bottleneck-tasks>(?:\s*```)?/;

/** Whether a reply tried to list tasks, readable or not. */
export const proposesTasks = (reply: string): boolean => reply.includes("<bottleneck-tasks>");

/** Separates the tasks `delegateInstruction` asks for from the rest of an agent's reply. */
export function splitProposal(reply: string): { text: string; proposal: Proposal | null } {
  const match = block.exec(reply);
  if (!match) return { text: reply, proposal: null };
  let value: unknown;
  try {
    value = JSON.parse(match[1]!);
  } catch {
    return { text: reply, proposal: null };
  }
  const parsed = proposalSchema.safeParse(value);
  if (!parsed.success) return { text: reply, proposal: null };
  const text = [reply.slice(0, match.index), reply.slice(match.index + match[0].length)]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n");
  return { text, proposal: parsed.data };
}

/**
 * The proposed tasks in the steps to do them in, each with the positions in `proposal.tasks` of the
 * ones it needs. Throws when a title can't be matched or tasks need each other.
 */
export function proposalSteps(
  tasks: Proposal["tasks"],
): { index: number; item: Proposal["tasks"][number]; needs: number[] }[][] {
  const plan = tasks.map((item, index) => ({
    index,
    item,
    needs: [
      ...new Set(
        item.dependsOn.map((title) => {
          const found = tasks.flatMap((other, at) => (same(other.title, title) ? [at] : []));
          if (found.length === 0)
            throw new Error(`“${item.title}” depends on “${title}”, which isn't in the list.`);
          if (found.length > 1)
            throw new Error(
              `“${item.title}” depends on “${title}”, but two tasks have that title.`,
            );
          return found[0]!;
        }),
      ),
    ],
  }));
  const { steps, looped } = arrangeSteps(
    plan,
    ({ index }) => String(index),
    ({ needs }) => needs.map(String),
  );
  if (looped.length > 0)
    throw new Error(
      `These tasks wait for each other: ${looped.map(({ item }) => `“${item.title}”`).join(", ")}.`,
    );
  return steps;
}

/** What a draft is created with. Null leaves a choice to the user's defaults. */
export interface SuggestedAgent {
  provider: DelegateModel["provider"] | null;
  model: string | null;
  effort: string | null;
  /** A suggestion was dropped because it isn't available. */
  replaced: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Keeps the part of a suggestion that this device can run. */
export function suggestedAgent(
  { provider, model, effort }: Proposal["tasks"][number],
  models: readonly DelegateModel[],
): SuggestedAgent {
  if (!provider && !model && !effort)
    return { provider: null, model: null, effort: null, replaced: false };
  const offered = models.filter((item) => !provider || same(item.provider, provider));
  const found = model && offered.find((item) => same(item.id, model) || same(item.label, model));
  // An effort belongs to a model, so it means nothing without one.
  if (!found)
    return {
      provider: provider ? (offered[0]?.provider ?? null) : null,
      model: null,
      effort: null,
      replaced: Boolean(model || effort || offered.length === 0),
    };
  const level = effort ? (found.efforts.find((item) => same(item, effort)) ?? null) : null;
  return {
    provider: found.provider,
    model: found.id,
    effort: level,
    replaced: Boolean(effort) && !level,
  };
}

/** An agent as the list of drafts names it. */
export function suggestionLabel(
  { provider, model, effort, replaced }: SuggestedAgent,
  models: readonly DelegateModel[],
): string {
  const label = models.find((item) => item.provider === provider && item.id === model)?.label;
  const agent = provider ? [agentName(provider), label].filter(Boolean).join(" ") : "default agent";
  return [agent, effort, replaced && "the suggested choice isn't available"]
    .filter(Boolean)
    .join(" · ");
}
