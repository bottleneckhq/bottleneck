import type { AgentProvider, Task } from "#schema";

import type { TurnOutcome } from "../../shared/board-layout.js";
import type { AgentAdapter, SessionEvent, SessionHandle, SessionResult } from "../agents/types.js";
import type { ExecutionStore, TaskNotice } from "./store.js";
import type { ExecutionPermissions } from "./permissions.js";
import type { Workspaces } from "./workspaces.js";

interface ProcessHandle {
  taskId: string;
  handle: SessionHandle;
  stopping: boolean;
  result?: SessionResult;
  /** Set while the finished turn's changes are being committed to the task's branch. */
  saving?: Promise<void>;
  saved?: boolean;
  /** What a finished turn left, for the board's rules. */
  outcome?: TurnOutcome;
}

/** The database owns running state; this map holds only this process's live handles. */
export function createDispatcher(
  store: ExecutionStore,
  adapters: AgentAdapter | Partial<Record<AgentProvider, AgentAdapter>>,
  report: (error: unknown) => void = console.error,
  notify: (notice: TaskNotice) => void = () => {},
  permissions?: ExecutionPermissions,
  workspaces?: Workspaces,
) {
  const processes = new Map<string, ProcessHandle>();
  /** Queued tasks whose worktrees are being set up. Each holds an execution slot. */
  const preparing = new Map<string, { projectId: string; done: Promise<void> }>();
  const compacting = new Map<string, { projectId: string | null; handle: SessionHandle }>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopping = false;
  let started = false;
  /** A toast that fails to show must not stall scheduling or hide other tasks' results. */
  function announce(notice: TaskNotice | null) {
    if (!notice) return;
    try {
      notify(notice);
    } catch (error) {
      report(error);
    }
  }
  function prepare(task: Task, spaces: Workspaces) {
    const done = spaces
      .prepare(task)
      .catch((error: unknown) => {
        // Moving the task out of Queued, or closing the app, cancels its setup on purpose.
        if (!stopping && store.tasks.get(task.id)?.projectId === task.projectId)
          announce(
            store.fail(
              task,
              error instanceof Error ? error.message : "Could not prepare the worktree",
              "question",
            ),
          );
      })
      .catch(report)
      .then(() => {
        preparing.delete(task.id);
        tick();
      });
    preparing.set(task.id, { projectId: task.projectId, done });
  }
  /** Commits a finished turn before anything else can start in its worktree. */
  function save(process: ProcessHandle, result: SessionResult, spaces: Workspaces) {
    process.saving = spaces
      .saveTurn(process.taskId)
      .then((problem) => {
        if (problem && result.ok) process.result = { ...result, ok: false, message: problem };
      })
      .catch((error: unknown) => {
        report(error);
        if (result.ok)
          process.result = { ...result, ok: false, message: "Could not save the worktree." };
      })
      .then(async () => {
        const done = process.result;
        if (!done?.ok || done.cancelled || store.tasks.get(process.taskId)?.conversation) return;
        process.outcome = await spaces.turnOutcome(process.taskId);
      })
      // Without it, the card follows the column's default.
      .catch(report)
      .then(() => {
        process.saved = true;
        tick();
      });
  }
  function tick() {
    try {
      store.reapOrphans(new Set(processes.keys()));
      if (!stopping) store.queueWaitingReplies();
      for (const [id, { projectId }] of preparing) {
        const task = store.tasks.get(id);
        if (stopping || task?.status !== "queued" || task.projectId !== projectId)
          workspaces?.cancel(id);
      }
      for (const [id, { handle }] of compacting) {
        if (stopping || !store.tasks.get(id)) handle.cancel();
      }
      for (const [id, process] of processes) {
        if (process.result) {
          if (workspaces && !process.saved) {
            if (!process.saving) save(process, process.result, workspaces);
            continue;
          }
          permissions?.end(id);
          announce(store.finish(id, process.result, false, process.outcome));
          processes.delete(id);
          // A task deleted or marked done while its agent ran can be cleaned up now.
          const status = store.tasks.get(process.taskId)?.status;
          if (workspaces && (!status || status === "done")) void workspaces.sweep();
        } else if (
          (stopping ||
            // The user continued this task from a terminal, which ended the run.
            store.runs.get(id)?.status === "exited" ||
            (store.tasks.get(process.taskId)?.status !== "working" &&
              !(
                permissions?.waiting(id) &&
                store.tasks.get(process.taskId)?.status === "needs_input" &&
                store.tasks.get(process.taskId)?.needsInputReason === "permission"
              ))) &&
          !process.stopping
        ) {
          process.stopping = true;
          try {
            permissions?.end(id);
          } finally {
            process.handle.cancel();
          }
        }
      }
      if (stopping) return;
      const limits = store.limits();
      const active = store.active();
      for (const task of store.tasks.list({ status: "queued" })) {
        if (
          limits.global !== null &&
          active.length + preparing.size + compacting.size >= limits.global
        )
          break;
        if (active.some((run) => run.taskId === task.id) || compacting.has(task.id)) continue;
        // Setting up, merging, or saving this task's worktree; it starts when that ends.
        if (workspaces?.busy(task.id)) continue;
        const projectActive =
          active.filter((run) => store.slotProject(run.taskId) === task.projectId).length +
          [...preparing.values(), ...compacting.values()].filter(
            (entry) => entry.projectId === task.projectId,
          ).length;
        if (!task.conversation && projectActive >= limits.perProject) continue;
        try {
          if (workspaces?.needsPreparing(task)) {
            prepare(task, workspaces);
            continue;
          }
          const { run, request } = store.start(
            task,
            workspaces?.folder(task.id),
            workspaces?.extraFolders(task.id),
          );
          active.push(run);
          let handle: SessionHandle;
          try {
            const adapter = "start" in adapters ? adapters : adapters[run.provider];
            if (!adapter) throw new Error(`Execution is not available for ${run.provider}.`);
            handle = adapter.start(permissions?.begin(run, request) ?? request, (event) =>
              store.event(run.id, event),
            );
            permissions?.attach(run.id, handle);
          } catch (error) {
            permissions?.end(run.id);
            announce(
              store.finish(run.id, {
                ok: false,
                cancelled: false,
                message: error instanceof Error ? error.message : "Agent could not start",
              }),
            );
            continue;
          }
          const process: ProcessHandle = { taskId: task.id, handle, stopping: false };
          processes.set(run.id, process);
          if (handle.processId !== undefined) {
            try {
              store.rememberProcess(run.id, handle.processId);
            } catch (error) {
              report(error);
              process.stopping = true;
              handle.cancel();
            }
          }
          void handle.done.then(
            (result) => {
              process.result = result;
              tick();
            },
            (error) => {
              process.result = {
                ok: false,
                cancelled: false,
                message: error instanceof Error ? error.message : "Agent process failed",
              };
              tick();
            },
          );
        } catch (error) {
          announce(
            store.fail(task, error instanceof Error ? error.message : "Agent could not start"),
          );
        }
      }
    } catch (error) {
      report(error);
    }
  }
  return {
    tick,
    async compact(taskId: string) {
      const active = store.active();
      if (
        stopping ||
        compacting.has(taskId) ||
        preparing.has(taskId) ||
        workspaces?.busy(taskId) ||
        active.some((run) => run.taskId === taskId) ||
        permissions?.get(taskId).requests.length
      )
        throw new Error("Wait until the task is idle to compact its context.");
      const { run, request, provider } = store.compactionRequest(
        taskId,
        workspaces?.folder(taskId),
      );
      const projectId = store.slotProject(taskId);
      const limits = store.limits();
      const preparatory = [...preparing.values(), ...compacting.values()];
      if (
        (limits.global !== null && active.length + preparatory.length >= limits.global) ||
        (projectId !== null &&
          active.filter((run) => store.slotProject(run.taskId) === projectId).length +
            preparatory.filter((entry) => entry.projectId === projectId).length >=
            limits.perProject)
      )
        throw new Error(
          "All available agent slots are busy. Try compaction again after a task finishes.",
        );
      const adapter = "start" in adapters ? adapters : adapters[provider];
      if (!adapter) throw new Error("This agent is unavailable.");
      let context: SessionEvent["context"] = provider === "codex" ? null : undefined;
      const handle = adapter.start(request, (event) => {
        if (event.context !== undefined) context = event.context;
      });
      compacting.set(taskId, { projectId, handle });
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        handle.cancel();
      }, 120_000);
      timeout.unref();
      try {
        const result = await handle.done;
        if (!result.ok)
          throw new Error(timedOut ? "Context compaction timed out." : result.message);
        store.recordCompaction(run, context);
      } finally {
        clearTimeout(timeout);
        compacting.delete(taskId);
        tick();
      }
    },
    isIdle: () =>
      !stopping &&
      processes.size === 0 &&
      preparing.size === 0 &&
      compacting.size === 0 &&
      store.active().length === 0 &&
      (workspaces?.isIdle() ?? true),
    start() {
      if (started) return;
      started = true;
      store.recover();
      void workspaces?.recover().catch(report);
      tick();
      timer = setInterval(tick, 250);
      timer.unref();
    },
    async stop() {
      stopping = true;
      clearInterval(timer);
      tick();
      await Promise.all([...processes.values()].map((process) => process.handle.done));
      await Promise.all([...compacting.values()].map(({ handle }) => handle.done));
      tick();
      await Promise.all([...processes.values()].map((process) => process.saving));
      await Promise.all([...preparing.values()].map((entry) => entry.done));
      await workspaces?.stop();
      tick();
      if (processes.size > 0) throw new Error("Could not persist the final agent process state");
    },
  };
}
export type Dispatcher = ReturnType<typeof createDispatcher>;
