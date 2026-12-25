import type { TaskStatus } from "#schema";
import { useEffect, useState, useSyncExternalStore } from "react";

import type { CommentsRequest, ReplyComment } from "../../../contract/mod/comments";
import { api } from "../api";
import { createReplyDrafts, type ReplyDraft } from "./reply-draft";

const drafts = createReplyDrafts(api);

function useSavedDraft(taskId: string | undefined) {
  useEffect(() => {
    if (!taskId) return;
    void drafts.load(taskId);
    const flush = () => void drafts.flush(taskId);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [taskId]);
}

/** A task's unsent reply, restored when the task is reopened. */
export function useReplyDraft(taskId: string) {
  const getDraft = () => drafts.get(taskId);
  const draft = useSyncExternalStore(drafts.subscribe, getDraft, getDraft);
  useSavedDraft(taskId);

  return {
    draft,
    update: (edit: (current: ReplyDraft) => Partial<ReplyDraft>) => drafts.update(taskId, edit),
  };
}

/** The comments in a task's unsent reply, or null while the task can't take a reply. */
export function useReplyComments(
  taskId: string | undefined,
  status: TaskStatus | undefined,
): ReplyComment[] | null {
  const getComments = () => (taskId ? drafts.get(taskId).comments : null);
  const comments = useSyncExternalStore(drafts.subscribe, getComments, getComments);
  useSavedDraft(taskId);

  // A stopped task returns to Draft but still takes replies, unlike one that never started.
  const [startedDraft, setStartedDraft] = useState<string | null>(null);
  useEffect(() => {
    if (!taskId || status !== "draft") return;
    let current = true;
    void api.call("runs.list", { taskId }).then(
      ({ runs }) => {
        if (current && runs.some((run) => run.timing.startedAt !== null)) setStartedDraft(taskId);
      },
      () => {}, // Comments stay unavailable; the diff itself still works.
    );
    return () => {
      current = false;
    };
  }, [taskId, status]);
  if (!status || (status === "draft" && startedDraft !== taskId)) return null;
  return comments;
}

export const editReplyComments = (taskId: string, request: CommentsRequest) =>
  drafts.editComments(taskId, request);
