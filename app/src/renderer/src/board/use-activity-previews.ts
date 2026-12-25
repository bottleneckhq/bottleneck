import type { Run, Task } from "#schema";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  activityPreviewSource,
  readActivityPreview,
  type ActivityExcerpt,
  type TaskActivityPreview,
} from "./activity-preview";

interface CachedPreview {
  key: string;
  excerpt: ActivityExcerpt | undefined;
  checkedAt: number;
  failed: boolean;
}

const maxConcurrentReads = 6;

/** Cache settled runs and bound concurrent reads while the board loads history. */
export function useActivityPreviews(tasks: readonly Task[], runs: readonly Run[]) {
  const [cache, setCache] = useState<ReadonlyMap<string, CachedPreview>>(() => new Map());
  const inFlight = useRef(new Set<string>());
  const mounted = useRef(false);
  const sources = useMemo(() => {
    const latest = new Map<string, Run>();
    const completed = new Map<string, Run>();
    for (const run of runs) {
      latest.set(run.taskId, run);
      if (run.exitReason === "completed") completed.set(run.taskId, run);
    }
    return tasks.flatMap((task) => {
      const source = activityPreviewSource(task, latest.get(task.id), completed.get(task.id));
      return source ? [source] : [];
    });
  }, [tasks, runs]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const now = Date.now();
    const available = maxConcurrentReads - inFlight.current.size;
    if (available === 0) return;
    const due = sources
      .filter((source) => {
        if (inFlight.current.has(source.taskId)) return false;
        const cached = cache.get(source.taskId);
        if (!cached || cached.key !== source.key) return true;
        if (cached.failed) return now - cached.checkedAt >= 5_000;
        return source.live && now - cached.checkedAt >= 1_000;
      })
      .sort((a, b) => {
        const priority = (kind: typeof a.kind) =>
          kind === "needs_input" ? 0 : kind === "working" ? 1 : 2;
        return priority(a.kind) - priority(b.kind);
      });
    for (const source of due.slice(0, available)) {
      const { taskId, key } = source;
      const cached = cache.get(taskId);
      const previous = cached?.key === key ? cached.excerpt : undefined;
      inFlight.current.add(taskId);
      const accept = (excerpt: ActivityExcerpt | undefined, failed: boolean) => {
        inFlight.current.delete(taskId);
        if (!mounted.current) return;
        setCache((current) =>
          new Map(current).set(taskId, { key, excerpt, checkedAt: Date.now(), failed }),
        );
      };
      void readActivityPreview(source, previous).then(
        (excerpt) => accept(excerpt, false),
        () => accept(previous, true),
      );
    }
  }, [cache, sources]);

  return useMemo(() => {
    const previews = new Map<string, TaskActivityPreview>();
    for (const { taskId, key } of sources) {
      const cached = cache.get(taskId);
      if (cached?.key === key && cached.excerpt) previews.set(taskId, cached.excerpt);
    }
    return previews;
  }, [cache, sources]);
}
