import type { Run, Task } from "#schema";

import { api } from "../api";

type PreviewSource = {
  taskId: string;
  runId: string | undefined;
  kind: "working" | "needs_input" | "result";
  key: string;
  live: boolean;
};

export function activityPreviewSource(
  task: Task,
  latestRun: Run | undefined,
  completedRun: Run | undefined,
): PreviewSource | null {
  const taskId = task.id;
  if (task.status === "working" && latestRun && latestRun.status !== "exited")
    return {
      taskId,
      runId: latestRun.id,
      kind: "working",
      key: `working:${latestRun.id}`,
      live: true,
    };
  if (task.status === "needs_input")
    return {
      taskId,
      runId: latestRun?.id,
      kind: "needs_input",
      key: `needs_input:${task.updatedAt}:${latestRun?.id ?? ""}:${latestRun?.status ?? ""}`,
      live: task.needsInputReason === "permission" && latestRun?.status === "needs_input",
    };
  if ((task.status === "pending_approval" || task.status === "done") && completedRun)
    return {
      taskId,
      runId: completedRun.id,
      kind: "result",
      key: `result:${completedRun.id}`,
      live: false,
    };
  return null;
}

export interface TaskActivityPreview {
  text: string;
  question?: boolean;
  startFailure?: { id: string; time: number };
}

export interface ActivityExcerpt extends TaskActivityPreview {
  newestEventId?: string | undefined;
}

export async function readActivityPreview(
  source: PreviewSource,
  previous?: ActivityExcerpt,
): Promise<ActivityExcerpt> {
  const { taskId, runId, kind } = source;
  // A paused question stays answerable after its run ends, so check even without a live run.
  if (kind === "needs_input") {
    const { requests } = await api.call("tasks.execution", { id: taskId });
    const request = requests[0];
    if (request)
      return {
        text: previewText(request.questions[0]?.question || request.title),
        question: request.kind === "question",
      };
  }

  const afterId = previous?.newestEventId ?? runId;
  let newestEventId = previous?.newestEventId;
  let beforeId: string | undefined;
  const limit = 50;
  while (true) {
    const { events } = await api.call("events.list", {
      taskId,
      order: "desc",
      limit,
      ...(afterId ? { afterId } : {}),
      ...(beforeId ? { beforeId } : {}),
    });
    newestEventId = beforeId ? newestEventId : (events[0]?.id ?? newestEventId);
    for (const event of events) {
      if (kind === "needs_input" && event.kind === "task.status_changed")
        return { text: "", newestEventId };
      const relevant =
        kind === "needs_input"
          ? event.kind === "run.interrupted" ||
            (event.runId === runId && event.kind === "run.exited")
          : event.runId === runId &&
            (event.kind === "agent.message" || (kind === "result" && event.kind === "run.exited"));
      if (kind === "needs_input" && event.kind === "run.start_failed")
        return {
          text: previewText(event.message ?? ""),
          newestEventId,
          startFailure: { id: event.id, time: event.createdAt },
        };
      if (relevant && event.message?.trim())
        return { text: previewText(event.message), newestEventId };
    }
    beforeId = events.at(-1)?.id;
    if (events.length < limit || !beforeId) return { text: previous?.text ?? "", newestEventId };
  }
}

function previewText(message: string): string {
  const text = message
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gm, "")
    .replace(/\[([^\]\n]+)\]\([^\n)]+\)/g, "$1")
    .replace(/(\*\*|`)([^\n]+?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 300 ? `${text.slice(0, 299).trimEnd()}…` : text;
}
