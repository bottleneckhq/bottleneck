import type { BottleneckClient } from "#api";
import { agentProviderSchema, type Epic, type Project, type Task } from "#schema";

import { composerDraftKey, readUploads, type Upload } from "../../../shared/prompt-drafts.js";
import { cleanTags } from "../../../shared/task-tags.js";
import { draftFor, type AgentDraft, type TaskDraft } from "./task-draft.js";
import { initialDefaults, type AgentDefaults } from "./preferences.js";

export type AgentField = keyof AgentDraft;

/** The epic a task joins. Without an `id`, it is created when the task is saved. */
export type ComposerEpic = {
  projectId: string;
  id?: string;
  title: string;
};

export interface ComposerDraft extends TaskDraft {
  projectId: string;
  /**
   * Agent fields the user changed. Other fields only preview what the task resolves to
   * when queued, and are created as unassigned nulls.
   */
  chosen?: Partial<Record<AgentField, true>>;
  permissionMode?: string;
  permissionProvider?: string;
  /** The user's worktree choice for one project; others follow their project's setting. */
  worktree?: { projectId: string; enabled: boolean };
  /** Uploaded images, sent with the prompt when the task is created. */
  attachments?: Upload[];
  tags?: string[];
  /** The epic chosen for one project; it does not apply to others. */
  epic?: ComposerEpic;
}

/**
 * The epic of a task being edited: the user's choice, or the task's own epic when `choice` is
 * undefined. An epic belongs to one project, so it doesn't apply once another is picked.
 */
export function editedEpic(
  task: Pick<Task, "epicId" | "projectId">,
  epics: readonly Epic[],
  projectId: string,
  choice: ComposerEpic | null | undefined,
): ComposerEpic | undefined {
  const epic =
    choice === undefined && task.epicId
      ? {
          projectId: task.projectId,
          id: task.epicId,
          title: epics.find(({ id }) => id === task.epicId)?.title ?? "Epic",
        }
      : choice;
  return epic?.projectId === projectId ? epic : undefined;
}

/** Unchosen agent fields stay unassigned so defaults resolve when the task is queued. */
export function composerAgent(draft: ComposerDraft): AgentDraft {
  const chosen = draft.chosen ?? {};
  return {
    provider: chosen.provider ? draft.provider : "",
    model: chosen.model ? draft.model : "",
    effortLevel: chosen.effortLevel ? draft.effortLevel : "",
  };
}

/**
 * Show unchosen fields as the values queueing resolves to: the app defaults for the
 * default agent, otherwise the agent's CLI defaults.
 */
export function previewDefaults(draft: ComposerDraft, defaults: AgentDefaults): ComposerDraft {
  const chosen = draft.chosen ?? {};
  const provider = chosen.provider ? draft.provider : defaults.provider;
  const inherit = provider === defaults.provider;
  return {
    ...draft,
    provider,
    model: chosen.model ? draft.model : inherit ? (defaults.model ?? "") : "",
    effortLevel: chosen.effortLevel
      ? draft.effortLevel
      : inherit
        ? (defaults.effortLevel ?? "")
        : "",
  };
}

/**
 * Apply an edit to the composer's agent fields, recording each field the user changed.
 * Models and efforts belong to an agent, so changing either also keeps the shown agent.
 * Switching agents drops the old agent's picks unless the edit sets new ones.
 */
export function chooseAgent(
  draft: ComposerDraft,
  next: ComposerDraft,
  defaults: AgentDefaults,
): ComposerDraft {
  const chosen = { ...draft.chosen };
  if (next.provider !== draft.provider) {
    chosen.provider = true;
    delete chosen.model;
    delete chosen.effortLevel;
    if (next.model) chosen.model = true;
    if (next.effortLevel) chosen.effortLevel = true;
  } else {
    if (next.model !== draft.model) chosen.model = true;
    if (next.effortLevel !== draft.effortLevel) chosen.effortLevel = true;
  }
  if (chosen.model || chosen.effortLevel) chosen.provider = true;
  return previewDefaults({ ...next, chosen }, defaults);
}

const identity = { scope: "app", projectId: null, key: composerDraftKey } as const;
const lastProjectIdentity = { ...identity, key: `${composerDraftKey}.lastProject` };

export function restoreComposerDraft(
  saved: ComposerDraft | null,
  lastProjectId: string | null,
  projects: Pick<Project, "id">[],
  projectId: string,
  defaults: AgentDefaults = initialDefaults,
  /** The epic to start in, unless there is an unsent prompt. */
  epic?: ComposerEpic,
): ComposerDraft {
  // Unchosen agent fields preview the current defaults rather than older saved ones.
  const draft: ComposerDraft = saved?.chosen?.provider
    ? saved
    : {
        ...draftFor(),
        projectId: "",
        body: saved?.body ?? "",
        ...(saved?.chosen ? { chosen: saved.chosen } : {}),
        ...(saved?.attachments ? { attachments: saved.attachments } : {}),
        ...(saved?.tags ? { tags: saved.tags } : {}),
        ...(saved?.worktree ? { worktree: saved.worktree } : {}),
        ...(saved?.epic ? { epic: saved.epic } : {}),
      };
  if (
    epic &&
    !saved?.body.trim() &&
    !saved?.attachments?.length &&
    projects.some((project) => project.id === epic.projectId)
  )
    return { ...previewDefaults(draft, defaults), projectId: epic.projectId, epic };
  return {
    ...previewDefaults(draft, defaults),
    projectId:
      [saved?.projectId, lastProjectId, projectId].find((id) =>
        projects.some((project) => project.id === id),
      ) ??
      projects[0]?.id ??
      "",
  };
}

/** Coalesce edits, but flush on close and discard pending edits once cleared. */
export function createDraftAutosave<Draft extends object>(
  storage: { save(value: Draft | null): Promise<void> },
  onSaved: (error: unknown | null) => void,
) {
  let scheduled: Draft | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  let writing = Promise.resolve();

  function cancelScheduled() {
    clearTimeout(timer);
    timer = undefined;
    scheduled = undefined;
  }

  function flush(): Promise<void> {
    if (!scheduled) return writing;
    const value = scheduled;
    const version = revision;
    cancelScheduled();
    writing = storage.save(value).then(
      () => {
        if (version === revision) onSaved(null);
      },
      (error: unknown) => {
        if (version === revision) onSaved(error);
      },
    );
    return writing;
  }

  return {
    schedule(value: Draft) {
      cancelScheduled();
      revision++;
      scheduled = value;
      timer = setTimeout(() => void flush(), 500);
    },
    flush,
    clear(): Promise<void> {
      cancelScheduled();
      revision++;
      return storage.save(null);
    },
  };
}

function readDraft(value: unknown): ComposerDraft | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  if (typeof fields["body"] !== "string" || typeof fields["projectId"] !== "string") return null;
  const provider = agentProviderSchema.safeParse(fields["provider"]);
  const attachments = readUploads(fields["attachments"]);
  const tags = readTags(fields["tags"]);
  const chosen = readChosen(fields);
  const worktree = readWorktree(fields["worktree"]);
  const epic = readEpic(fields["epic"]);
  return {
    projectId: fields["projectId"],
    body: fields["body"],
    provider: provider.success ? provider.data : "",
    model: typeof fields["model"] === "string" ? fields["model"] : "",
    effortLevel: typeof fields["effortLevel"] === "string" ? fields["effortLevel"] : "",
    ...(Object.keys(chosen).length > 0 ? { chosen } : {}),
    ...(typeof fields["permissionMode"] === "string"
      ? { permissionMode: fields["permissionMode"] }
      : {}),
    ...(typeof fields["permissionProvider"] === "string"
      ? { permissionProvider: fields["permissionProvider"] }
      : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(worktree ? { worktree } : {}),
    ...(epic ? { epic } : {}),
  };
}

function readEpic(value: unknown): ComposerEpic | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { projectId, id, title } = value as Record<string, unknown>;
  if (typeof projectId !== "string" || typeof title !== "string" || !title.trim()) return undefined;
  return { projectId, title, ...(typeof id === "string" ? { id } : {}) };
}

function readWorktree(value: unknown): ComposerDraft["worktree"] {
  if (value === null || typeof value !== "object") return undefined;
  const { projectId, enabled } = value as Record<string, unknown>;
  return typeof projectId === "string" && typeof enabled === "boolean"
    ? { projectId, enabled }
    : undefined;
}

const agentFields: AgentField[] = ["provider", "model", "effortLevel"];

/** Prompts saved before per-field choices used `agentChosen` to keep all three. */
function readChosen(fields: Record<string, unknown>): Partial<Record<AgentField, true>> {
  if (fields["agentChosen"] === true) return { provider: true, model: true, effortLevel: true };
  const value = fields["chosen"];
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const saved = value as Record<string, unknown>;
  return Object.fromEntries(
    agentFields.filter((field) => saved[field] === true).map((field) => [field, true]),
  );
}

function readTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return cleanTags(value.filter((tag) => typeof tag === "string"));
}

/** Serialize writes and subsequent reads, including when the dialog closes and reopens. */
export function createComposerDraftStorage(client: BottleneckClient) {
  let pending = Promise.resolve();
  function saveSetting(
    key: string,
    value:
      | Record<
          string,
          | string
          | boolean
          | string[]
          | Upload[]
          | Record<string, true>
          | { projectId: string; enabled: boolean }
          | ComposerEpic
        >
      | string
      | null,
  ): Promise<void> {
    const saved = pending.then(async () => {
      await client.call("settings.update", { ...identity, key, value });
    });
    // A failed write is reported to its caller but must not block later edits.
    pending = saved.catch(() => {});
    return saved;
  }
  return {
    async load(): Promise<ComposerDraft | null> {
      await pending;
      const { setting } = await client.call("settings.get", identity);
      return readDraft(setting?.value);
    },
    async loadLastProject(): Promise<string | null> {
      await pending;
      const { setting } = await client.call("settings.get", lastProjectIdentity);
      return typeof setting?.value === "string" ? setting.value : null;
    },
    saveLastProject(projectId: string): Promise<void> {
      return saveSetting(lastProjectIdentity.key, projectId);
    },
    save(value: ComposerDraft | null): Promise<void> {
      return saveSetting(identity.key, value && { ...value });
    },
  };
}
