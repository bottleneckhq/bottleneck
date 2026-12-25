import type { Operations } from "#api";
import type { Task } from "#schema";
import { useCallback, useEffect, useRef, useState } from "react";
import type { z } from "zod";

import { api } from "../api";
import { errorMessage } from "../board/task-display";

const seenSetting = { scope: "app", projectId: null, key: "ui.agentSeenAt" } as const;

/** Whether the agent stopped with something the user hasn't seen: a reply, question, or failure. */
export function hasUnread(task: Task | null, seenAt: number | null): boolean {
  return (
    task !== null &&
    (task.status === "pending_approval" || task.status === "needs_input") &&
    task.updatedAt > (seenAt ?? 0)
  );
}

/** The conversation with Bottleneck's agent. `open` marks what arrives as seen. */
export function useConversation(open: boolean) {
  const [task, setTask] = useState<Task | null>(null);
  /** Undefined until loaded, so an old reply doesn't flash as unread. */
  const [seenAt, setSeenAt] = useState<number | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  /** Changes with each write, so a read that started earlier can't undo it. */
  const generation = useRef(0);

  useEffect(() => {
    let mounted = true;
    async function refresh() {
      if (writing.current) return;
      const started = generation.current;
      try {
        const current = await api.call("conversations.current", {});
        if (mounted && started === generation.current) setTask(current.task);
      } catch (reason) {
        if (mounted) setError(errorMessage(reason));
      }
    }
    void refresh();
    void api.call("settings.get", seenSetting).then(
      ({ setting }) => {
        if (mounted) setSeenAt(typeof setting?.value === "number" ? setting.value : null);
      },
      () => {}, // Without it nothing shows as unread; the conversation still works.
    );
    const timer = window.setInterval(() => void refresh(), 1_000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, []);

  const unread = seenAt !== undefined && hasUnread(task, seenAt);
  const updatedAt = task?.updatedAt;
  useEffect(() => {
    if (!open || !unread || updatedAt === undefined) return;
    setSeenAt(updatedAt);
    void api.call("settings.update", { ...seenSetting, value: updatedAt }).catch(() => {});
  }, [open, unread, updatedAt]);

  /** Returns whether it was saved; a failure shows in the pane. */
  const write = useCallback(async (work: () => Promise<Task | null>): Promise<boolean> => {
    if (writing.current) return false;
    writing.current = true;
    generation.current++;
    setBusy(true);
    setError(null);
    try {
      setTask(await work());
      return true;
    } catch (reason) {
      setError(errorMessage(reason));
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }, []);

  return {
    task,
    unread: unread && !open,
    busy,
    error,
    send: (input: z.input<Operations["conversations.send"]["input"]>) =>
      write(async () => (await api.call("conversations.send", input)).task),
    update: (input: z.input<Operations["tasks.update"]["input"]>) =>
      write(async () => (await api.call("tasks.update", input)).task),
    compact: (id: string) =>
      write(async () => {
        await window.bottleneck.compactContext(id);
        return (await api.call("conversations.current", {})).task;
      }),
    /** Removes the conversation, stopping its agent. The next message starts a new one. */
    startOver: (id: string) =>
      write(async () => {
        await api.call("tasks.delete", { id });
        return null;
      }),
  };
}
export type Conversation = ReturnType<typeof useConversation>;
