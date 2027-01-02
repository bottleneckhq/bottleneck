import { GENERAL_PROJECT_ID, type AgentProvider, type Event, type Task } from "#schema";

import {
  modelVisible,
  providerVisible,
  readVisibility,
  visibilityKey,
} from "../../shared/agent-visibility.js";
import type { DelegateRequest } from "../../shared/delegation.js";
import { formatEpicReference, formatTaskReference } from "../../shared/task-references.js";
import type { AgentCatalog } from "../agents/catalog.js";
import { transaction, type Database } from "../db/connection.js";
import {
  proposalSteps,
  suggestedAgent,
  suggestionLabel,
  type Delegate,
  type DelegateModel,
  type Proposal,
  type SuggestedAgent,
} from "../execution/delegation.js";
import type { ExecutionPermissions } from "../execution/permissions.js";
import { ApiError } from "../ipc/router.js";
import { createEpicsService } from "./epics.js";
import type { SettingsService } from "./settings.js";
import type { TaskRepliesService } from "./task-replies.js";
import type { TasksService } from "./tasks.js";

/** OpenCode is left out: each of its tasks needs the user to choose running without a sandbox. */
const suggested: readonly DelegateModel["provider"][] = ["claude", "codex", "grok", "antigravity"];

const linkText = (title: string) => title.replace(/[\\[\]]/g, "\\$&");

/** Asks a task's agent to split its work. Its turn ends in `createDrafts`. */
export function createDelegationRequests(
  tasks: Pick<TasksService, "get">,
  settings: Pick<SettingsService, "get">,
  permissions: Pick<ExecutionPermissions, "setAsidePlan">,
  replies: Pick<TaskRepliesService, "submit">,
  discoverModels: (provider: DelegateModel["provider"]) => Promise<AgentCatalog>,
) {
  /** An agent that isn't installed or signed in has no models to suggest. */
  async function models(): Promise<DelegateModel[]> {
    const visibility = readVisibility(
      settings.get({ scope: "app", projectId: null, key: visibilityKey })?.value,
    );
    const catalogs = await Promise.allSettled(
      suggested
        .filter((provider: AgentProvider) => providerVisible(visibility, provider))
        .map(async (provider) =>
          (await discoverModels(provider)).models
            .filter((model) => modelVisible(visibility, provider, model.id))
            .map(({ id, label, supportedEfforts }) => ({
              provider,
              id,
              label,
              efforts: supportedEfforts,
            })),
        ),
    );
    return catalogs.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  }

  return async ({ taskId, epic, message }: DelegateRequest): Promise<void> => {
    const requested = tasks.get(taskId);
    if (requested.conversation)
      throw new ApiError("invalid_input", "Ask Bot to file these tasks instead.");
    if (epic !== "none" && requested.projectId === GENERAL_PROJECT_ID)
      throw new ApiError("invalid_input", "General has no epics. Choose no epic.");
    if (epic === "current" && !requested.epicId)
      throw new ApiError("invalid_input", "This task is no longer in an epic.");
    const delegate: Delegate = {
      epic: epic === "current" ? requested.epicId! : epic === "new" ? "new" : null,
      models: await models(),
    };
    const place =
      epic === "new" ? " in a new epic" : epic === "current" ? " in this task's epic" : "";
    // Never starts with a slash, which would send the prompt without the instructions.
    const text = [`Split this work into draft tasks${place}.`, message.trim()]
      .filter(Boolean)
      .join("\n\n");
    permissions.setAsidePlan(taskId, (data) => {
      replies.submit({ id: taskId, message: text }, { ...data, delegate });
    });
  };
}

/**
 * Files the tasks an agent proposed, all or none. Returns the list of them for the planning task's
 * timeline.
 */
export function createDrafts(
  db: Database,
  deviceId: string,
  tasks: TasksService,
  { task, delegate, proposal }: { task: Task; delegate: Delegate; proposal: Proposal },
  now = Date.now,
): Pick<Event, "data"> & { message: string } {
  return transaction(db, () => {
    const epics = createEpicsService(db, deviceId, tasks, now);
    const source = formatTaskReference(task.id);
    const epic =
      delegate.epic === "new"
        ? epics.create({
            projectId: task.projectId,
            title: proposal.epic?.title || task.title,
            body: [proposal.epic?.notes, `Planned in ${source}`].filter(Boolean).join("\n\n"),
          }).epic
        : // The task may have been moved while its agent worked.
          (epics
            .list({ projectId: task.projectId })
            .epics.find((item) => item.id === delegate.epic) ?? null);
    const context = `This is one part of a larger plan: ${epic ? formatEpicReference(epic.id) : source}`;
    const steps = proposalSteps(proposal.tasks);
    // The queue starts the oldest task first, and the board shows the latest activity first. So they
    // are created in order, and their times of activity run the other way.
    const at = now();
    const created = new Map<number, { draft: Task; agent: SuggestedAgent; number: number }>();
    for (const { index, item, needs } of steps.flat()) {
      const agent = suggestedAgent(item, delegate.models);
      const draft = tasks.create(
        {
          projectId: task.projectId,
          title: item.title,
          body: `${item.prompt}\n\n${context}`,
          provider: agent.provider,
          model: agent.model,
          effortLevel: agent.effort,
        },
        {
          ...(epic ? { epicId: epic.id } : {}),
          dependsOn: needs.map((need) => created.get(need)!.draft.id),
          createdAt: at,
          updatedAt: at + proposal.tasks.length - 1 - created.size,
        },
      );
      created.set(index, { draft, agent, number: created.size + 1 });
    }
    const advice =
      steps.length > 1
        ? "Merge each step before you start the next. Tasks in the same step can run together."
        : created.size > 1
          ? "None of them depends on another, so you can start them in any order."
          : "Edit it if you like, then start it when you're ready.";
    const count = `${created.size} draft ${created.size === 1 ? "task" : "tasks"}`;
    return {
      message: [
        `Created ${count}${epic ? ` in [${linkText(epic.title)}](${formatEpicReference(epic.id)})` : ""}. ${advice}`,
        ...steps.map((step, position) =>
          [
            ...(steps.length > 1 ? [`**Step ${position + 1}**\n`] : []),
            ...step.map(({ index, needs }) => {
              const { draft, agent, number } = created.get(index)!;
              const after = needs.map((need) => created.get(need)!.number).sort((a, b) => a - b);
              return `${number}. [${linkText(draft.title)}](${formatTaskReference(draft.id)}) · ${suggestionLabel(agent, delegate.models)}${after.length > 0 ? ` · after ${after.join(", ")}` : ""}`;
            }),
          ].join("\n"),
        ),
      ].join("\n\n"),
      data: {
        taskIds: [...created.values()].map(({ draft }) => draft.id),
        epicId: epic?.id ?? null,
      },
    };
  });
}
