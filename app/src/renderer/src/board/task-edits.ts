import type { BottleneckClient } from "#api";
import { agentProviderSchema, type Task } from "#schema";

import type { Upload } from "../../../shared/prompt-drafts.js";
import type { ComposerDraft, ComposerEpic } from "./composer-draft.js";
import { draftFor } from "./task-draft.js";
import { titleFromPrompt } from "./task-display.js";

export const promptDraftFor = (task: Task): ComposerDraft => ({
  ...draftFor(task),
  projectId: task.projectId,
});

/** Edits to a task that has never started. */
export interface TaskEdits {
  title: string;
  draft: ComposerDraft;
  images: Upload[];
  /** The epic to move the task to, or null for none. Undefined keeps its own. */
  epic: ComposerEpic | null | undefined;
  /** The tasks to finish before this one. Undefined keeps the saved ones. */
  dependsOn?: string[] | undefined;
  mode: string | null;
}

/** A blank title comes from the prompt; with neither, the task keeps the title it has. */
export function draftTitle(task: Pick<Task, "title">, title: string, body: string): string {
  return title.trim() || titleFromPrompt(body) || task.title;
}

/** Takes changes made to a task elsewhere, except in fields the user has edited here. */
export function followTask(draft: ComposerDraft, previous: Task, task: Task): ComposerDraft {
  const before = promptDraftFor(previous);
  const after = promptDraftFor(task);
  const next = { ...draft };
  for (const field of ["body", "projectId", "provider", "model", "effortLevel"] as const)
    if (draft[field] === before[field]) next[field] = after[field];
  return next;
}

/** Writes only what differs from `task`, so it never undoes a change made elsewhere. */
export async function saveTaskEdits(
  client: BottleneckClient,
  task: Task,
  { title, draft, images, epic, dependsOn, mode }: TaskEdits,
  /** Told of steps that must not be repeated if a later one fails and the user tries again. */
  steps: { imagesSaved?: () => void; epicCreated?: (epic: ComposerEpic) => void } = {},
): Promise<Task> {
  const { id } = task;
  let saved = task;
  const setEpic = async (epicId: string | null) => {
    if (epicId !== (saved.epicId ?? null))
      saved = (await client.call("epics.setTask", { taskId: id, epicId })).task;
  };
  // A task can't change projects while it is in an epic.
  if (epic !== undefined && draft.projectId !== task.projectId) await setEpic(null);

  const before = promptDraftFor(task);
  const nextTitle = draftTitle(task, title, draft.body);
  const model = draft.model.trim();
  const effortLevel = draft.effortLevel.trim();
  const changes = {
    ...(nextTitle !== task.title && { title: nextTitle }),
    ...(draft.body !== before.body && { body: draft.body }),
    ...(draft.projectId !== before.projectId && { projectId: draft.projectId }),
    ...(draft.provider !== before.provider && {
      provider: draft.provider ? agentProviderSchema.parse(draft.provider) : null,
    }),
    ...(model !== before.model && { model: model || null }),
    ...(effortLevel !== before.effortLevel && { effortLevel: effortLevel || null }),
    ...(dependsOn && { dependsOn }),
    ...(images.length > 0 && { attachments: images }),
  };
  if (Object.keys(changes).length > 0)
    saved = (await client.call("tasks.update", { id, ...changes })).task;
  if (images.length > 0) steps.imagesSaved?.();

  if (epic === null) await setEpic(null);
  else if (epic?.id) await setEpic(epic.id);
  else if (epic) {
    const { projectId, title } = epic;
    const created = (await client.call("epics.create", { projectId, title, body: "" })).epic;
    // Epics can't be deleted, so trying again must reuse this one.
    steps.epicCreated?.({ projectId, id: created.id, title });
    await setEpic(created.id);
  }
  if (mode) await client.call("tasks.setPermissionMode", { id, mode });
  return saved;
}
