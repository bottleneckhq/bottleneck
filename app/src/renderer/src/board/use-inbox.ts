import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api } from "../api";
import {
  inboxIdsForTask,
  inboxItemIds,
  inboxItems,
  isInboxItemRead,
  readInboxIds,
  type InboxItem,
} from "./inbox-items";
import { errorMessage } from "./task-display";
import type { BoardState } from "./use-board";

const identity = { scope: "app", projectId: null, key: "ui.inboxRead" } as const;

export function useInbox({ tasks, runs, activityPreviews }: BoardState) {
  const items = useMemo(
    () => inboxItems(tasks, runs, activityPreviews),
    [tasks, runs, activityPreviews],
  );
  const [read, setRead] = useState<Set<string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Promise<Set<string> | null>>(Promise.resolve(null));

  const markRead = useCallback((ids: string[]) => {
    // Use the last successful save, even when several tasks open before a write finishes.
    pending.current = pending.current.then(async (current) => {
      try {
        if (!current) {
          const { setting } = await api.call("settings.get", identity);
          current = readInboxIds(setting?.value);
          setRead(current);
        }
        const saved = current;
        if (ids.some((id) => !saved.has(id))) {
          const next = new Set([...saved, ...ids]);
          await api.call("settings.update", { ...identity, value: [...next] });
          current = next;
          setRead(current);
        }
        setError(null);
      } catch (reason) {
        setError(errorMessage(reason));
      }
      return current;
    });
  }, []);

  useEffect(() => markRead([]), [markRead]);

  const unreadItems = useMemo(
    () => (read ? items.filter((item) => !isInboxItemRead(item, read)) : []),
    [items, read],
  );

  function markTaskRead(taskId: string) {
    const task = tasks.find(({ id }) => id === taskId);
    if (!task) return;
    const ids = inboxIdsForTask(task, items, activityPreviews);
    if (ids.length) markRead(ids);
  }

  return {
    items,
    unreadItems,
    read,
    error,
    markTaskRead,
    markItemsRead: (shown: InboxItem[]) => markRead(shown.flatMap(inboxItemIds)),
  };
}
