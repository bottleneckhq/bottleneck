import {
  type AgentProvider,
  type Epic,
  type Task,
  type TaskNeedsInputReason,
  type TaskStatus,
  type Run,
} from "#schema";

export const statusLabels: Record<TaskStatus, string> = {
  draft: "Drafts",
  queued: "Queued",
  working: "Working",
  needs_input: "Needs input",
  pending_approval: "Review",
  done: "Done",
};
export const needsInputLabels: Record<TaskNeedsInputReason, string> = {
  question: "Question",
  permission: "Permission",
  auth: "Sign-in needed",
  budget: "Budget reached",
};
export const providerLabels: Record<AgentProvider, string> = {
  codex: "Codex",
  claude: "Claude",
  grok: "Grok",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  custom: "Custom",
};
export const isExternalRun = (run: Run | undefined): boolean => run?.origin === "external";

export function taskAgent(task: Task): string {
  return task.provider === null ? "Default" : providerLabels[task.provider];
}

/** Newest activity first, with a deterministic order for timestamp ties. */
export function compareBoardTasks(
  a: Pick<Task, "id" | "createdAt" | "updatedAt">,
  b: Pick<Task, "id" | "createdAt" | "updatedAt">,
): number {
  return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || b.id.localeCompare(a.id);
}

/** Epic titles by epic id, for labeling the tasks that belong to them. */
export function epicTitlesById(epics: readonly Epic[]): Map<string, string> {
  return new Map(epics.map(({ id, title }) => [id, title]));
}

/** How far along an epic is, given its tasks. */
export function epicProgress(tasks: readonly Task[]): string {
  const done = tasks.filter((task) => task.status === "done").length;
  return `${done} of ${tasks.length} done`;
}

/** Whether a draft's prerequisites are done, given the unfinished ones. */
export function readinessLabel(waitingFor: readonly Task[]): string {
  const [first, ...rest] = waitingFor;
  if (!first) return "Ready";
  return `Waiting for ${first.title}${rest.length > 0 ? ` and ${rest.length} more` : ""}`;
}

/** What to ask before starting tasks whose prerequisites aren't done, or null if all are. */
export function earlyStartWarning(
  starting: readonly Task[],
  waitingFor: ReadonlyMap<string, readonly Task[]>,
): string | null {
  const early = starting.filter(({ id }) => waitingFor.get(id)?.length);
  if (early.length === 0) return null;
  const lines = early.map(
    (task) =>
      `• ${task.title}: waiting for ${waitingFor
        .get(task.id)!
        .map(({ title }) => title)
        .join(", ")}`,
  );
  return `The work these tasks build on isn't done yet, so their agents may not have it:\n\n${lines.join("\n")}`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** An error thrown in the main process, without the channel name Electron puts before it. */
export function remoteErrorMessage(error: unknown): string {
  return errorMessage(error).replace(/^Error invoking remote method '[^']*': (Error: )?/, "");
}

/** Falls back to the prompt for a task's title. */
export function titleFromPrompt(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/)[0]?.trim() ?? "";
  return firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
}

/**
 * An edit needs a title, and can't clear the prompt. Tasks started from the CLI with a short prompt
 * keep it only in the title, so an unchanged empty prompt is fine.
 */
export function canSaveTaskEdits(
  task: Pick<Task, "body">,
  next: Pick<Task, "title" | "body">,
): boolean {
  if (!next.title.trim() && !titleFromPrompt(next.body)) return false;
  return Boolean(next.body.trim()) || next.body === task.body;
}

/** The draft or queued prompt can provide context beyond the card title. */
export function taskPromptPreview({ title, body }: Pick<Task, "title" | "body">): string {
  const prompt = body.trim();
  const [firstLine = "", ...rest] = prompt.split(/\r?\n/);
  const normalizedTitle = title.trim().replace(/\s+/g, " ");
  const matchesTitle = (text: string) => text.trim().replace(/\s+/g, " ") === normalizedTitle;
  const excerpt =
    matchesTitle(firstLine) || matchesTitle(titleFromPrompt(prompt)) ? rest.join("\n") : prompt;
  return matchesTitle(excerpt) ? "" : excerpt.trim().replace(/\s+/g, " ");
}

/** Compact age of a timestamp for task cards, such as "5m ago" or "3d ago". */
export function formatAgo(timestamp: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(new Date(timestamp).getFullYear() === new Date(now).getFullYear()
      ? {}
      : { year: "numeric" }),
  }).format(timestamp);
}
