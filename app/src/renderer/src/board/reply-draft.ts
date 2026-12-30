import { MAX_COMMENTS, citationSchema, type BottleneckClient, type Citation } from "#api";

import {
  replyCommentSchema,
  type CommentsRequest,
  type ReplyComment,
} from "../../../contract/mod/comments.js";
import { readUploads, replyDraftKeyPrefix, type Upload } from "../../../shared/prompt-drafts.js";
import { createDraftAutosave } from "./composer-draft.js";

/** A cited passage waiting in an unsent reply. */
export type ReplyCitation = Citation & { id: string };

/** A reply the user has not sent yet. */
export interface ReplyDraft {
  body: string;
  attachments: Upload[];
  /** Comments on the task's diff, numbered in this order. */
  comments: ReplyComment[];
  citations: ReplyCitation[];
}

export interface ReplyDraftState extends ReplyDraft {
  /** Why the draft could not be loaded or saved. The text stays in memory either way. */
  error: unknown;
}

const empty: ReplyDraftState = {
  body: "",
  attachments: [],
  comments: [],
  citations: [],
  error: null,
};

const identity = (taskId: string) =>
  ({ scope: "app", projectId: null, key: `${replyDraftKeyPrefix}${taskId}` }) as const;

export function hasReplyContent({ body, attachments, comments, citations }: ReplyDraft): boolean {
  return (
    Boolean(body.trim()) || attachments.length > 0 || comments.length > 0 || citations.length > 0
  );
}

function readCitations(value: unknown): ReplyCitation[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const citation = citationSchema.safeParse(item).data;
    const id = (item as { id?: unknown } | null)?.id;
    if (!citation || typeof id !== "string") return [];
    // A comment is kept as typed; trimming it here would eat a trailing space.
    const { comment } = item as { comment?: string };
    return [{ ...citation, ...(comment !== undefined && { comment }), id }];
  });
}

function readReply(value: unknown): ReplyDraft {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return empty;
  const { body, attachments, comments, citations } = value as Record<string, unknown>;
  return {
    body: typeof body === "string" ? body : "",
    attachments: readUploads(attachments),
    comments: Array.isArray(comments)
      ? comments.flatMap((comment) => replyCommentSchema.safeParse(comment).data ?? [])
      : [],
    citations: readCitations(citations),
  };
}

function editComments(comments: ReplyComment[], request: CommentsRequest): ReplyComment[] {
  if (request.action === "remove") return comments.filter(({ id }) => id !== request.id);
  const { comment } = request;
  const exists = comments.some(({ id }) => id === comment.id);
  if (request.action === "update")
    return exists ? comments.map((item) => (item.id === comment.id ? comment : item)) : comments;
  if (exists) throw new Error("This comment was already added.");
  if (comments.length >= MAX_COMMENTS)
    throw new Error(`A reply can have up to ${MAX_COMMENTS} comments. Send these first.`);
  return [...comments, comment];
}

/**
 * Unsent replies by task, autosaved to settings. A task can be open in task detail and in
 * Workspace panes at once, so they share one draft and a sent reply clears everywhere.
 */
export function createReplyDrafts(client: BottleneckClient) {
  const states = new Map<string, ReplyDraftState>();
  const loads = new Map<string, Promise<void>>();
  const autosaves = new Map<string, ReturnType<typeof createDraftAutosave<ReplyDraft>>>();
  const listeners = new Set<() => void>();
  let pending = Promise.resolve();

  const get = (taskId: string) => states.get(taskId) ?? empty;

  function set(taskId: string, change: Partial<ReplyDraftState>) {
    states.set(taskId, { ...get(taskId), ...change });
    for (const listener of listeners) listener();
  }

  function save(taskId: string, draft: ReplyDraft | null): Promise<void> {
    const value = draft && hasReplyContent(draft) ? { ...draft } : null;
    const saved = pending.then(async () => {
      await client.call("settings.update", { ...identity(taskId), value });
    });
    // A failed write is reported to its caller but must not block later edits.
    pending = saved.catch(() => {});
    return saved;
  }

  function autosave(taskId: string) {
    let current = autosaves.get(taskId);
    if (!current) {
      current = createDraftAutosave<ReplyDraft>({ save: (draft) => save(taskId, draft) }, (error) =>
        set(taskId, { error }),
      );
      autosaves.set(taskId, current);
    }
    return current;
  }

  function update(taskId: string, edit: (current: ReplyDraft) => Partial<ReplyDraft>) {
    const { body, attachments, comments, citations } = get(taskId);
    const current = { body, attachments, comments, citations };
    const next = { ...current, ...edit(current) };
    set(taskId, next);
    autosave(taskId).schedule(next);
    // A sent or cleared reply must not come back if the app stops before the debounce ends.
    if (!hasReplyContent(next)) void autosave(taskId).flush();
  }

  /** Reads a task's saved reply once; text typed before it arrives wins. */
  function load(taskId: string): Promise<void> {
    let load = loads.get(taskId);
    if (!load) {
      load = client.call("settings.get", identity(taskId)).then(
        ({ setting }) => {
          const saved = readReply(setting?.value);
          if (!autosaves.has(taskId)) set(taskId, { ...saved, error: null });
          // Comments wait for this, so typing first can't have changed them.
          else if (saved.comments.length > 0) update(taskId, () => ({ comments: saved.comments }));
        },
        (error: unknown) => {
          loads.delete(taskId);
          set(taskId, { error });
        },
      );
      loads.set(taskId, load);
    }
    return load;
  }

  return {
    get,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
    update,
    /** Changes the comments a mod keeps in the reply, once the saved reply is known. */
    async editComments(taskId: string, request: CommentsRequest): Promise<void> {
      await load(taskId);
      if (!loads.has(taskId)) throw get(taskId).error;
      const { comments } = get(taskId);
      const next = editComments(comments, request);
      if (next !== comments) update(taskId, () => ({ comments: next }));
    },
    async flush(taskId: string): Promise<void> {
      await autosaves.get(taskId)?.flush();
    },
  };
}
