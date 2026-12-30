import type { MergeAgent, MergeAnswer, MergeRequest, ResolveTurn } from "../shared/ipc.js";
import type { MergeApproval } from "./execution/workspaces.js";

const nameOrNull = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && value !== "");

function resolveFrom(value: unknown): ResolveTurn | null {
  if (typeof value !== "object" || value === null) return null;
  const { newSession, model, effort } = value as Record<string, unknown>;
  return typeof newSession === "boolean" && nameOrNull(model) && nameOrNull(effort)
    ? { newSession, model, effort }
    : null;
}

function answerFrom(value: unknown): MergeAnswer | null {
  if (typeof value !== "object" || value === null) return null;
  const { message, edits, resolve } = value as Record<string, unknown>;
  if (typeof message !== "string") return null;
  const turn = resolveFrom(resolve);
  return {
    message,
    ...((edits === "combine" || edits === "agent") && { edits }),
    ...(turn && { resolve: turn }),
  };
}

/**
 * Asks Bottleneck's own window to approve a merge. Mods can request a merge, but only the
 * window's trusted page can answer, so a mod can't approve its own request.
 */
export function createMergeConfirmation() {
  let nextId = 1;
  let pending: { id: number; resolve: (answer: MergeAnswer | null) => void } | null = null;
  function settle(answer: MergeAnswer | null) {
    const current = pending;
    pending = null;
    current?.resolve(answer);
  }
  return {
    /** Resolves with the approval, or null when the user cancels. */
    ask(
      {
        title,
        target,
        projectPath,
        checkCommand,
        message,
        conflicts,
        directories,
        agent,
      }: MergeApproval & {
        agent?: MergeAgent | null;
      },
      send: (request: MergeRequest) => void,
    ): Promise<MergeAnswer | null> {
      settle(null);
      return new Promise((resolve) => {
        const id = nextId++;
        pending = { id, resolve };
        send({
          id,
          title,
          target,
          projectPath,
          checkCommand,
          message,
          conflicts,
          directories,
          agent: agent ?? null,
        });
      });
    },
    /** Takes the window's untrusted input; an answer to an earlier request is ignored. */
    answer(id: unknown, answer: unknown) {
      if (pending && pending.id === id) settle(answerFrom(answer));
    },
    /** The page that showed the question is gone. */
    cancel: () => settle(null),
  };
}
export type MergeConfirmation = ReturnType<typeof createMergeConfirmation>;
