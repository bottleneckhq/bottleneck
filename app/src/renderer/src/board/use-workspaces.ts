import type { TaskChanges, WorkspaceState } from "#api";
import type { Task } from "#schema";
import { GENERAL_PROJECT_ID } from "#schema";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api } from "../api";
import { readWorktreeConfig, taskWorktreeKey, worktreeConfigKey } from "../../../shared/worktrees";
import { isMerging, workspaceLabel } from "./workspace-display";

export interface CardWorkspace {
  label: string | null;
  /** Null hides the branch icon. */
  merged: boolean | null;
  /** Finishing the task merges saved changes first. */
  unmerged?: boolean;
  /** A merge is running, so the task can't be finished yet. */
  merging?: boolean;
}

interface Cached {
  updatedAt: number;
  checkedAt: number;
  state: WorkspaceState | null;
}

const maxConcurrentReads = 6;
const labelledStatuses: ReadonlySet<Task["status"]> = new Set([
  "queued",
  "pending_approval",
  "done",
]);

/**
 * Card labels and optional merge indicators share the same bounded workspace reads.
 */
export function useWorkspaceCards(tasks: readonly Task[], showMergeStatus: boolean) {
  const [cache, setCache] = useState<ReadonlyMap<string, Cached>>(() => new Map());
  const [merging, setMerging] = useState<ReadonlySet<string>>(() => new Set());
  const mergeOutcomes = useRef(new Map<string, (state: WorkspaceState) => void>());
  const inFlight = useRef(new Set<string>());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // `tasks` is a new array after every board poll, which paces these reads.
  useEffect(() => {
    const now = Date.now();
    const due = tasks.filter((task) => {
      const followingMerge = mergeOutcomes.current.has(task.id);
      const watched =
        followingMerge || (merging.has(task.id) && task.status === "pending_approval");
      const showIndicator = showMergeStatus && task.projectId !== GENERAL_PROJECT_ID;
      if (!followingMerge && !labelledStatuses.has(task.status) && !showIndicator) return false;
      if (inFlight.current.has(task.id)) return false;
      const cached = cache.get(task.id);
      if (!cached || cached.updatedAt !== task.updatedAt) return true;
      const live =
        task.status === "queued" ||
        (watched && cached.state?.phase !== "merged") ||
        (showIndicator && cached.state?.phase === "preparing") ||
        isMerging(cached.state);
      // Draft worktree preferences can change without updating the task itself.
      const canChange =
        cached.state === null ||
        cached.state.phase === "ready" ||
        (showIndicator && task.status === "draft");
      return (
        (live && now - cached.checkedAt >= 900) || (canChange && now - cached.checkedAt >= 5_000)
      );
    });
    for (const task of due.slice(0, maxConcurrentReads - inFlight.current.size)) {
      inFlight.current.add(task.id);
      const previous = cache.get(task.id);
      const accept = (state: WorkspaceState | null) => {
        inFlight.current.delete(task.id);
        if (!mounted.current) return;
        setCache((current) =>
          current.get(task.id) !== previous
            ? current
            : new Map(current).set(task.id, {
                updatedAt: task.updatedAt,
                checkedAt: Date.now(),
                state,
              }),
        );
      };
      void api.call("tasks.workspace", { id: task.id }).then(accept, () => accept(null));
    }
  }, [cache, merging, showMergeStatus, tasks]);

  useEffect(() => {
    for (const [id, settled] of mergeOutcomes.current) {
      const task = tasks.find((item) => item.id === id);
      if (!task) {
        mergeOutcomes.current.delete(id);
        continue;
      }
      const cached = cache.get(id);
      if (!cached?.state || cached.updatedAt !== task.updatedAt || isMerging(cached.state))
        continue;
      mergeOutcomes.current.delete(id);
      settled(cached.state);
    }
  }, [cache, tasks]);

  const cardWorkspaces = useMemo(() => {
    const cards = new Map<string, CardWorkspace>();
    for (const task of tasks) {
      const cached = cache.get(task.id);
      if (!cached?.state || cached.updatedAt !== task.updatedAt) continue;
      const label =
        labelledStatuses.has(task.status) || merging.has(task.id)
          ? workspaceLabel(task, cached.state)
          : null;
      const merged =
        showMergeStatus && cached.state.worktree ? cached.state.phase === "merged" : null;
      if (label || merged !== null) {
        const { unmerged } = cached.state;
        cards.set(task.id, { label, merged, unmerged, merging: isMerging(cached.state) });
      }
    }
    return cards;
  }, [cache, merging, showMergeStatus, tasks]);
  /** Follows a merge started from anywhere in the shell, so its card shows progress. */
  const watch = useCallback(
    (
      id: string,
      state: WorkspaceState,
      updatedAt: number,
      settled?: (state: WorkspaceState) => void,
    ) => {
      if (settled) mergeOutcomes.current.set(id, settled);
      setMerging((current) => new Set(current).add(id));
      setCache((current) => new Map(current).set(id, { updatedAt, checkedAt: Date.now(), state }));
    },
    [],
  );
  return { cardWorkspaces, watch };
}

/** One open task's worktree, read every second. */
export function useTaskWorkspace(id: string, active = true) {
  const [state, setState] = useState<WorkspaceState | null>(null);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++revision.current;
    try {
      const next = await api.call("tasks.workspace", { id });
      if (version === revision.current) setState(next);
    } catch {
      /* The board reports connection problems; keep showing the last known state. */
    }
  }, [id]);
  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1_000);
    return () => {
      window.clearInterval(timer);
      revision.current++;
    };
  }, [active, refresh]);
  /** Shows a newer state from another call; a read already in progress is now out of date. */
  const accept = useCallback((next: WorkspaceState) => {
    revision.current++;
    setState(next);
  }, []);
  return { state: state?.taskId === id ? state : null, setState: accept };
}

/**
 * One open task's branch and pending lines. Each read runs Git, so the next one waits for it.
 * A new `version` reads again at once.
 */
export function useTaskChanges(id: string, version: string, active = true) {
  const [changes, setChanges] = useState<TaskChanges | null>(null);
  const revision = useRef(0);
  useEffect(() => {
    if (!active) return;
    let current = true;
    let timer: number | undefined;
    async function read() {
      const started = revision.current;
      try {
        const next = await api.call("tasks.changes", { id });
        if (current && started === revision.current) setChanges(next);
      } catch {
        /* Git can fail while a merge moves files; keep showing the last known counts. */
      }
      if (current) timer = window.setTimeout(() => void read(), 3_000);
    }
    void read();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [id, version, active]);
  /** Shows a newer result from another call; a read already in progress is now out of date. */
  const accept = useCallback((next: TaskChanges) => {
    revision.current++;
    setChanges(next);
  }, []);
  return { changes: changes?.taskId === id ? changes : null, setChanges: accept };
}

export interface WorktreeDefault {
  /** The project's tasks use worktrees unless one turns it off. */
  enabled: boolean;
  /** The folder is in Git, so a task can turn worktrees on. */
  git: boolean;
  /** Where the project's folder is on this device. */
  path: string;
}

/** A project's worktree default and whether its folder is in Git; null for General or while loading. */
export function useWorktreeDefault(projectId: string): WorktreeDefault | null {
  const [found, setFound] = useState<({ projectId: string } & WorktreeDefault) | null>(null);
  useEffect(() => {
    if (!projectId || projectId === GENERAL_PROJECT_ID) return;
    let current = true;
    void Promise.all([
      window.bottleneck.projectPaths(projectId),
      api.call("settings.get", { scope: "project", projectId, key: worktreeConfigKey }),
    ]).then(
      ([paths, { setting }]) => {
        if (current)
          setFound(
            paths
              ? {
                  projectId,
                  enabled: readWorktreeConfig(setting?.value).enabled,
                  git: paths.git,
                  path: paths.repoPath,
                }
              : null,
          );
      },
      () => current && setFound(null),
    );
    return () => {
      current = false;
    };
  }, [projectId]);
  return found?.projectId === projectId
    ? { enabled: found.enabled, git: found.git, path: found.path }
    : null;
}

/** How the project names epic branches; empty while loading or when it has no pattern. */
export function useEpicBranchPattern(projectId: string): string {
  const [found, setFound] = useState({ projectId: "", pattern: "" });
  useEffect(() => {
    let current = true;
    void api.call("settings.get", { scope: "project", projectId, key: worktreeConfigKey }).then(
      ({ setting }) => {
        if (current)
          setFound({ projectId, pattern: readWorktreeConfig(setting?.value).epicBranchPattern });
      },
      // The name can still be typed.
      () => {},
    );
    return () => {
      current = false;
    };
  }, [projectId]);
  return found.projectId === projectId ? found.pattern : "";
}

/** The branch checked out in a project's folder; null outside Git, detached, or unreadable. */
export function useProjectBranch(projectId: string): string | null {
  const [found, setFound] = useState<{ projectId: string; branch: string | null } | null>(null);
  useEffect(() => {
    if (!projectId || projectId === GENERAL_PROJECT_ID) return;
    let current = true;
    void api.call("projects.diffOptions", { id: projectId }).then(
      ({ branch }) => current && setFound({ projectId, branch }),
      () => current && setFound({ projectId, branch: null }),
    );
    return () => {
      current = false;
    };
  }, [projectId]);
  return found?.projectId === projectId ? found.branch : null;
}

export async function saveTaskWorktree(projectId: string, taskId: string, worktree: boolean) {
  await api.call("settings.update", {
    scope: "project",
    projectId,
    key: taskWorktreeKey(taskId),
    value: worktree,
  });
}
