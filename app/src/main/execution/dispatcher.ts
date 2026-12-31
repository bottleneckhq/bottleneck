import type { AgentProvider, Task } from "#schema";

import type { TurnOutcome } from "../../shared/board-layout.js";
import type {
  AgentAdapter,
  SessionEvent,
  SessionHandle,
  SessionRequest,
  SessionResult,
} from "../agents/types.js";
import { findForkPoint } from "../agents/fork-point.js";
import type { AgentSwitch } from "./agent-switch.js";
import type { ExecutionStore } from "./store.js";
import type { ExecutionPermissions } from "./permissions.js";
import { taskChangedPaths } from "./task-diffs.js";
import type { SessionFork } from "./task-turn.js";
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

/** A summary or compaction past this is stuck or not worth the wait. */
const sideTurnLimit = 120_000;

/** The database owns running state; this map holds only this process's live handles. */
export function createDispatcher(
  store: ExecutionStore,
  adapters: AgentAdapter | Partial<Record<AgentProvider, AgentAdapter>>,
  report: (error: unknown) => void = console.error,
  permissions?: ExecutionPermissions,
  workspaces?: Workspaces,
  forkPoint = ({ provider, sessionId, at }: SessionFork) => findForkPoint(provider, sessionId, at),
) {
  const processes = new Map<string, ProcessHandle>();
  /** Queued tasks whose worktrees are being set up. Each holds an execution slot. */
  const preparing = new Map<string, { projectId: string; done: Promise<void> }>();
  const compacting = new Map<string, { projectId: string | null; handle: SessionHandle }>();
  /** Queued tasks collecting what their next agent needs to know. Each holds an execution slot. */
  const handingOff = new Map<
    string,
    {
      projectId: string | null;
      handle: SessionHandle | null;
      cancelled: boolean;
      done: Promise<void>;
    }
  >();
  /**
   * Finished handoffs until their turn starts, with the files the task has changed, and where to
   * cut the session a fork copies.
   */
  const handedOff = new Map<string, { files: string[]; forkAt: string | null }>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopping = false;
  let started = false;
  function prepare(task: Task, spaces: Workspaces) {
    const done = spaces
      .prepare(task)
      .catch((error: unknown) => {
        // Moving the task out of Queued, or closing the app, cancels its setup on purpose.
        if (!stopping && store.tasks.get(task.id)?.projectId === task.projectId)
          store.fail(
            task,
            error instanceof Error ? error.message : "Could not prepare the worktree",
            "question",
          );
      })
      .catch(report)
      .then(() => {
        preparing.delete(task.id);
        tick();
      });
    preparing.set(task.id, { projectId: task.projectId, done });
  }
  const adapterFor = (provider: AgentProvider) =>
    "start" in adapters ? adapters : adapters[provider];
  const isQueued = (taskId: string) => !stopping && store.tasks.get(taskId)?.status === "queued";
  /** The user stopped the task, or the app is closing. Queueing it again starts its handoff over. */
  const isAbandoned = (taskId: string) =>
    !isQueued(taskId) || handingOff.get(taskId)?.cancelled === true;
  /** Runs a turn that isn't the task's own, stopping it when it takes too long. */
  async function sideTurn(
    provider: AgentProvider,
    request: SessionRequest,
    onEvent: (event: SessionEvent) => void,
    onStart: (handle: SessionHandle) => void,
  ): Promise<SessionResult & { timedOut: boolean }> {
    const adapter = adapterFor(provider);
    if (!adapter) throw new Error("This agent is unavailable.");
    const handle = adapter.start(request, onEvent);
    onStart(handle);
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      handle.cancel();
    }, sideTurnLimit);
    timeout.unref();
    try {
      return { ...(await handle.done), timedOut };
    } finally {
      clearTimeout(timeout);
    }
  }
  /** Has the previous agent write a note. Without one, the next agent gets recent messages. */
  async function summarize(task: Task, { from }: AgentSwitch) {
    let problem: string;
    try {
      const { ok, message, timedOut } = await sideTurn(
        from.provider,
        store.summaryRequest(task, from, workspaces?.folder(task.id)),
        ({ cache }) => {
          if (cache !== undefined) store.recordSummaryCache(from, cache);
        },
        (handle) => {
          const entry = handingOff.get(task.id);
          if (entry) entry.handle = handle;
          if (entry?.cancelled) handle.cancel();
        },
      );
      if (isAbandoned(task.id)) return;
      if (ok && message.trim()) {
        store.recordSummary(from, message.trim());
        return;
      }
      problem = timedOut ? "It took too long." : message;
    } catch (error) {
      problem = error instanceof Error ? error.message : "";
    }
    if (!isAbandoned(task.id)) store.recordSummaryFailure(from, problem);
  }
  function handOff(task: Task, change: AgentSwitch | null, fork: SessionFork | null) {
    const entry = {
      projectId: store.slotProject(task.id),
      handle: null as SessionHandle | null,
      cancelled: false,
      done: Promise.resolve(),
    };
    handingOff.set(task.id, entry);
    entry.done = (async () => {
      const forkAt = fork && (await forkPoint(fork));
      if (change?.context === "summary" && !change.summary) await summarize(task, change);
      return {
        files: change && workspaces ? await taskChangedPaths(workspaces, task.id) : [],
        forkAt,
      };
    })()
      // The next agent can ask Git itself, and a fork can start from recent messages.
      .catch((error: unknown) => {
        report(error);
        return { files: [], forkAt: null };
      })
      .then((ready) => {
        if (!isAbandoned(task.id)) handedOff.set(task.id, ready);
        handingOff.delete(task.id);
        tick();
      });
  }
  /** Whether a switched task still has to collect something before its turn can start. */
  function needsHandOff(task: Task): AgentSwitch | null {
    if (handedOff.has(task.id)) return null;
    const change = store.pendingSwitch(task);
    if (!change || change.context === "full") return null;
    return workspaces || (change.context === "summary" && !change.summary) ? change : null;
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
      for (const [id, entry] of handingOff) {
        if (isQueued(id) || entry.cancelled) continue;
        entry.cancelled = true;
        entry.handle?.cancel();
      }
      for (const id of handedOff.keys()) if (!isQueued(id)) handedOff.delete(id);
      for (const [id, process] of processes) {
        if (process.result) {
          if (workspaces && !process.saved) {
            if (!process.saving) save(process, process.result, workspaces);
            continue;
          }
          if (stopping || !permissions?.restarting(id)) permissions?.end(id);
          store.finish(
            id,
            process.result,
            false,
            process.outcome,
            (run, task) =>
              !stopping &&
              (task.status === "working" ||
                (task.status === "needs_input" && task.needsInputReason === "permission")) &&
              (permissions?.continueWithMode(run) ?? false),
          );
          permissions?.end(id);
          processes.delete(id);
          // A task deleted or marked done while its agent ran can be cleaned up now.
          const status = store.tasks.get(process.taskId)?.status;
          // Its workflow can mark a task done by itself, but only one that left nothing to merge.
          if (status === "done" && process.outcome?.unmerged === false)
            workspaces?.discard(process.taskId);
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
          active.length + preparing.size + compacting.size + handingOff.size >= limits.global
        )
          break;
        if (
          active.some((run) => run.taskId === task.id) ||
          compacting.has(task.id) ||
          handingOff.has(task.id)
        )
          continue;
        // Setting up, merging, or saving this task's worktree; it starts when that ends.
        if (workspaces?.busy(task.id)) continue;
        const projectActive =
          active.filter((run) => store.slotProject(run.taskId) === task.projectId).length +
          [...preparing.values(), ...compacting.values(), ...handingOff.values()].filter(
            (entry) => entry.projectId === task.projectId,
          ).length;
        if (!task.conversation && projectActive >= limits.perProject) continue;
        try {
          if (workspaces?.needsPreparing(task)) {
            prepare(task, workspaces);
            continue;
          }
          const change = needsHandOff(task);
          const fork = handedOff.has(task.id) ? null : store.pendingFork(task);
          if (change || fork) {
            handOff(task, change, fork);
            continue;
          }
          const ready = handedOff.get(task.id);
          handedOff.delete(task.id);
          const { run, request } = store.start(
            task,
            workspaces?.folder(task.id),
            workspaces?.extraFolders(task.id),
            ready?.files,
            ready?.forkAt,
          );
          active.push(run);
          let handle: SessionHandle;
          try {
            const adapter = adapterFor(run.provider);
            if (!adapter) throw new Error(`Execution is not available for ${run.provider}.`);
            handle = adapter.start(permissions?.begin(run, request) ?? request, (event) =>
              store.event(run.id, event),
            );
            permissions?.attach(run.id, handle);
          } catch (error) {
            permissions?.end(run.id);
            store.finish(run.id, {
              ok: false,
              cancelled: false,
              message: error instanceof Error ? error.message : "Agent could not start",
            });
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
          store.fail(task, error instanceof Error ? error.message : "Agent could not start");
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
        handingOff.has(taskId) ||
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
      const preparatory = [...preparing.values(), ...compacting.values(), ...handingOff.values()];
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
      let context: SessionEvent["context"] = provider === "codex" ? null : undefined;
      try {
        const { ok, message, timedOut } = await sideTurn(
          provider,
          request,
          (event) => {
            if (event.context !== undefined) context = event.context;
          },
          (handle) => compacting.set(taskId, { projectId, handle }),
        );
        if (!ok) throw new Error(timedOut ? "Context compaction timed out." : message);
        store.recordCompaction(run, context);
      } finally {
        compacting.delete(taskId);
        tick();
      }
    },
    /** Running agents' processes. Each leads its own process group. Bot's aren't a task's. */
    agentProcesses: () =>
      [...processes.values()].flatMap(({ taskId, handle }) =>
        handle.processId === undefined || store.tasks.get(taskId)?.conversation
          ? []
          : [{ pid: handle.processId, taskId }],
      ),
    isIdle: () =>
      !stopping &&
      processes.size === 0 &&
      preparing.size === 0 &&
      compacting.size === 0 &&
      handingOff.size === 0 &&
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
      await Promise.all([...handingOff.values()].map(({ done }) => done));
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
