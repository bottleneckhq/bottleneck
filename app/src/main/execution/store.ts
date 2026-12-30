import {
  uuidv7,
  type Event,
  type AgentProvider,
  type Run,
  type Task,
  type TaskNeedsInputReason,
} from "#schema";

import type { TurnOutcome } from "../../shared/board-layout.js";
import {
  permissionModeKey,
  executionKey,
  executionLimitsKey,
  readAccess,
  readExecutionLimits,
} from "../../shared/execution.js";
import { isClaudeAlias } from "../../shared/claude-models.js";
import { switchTargets } from "../../shared/agent-switch.js";
import { openCodeMode } from "../../shared/permission-modes.js";
import {
  findReferences,
  formatEpicReference,
  formatTaskReference,
} from "../../shared/task-references.js";
import type {
  CacheObservation,
  SessionEvent,
  SessionRequest,
  SessionResult,
} from "../agents/types.js";
import {
  agentName,
  agentNames,
  changedSinceStart,
  pendingSwitch,
  summaryFailedKind,
  summaryKind,
  switchMessage,
} from "./agent-switch.js";
import { forkMessage, forkNote, forkSource } from "./fork.js";
import { summaryPrompt } from "./handoff.js";
import { saveCache } from "./resume-cache.js";
import { transaction, type Database } from "../db/connection.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createRunsRepository } from "../repositories/runs.js";
import { createTasksRepository } from "../repositories/tasks.js";
import { botInstructions } from "../bot.js";
import type { AttachmentsService } from "../services/attachments.js";
import { isExternal, repliesAfterTerminal } from "../services/external-runs.js";
import { readWorktreeConfig, worktreeConfigKey } from "../../shared/worktrees.js";
import type { SettingsService } from "../services/settings.js";
import type { TasksService } from "../services/tasks.js";
import {
  commitInstruction,
  nextCommitInstruction,
  folderCopiesInstruction,
  splitCommitMessage,
  type FolderCopy,
} from "./commit-message.js";
import { pendingFork, pendingReplies, taskTurn, taskTurnState } from "./task-turn.js";

/** These resume a session only in the folder it started in. */
const folderBoundProviders: AgentProvider[] = ["grok", "opencode"];

function reason(message: string): TaskNeedsInputReason {
  if (/unauthorized|authentication|log in|login|sign in|401|not logged/i.test(message))
    return "auth";
  if (/permission denied|needs permission|approval|sandbox.*denied/i.test(message))
    return "permission";
  return "question";
}

/** What the desktop tells the user when an agent turn leaves a task waiting on them. */
export interface TaskNotice {
  kind: "completed" | "needs_input";
  taskTitle: string;
  projectName: string | null;
  reason: TaskNeedsInputReason | null;
}

/** `model` when Bottleneck saw the exact version; otherwise the session whose transcript has it. */
interface UnrecordedClaudeModel {
  task: Task;
  run: Run;
  model: string | null;
  sessionId: string | null;
}

export function createExecutionStore(
  db: Database,
  deviceId: string,
  tasks: TasksService,
  settings: SettingsService,
  now = Date.now,
  attachments?: AttachmentsService,
  /** Where conversations run, with access to General's folder. Without it they run in General's. */
  botFolder: string | null = null,
  /**
   * Called when an agent finishes its work, with the task before and after. Returns whether the
   * card's new column put the agent back to work.
   */
  onFinished?: (before: Task, after: Task) => boolean,
) {
  const runs = createRunsRepository(db);
  const events = createEventsRepository(db);
  const taskRecords = createTasksRepository(db);
  const projects = createProjectsRepository(db);
  function log(entity: string, id: string, timestamp: number) {
    db.prepare("INSERT INTO change_log (entity, entity_id, changed_at) VALUES (?, ?, ?)").run(
      entity,
      id,
      timestamp,
    );
  }
  function saveRun(run: Run) {
    const saved = runs.save(run);
    log("run", saved.id, saved.updatedAt);
    return saved;
  }
  function activity(
    taskId: string,
    runId: string | null,
    kind: string,
    message: string,
    data: Event["data"] = {},
  ) {
    const timestamp = now();
    const event = events.insert({
      id: uuidv7(),
      taskId,
      runId,
      kind,
      message,
      data,
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
      deviceId,
    });
    log("event", event.id, timestamp);
  }
  function notice(
    task: Task,
    kind: TaskNotice["kind"],
    needsInputReason: TaskNeedsInputReason | null,
  ): TaskNotice {
    const project = projects.get(task.projectId);
    return {
      kind,
      taskTitle: task.title,
      projectName: project && project.deletedAt === null ? project.name : null,
      reason: needsInputReason,
    };
  }
  /** Runs asked to name their changes. A run never outlives this process, so neither does this. */
  const askedForCommit = new Set<string>();
  const processKey = (runId: string) => `execution.process.${runId}`;
  const hasRememberedProcess = (runId: string) =>
    db.prepare("SELECT 1 FROM meta WHERE key = ?").get(processKey(runId)) !== undefined;
  function rememberedProcessIsAlive(runId: string): boolean {
    const value = db.prepare("SELECT value FROM meta WHERE key = ?").get(processKey(runId))?.[
      "value"
    ];
    const pid = Number(value);
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
  }
  const identity = (scope: "app" | "project", projectId: string | null, key: string) => ({
    scope,
    projectId,
    key,
  });
  const lastRun = (taskId: string) =>
    runs
      .list({ taskId })
      .filter((run) => run.timing.startedAt !== null)
      .at(-1);
  /** Resumes a run's session as it was, to do something between turns that can't change files. */
  function idleRequest(task: Task, run: Run, folder: string | null | undefined): SessionRequest {
    const local = db
      .prepare("SELECT * FROM project_device_local WHERE project_id = ? AND device_id = ?")
      .get(task.projectId, deviceId);
    const project = projects.get(task.projectId);
    if (!local || !project || project.deletedAt !== null)
      throw new Error("This project has no repository folder on this device.");
    const executable = db
      .prepare(
        "SELECT executable_path FROM cli_executable_device_local WHERE device_id = ? AND provider = ?",
      )
      .get(deviceId, run.provider)?.["executable_path"];
    return {
      cwd: folder ?? ((task.conversation && botFolder) || String(local["repo_path"])),
      extraDirectories: [],
      ...(task.conversation
        ? { instructions: botInstructions(botFolder), providerMemory: false }
        : {}),
      ...(typeof executable === "string" ? { executable } : {}),
      model: run.model === "cli-default" ? null : run.model,
      effort: run.effort.level,
      sandbox: "read-only",
      prompt: "",
      ...(run.sessionId ? { resumeSessionId: run.sessionId } : {}),
    };
  }
  return {
    runs,
    tasks: taskRecords,
    /** The task's latest turn that started, whether or not it has finished. */
    lastRun,
    /** Starts a side question's session. `extra` replaces the project's extra directories. */
    sideRequest(
      task: Task,
      run: Run,
      folder?: string | null,
      extra?: readonly string[],
    ): SessionRequest {
      const request = idleRequest(task, run, folder);
      const local = db
        .prepare(
          "SELECT repo_path, extra_directory_paths FROM project_device_local WHERE project_id = ? AND device_id = ?",
        )
        .get(task.projectId, deviceId)!;
      return {
        ...request,
        extraDirectories: [
          // Bot runs in its own folder but works with General's.
          ...(task.conversation && botFolder ? [String(local["repo_path"])] : []),
          ...(extra ?? (JSON.parse(String(local["extra_directory_paths"])) as string[])),
        ],
        aside: true,
      };
    },
    /** Runs using one of the app's slots. */
    active: () => runs.list({ activeOnly: true }).filter((run) => !isExternal(run)),
    /** Sends replies that waited for a terminal's turn to end. */
    queueWaitingReplies() {
      for (const id of repliesAfterTerminal(db)) tasks.update({ id, status: "queued" });
    },
    rememberProcess(runId: string, pid: number) {
      db.prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(processKey(runId), String(pid));
    },
    /** The project whose limit a task's run counts toward. The agent conversation has none. */
    slotProject(taskId: string): string | null {
      const projectId = db
        .prepare(
          "SELECT project_id FROM tasks WHERE id = ? AND json_type(extra, '$.conversation') IS NULL",
        )
        .get(taskId)?.["project_id"];
      return typeof projectId === "string" ? projectId : null;
    },
    limits: () =>
      readExecutionLimits(settings.get(identity("app", null, executionLimitsKey))?.value),
    compactionRequest(taskId: string, folder?: string | null) {
      const task = tasks.get(taskId);
      if (
        task.deletedAt !== null ||
        task.status === "queued" ||
        task.status === "working" ||
        runs.list({ taskId, activeOnly: true }).length > 0
      )
        throw new Error("Wait until the task is idle to compact its context.");
      // The session is the last turn's, even if another agent or effort was picked since.
      const provider = lastRun(taskId)?.provider;
      if (provider !== "claude" && provider !== "codex")
        throw new Error("Context compaction is available for Claude and Codex sessions.");
      const { previous: run, sessionId } = taskTurnState(db, task.id, deviceId, provider);
      if (!run || !sessionId) throw new Error("This task has no resumable session on this device.");
      return { run, provider, request: { ...idleRequest(task, run, folder), compact: true } };
    },
    /** The change of model or agent the task's next turn makes, if any. */
    pendingSwitch: (task: Task) => pendingSwitch(db, tasks.get(task.id), deviceId),
    /** The session a forked task's next turn should copy, if any. */
    pendingFork: (task: Task) => pendingFork(db, tasks.get(task.id), deviceId),
    /** Asks a switched task's last agent for a note, on its own model so its cache still works. */
    summaryRequest(task: Task, run: Run, folder?: string | null): SessionRequest {
      const request = idleRequest(task, run, folder);
      transaction(db, () => {
        activity(
          task.id,
          null,
          "agent.handoff_started",
          `${agentName(run.provider)} is summarizing the task for the next session`,
        );
      });
      return { ...request, prompt: summaryPrompt, noTools: true };
    },
    /** Reading the session for a summary also keeps its prompt cache warm. */
    recordSummaryCache(run: Run, cache: CacheObservation | null) {
      transaction(db, () => {
        if (taskRecords.get(run.taskId)) saveCache(db, run, cache, now());
      });
    },
    recordSummary(run: Run, summary: string) {
      transaction(db, () => {
        activity(run.taskId, null, summaryKind, summary, { provider: run.provider });
      });
    },
    recordSummaryFailure(run: Run, problem: string) {
      transaction(db, () => {
        activity(
          run.taskId,
          null,
          summaryFailedKind,
          `${agentName(run.provider)} could not write a summary, so recent messages were used instead. ${problem}`,
        );
      });
    },
    recordCompaction(run: Run, context: SessionEvent["context"]) {
      transaction(db, () => {
        if (!taskRecords.get(run.taskId)) return;
        saveCache(db, run, null, now());
        if (context !== undefined)
          activity(run.taskId, run.id, "run.usage", "Codex context updated", { context });
        activity(run.taskId, run.id, "agent.context_compacted", "Context compacted");
      });
    },
    /**
     * `folder` is the task's own worktree; without one the agent uses the project folder.
     * `extra` replaces the project's extra directories when some have worktrees too. `files` are
     * what the task has changed, for an agent that takes it over. `forkAt` is where to cut the copy of
     * the session in `pendingFork`.
     */
    start(
      task: Task,
      folder?: string | null,
      extra?: { directories: string[]; copies: FolderCopy[] } | null,
      files: readonly string[] = [],
      forkAt: string | null = null,
    ): { run: Run; request: SessionRequest } {
      return transaction(db, () => {
        const current = tasks.get(task.id);
        if (
          current.status !== "queued" ||
          runs.list({ taskId: task.id, activeOnly: true }).length > 0
        )
          throw new Error("Task is no longer available to run");
        const project = projects.get(current.projectId);
        if (!project || project.deletedAt !== null) throw new Error("Project no longer exists");
        const local = db
          .prepare("SELECT * FROM project_device_local WHERE project_id = ? AND device_id = ?")
          .get(project.id, deviceId);
        if (!local) throw new Error("This project has no repository folder on this device");
        // Queue entry captures defaults; later settings changes cannot alter a turn.
        const provider = current.provider ?? lastRun(current.id)?.provider;
        const providerName = provider ? agentNames[provider] : undefined;
        if (!provider || !providerName) throw new Error("Select a supported agent for this task.");
        if (provider === "opencode") {
          const saved = settings.get(
            identity("project", project.id, permissionModeKey(task.id)),
          )?.value;
          if (
            !saved ||
            typeof saved !== "object" ||
            Array.isArray(saved) ||
            saved["provider"] !== provider ||
            saved["mode"] !== openCodeMode
          )
            throw new Error(
              "OpenCode needs permission to run without a sandbox. Choose its permission mode on this task.",
            );
        }
        const model = current.model;
        const effort = current.effortLevel;
        const accessIdentity = identity("project", project.id, executionKey(task.id));
        const access = settings.get(accessIdentity);
        const sandbox = readAccess(access?.value ?? null);
        if (!access) settings.update({ ...accessIdentity, value: { sandbox } });
        const timestamp = now();
        const turn = taskTurn(db, current, deviceId, provider, files, forkAt);
        const copies = "forkAt" in turn;
        const inherited =
          "inheritedImageIds" in turn
            ? (attachments?.available(turn.inheritedImageIds) ?? [])
            : null;
        const source = copies || inherited ? forkSource(db, current) : null;
        // OpenCode and Antigravity shouldn't be sent replayed history.
        if (inherited && !switchTargets.includes(provider))
          throw new Error(
            `${providerName} can't continue a forked conversation. Choose Claude, Codex, or Grok.`,
          );
        const attachmentIds = [...(inherited ?? []), ...turn.attachmentIds];
        if (attachmentIds.length > 0 && !attachments)
          throw new Error("Image attachments are not available.");
        // A conversation from before the bot had its own folder may have to stay in General's.
        const bot =
          current.conversation &&
          (!turn.resumeSessionId || turn.inBotFolder || !folderBoundProviders.includes(provider))
            ? botFolder
            : null;
        const images = attachments?.images(attachmentIds) ?? [];
        const run = saveRun({
          id: uuidv7(),
          taskId: current.id,
          provider,
          model: model ?? "cli-default",
          effort: { level: effort, maxTurns: null, maxCostUsd: null, maxTokens: null },
          // A copy gets its own ID once it starts. Until then a retry must not continue the original.
          sessionId: copies ? null : (turn.resumeSessionId ?? null),
          costUsd: null,
          tokens: null,
          timing: { startedAt: timestamp, finishedAt: null },
          status: "running",
          exitReason: null,
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null,
          deviceId,
        });
        tasks.update({ id: current.id, status: "working" });
        activity(current.id, run.id, "run.started", `Starting ${providerName}`, {
          continuation: turn.continuation,
          prompt: turn.prompt,
          ...(turn.fresh ? { fresh: true } : {}),
          ...(bot ? { botFolder: true } : {}),
          ...(images.length > 0 ? { attachmentIds } : {}),
        });
        if (source) activity(current.id, run.id, "agent.forked", forkMessage(source, copies));
        const change = "change" in turn ? turn.change : undefined;
        if (change)
          activity(current.id, run.id, "agent.switched", switchMessage(change), {
            from: { provider: change.from.provider, model: change.from.model },
            to: { provider, model },
            context: change.context,
          });
        // A slash command would read appended instructions as arguments.
        const isCommand = turn.prompt.trimStart().startsWith("/");
        const asksForCommit = Boolean(folder) && !isCommand;
        if (asksForCommit) askedForCommit.add(run.id);
        const prompt = [turn.prompt];
        const referenced = isCommand
          ? new Set()
          : new Set(findReferences(turn.prompt).map(({ kind }) => kind));
        const cwd = bot ?? folder ?? String(local["repo_path"]);
        if (copies && source && !isCommand)
          prompt.push(forkNote(db, current.id, cwd, source.conversation));
        if (referenced.has("task"))
          prompt.push(
            `A \`${formatTaskReference("<uuid>")}\` token refers to a Bottleneck task. To read it when needed, pass the reference to \`bottleneck tasks\`. Preserve that format when citing the task so it opens in Bottleneck.`,
          );
        if (referenced.has("epic"))
          prompt.push(
            `A \`${formatEpicReference("<uuid>")}\` token refers to a Bottleneck epic, a collection of tasks with a shared goal. To read its notes and tasks when needed, pass the reference to \`bottleneck epics\`. Preserve that format when citing the epic so it opens in Bottleneck.`,
          );
        if (asksForCommit) {
          if (extra?.copies.length) prompt.push(folderCopiesInstruction(extra.copies));
          const config = readWorktreeConfig(
            settings.get(identity("project", project.id, worktreeConfigKey))?.value,
          );
          // The CLI records its merges with the same event.
          const merged = db
            .prepare(
              "SELECT 1 FROM events WHERE task_id = ? AND kind = 'workspace.merged' AND deleted_at IS NULL LIMIT 1",
            )
            .get(current.id);
          prompt.push(
            (merged ? nextCommitInstruction : commitInstruction) +
              (config.conventionalCommits
                ? " Use a Conventional Commits subject with the appropriate type, for example feat: add search."
                : " Use a plain imperative subject without a Conventional Commits prefix."),
          );
        }
        const executable = db
          .prepare(
            "SELECT executable_path FROM cli_executable_device_local WHERE device_id = ? AND provider = ?",
          )
          .get(deviceId, provider)?.["executable_path"];
        const projectFolder = String(local["repo_path"]);
        const extraDirectories =
          extra?.directories ?? (JSON.parse(String(local["extra_directory_paths"])) as string[]);
        return {
          run,
          request: {
            cwd,
            extraDirectories: bot ? [projectFolder, ...extraDirectories] : extraDirectories,
            ...(current.conversation
              ? { instructions: botInstructions(bot), providerMemory: false }
              : {}),
            ...(typeof executable === "string" ? { executable } : {}),
            model,
            effort,
            sandbox,
            prompt: prompt.join("\n\n"),
            images,
            ...(turn.resumeSessionId ? { resumeSessionId: turn.resumeSessionId } : {}),
            ...(copies ? { forkAt: turn.forkAt } : {}),
          },
        };
      });
    },
    event(runId: string, event: SessionEvent) {
      transaction(db, () => {
        const previous = runs.get(runId);
        if (!previous || previous.status === "exited") return;
        if (event.kind === "agent.context_compacted") saveCache(db, previous, null, now());
        if (event.cache !== undefined) {
          saveCache(db, previous, event.cache, now());
          return;
        }
        // A model picked while this turn was stopping is for the next one.
        if (event.model && !changedSinceStart(db, previous.taskId))
          tasks.recordModel(previous.taskId, event.model);
        if (event.sessionId || event.model || event.tokens || event.costUsd !== undefined)
          saveRun({
            ...previous,
            model: event.model ?? previous.model,
            sessionId: event.sessionId ?? previous.sessionId,
            tokens: event.tokens ?? previous.tokens,
            costUsd: event.costUsd ?? previous.costUsd,
            updatedAt: Math.max(now(), previous.updatedAt + 1),
          });
        // Must match how finish() saves the same reply, so activity can hide the repeat.
        const message =
          event.kind === "agent.message" && askedForCommit.has(runId)
            ? splitCommitMessage(event.message).text
            : event.message;
        activity(
          previous.taskId,
          runId,
          event.kind,
          message,
          event.context === undefined ? {} : { context: event.context },
        );
      });
    },
    waiting(runId: string, waiting: boolean) {
      transaction(db, () => {
        const run = runs.get(runId);
        if (!run || run.status === "exited") return;
        const task = taskRecords.get(run.taskId);
        if (
          !task ||
          (task.status !== "working" &&
            !(task.status === "needs_input" && task.needsInputReason === "permission"))
        )
          return;
        saveRun({
          ...run,
          status: waiting ? "needs_input" : "running",
          updatedAt: Math.max(now(), run.updatedAt + 1),
        });
        tasks.update({
          id: task.id,
          status: waiting ? "needs_input" : "working",
          needsInputReason: waiting ? "permission" : null,
        });
        // Another request while one is already waiting.
        if (waiting && task.status === "needs_input") tasks.recordActivity(task.id);
      });
    },
    /**
     * Returns what to tell the user, or null when the task isn't waiting on them. `outcome` is what
     * the turn left, for the board's rules.
     */
    finish(
      runId: string,
      result: SessionResult,
      crashed = false,
      outcome?: TurnOutcome,
    ): TaskNotice | null {
      return transaction(db, () => {
        const previous = runs.get(runId);
        if (!previous || previous.status === "exited") return null;
        const timestamp = Math.max(now(), previous.updatedAt + 1);
        saveRun({
          ...previous,
          status: "exited",
          exitReason: crashed
            ? "crashed"
            : result.cancelled
              ? "cancelled"
              : result.ok
                ? "completed"
                : "error",
          timing: { ...previous.timing, finishedAt: timestamp },
          updatedAt: timestamp,
        });
        const task = taskRecords.get(previous.taskId);
        let notify: TaskNotice | null = null;
        let finished: Task | null = null;
        if (task?.status === "working") {
          const needsInput = reason(result.message);
          const status = result.cancelled
            ? "draft"
            : result.ok
              ? pendingReplies(db, task.id).length > 0
                ? "queued"
                : "pending_approval"
              : "needs_input";
          const updated = tasks.update(
            {
              id: task.id,
              status,
              needsInputReason: result.cancelled || result.ok ? null : needsInput,
            },
            outcome,
          );
          if (!crashed && status === "pending_approval") finished = updated;
          // Crashes found at startup show on the board; they aren't news worth a toast.
          // A conversation has nothing to review; its icon shows the unread reply.
          if (!crashed && status === "pending_approval" && !task.conversation)
            notify = notice(task, "completed", null);
          if (!crashed && status === "needs_input")
            notify = notice(task, "needs_input", needsInput);
        } else {
          // The user already moved the task on, such as by stopping it at a permission request.
          tasks.recordActivity(previous.taskId);
        }
        const { text, commitMessage } = askedForCommit.delete(previous.id)
          ? splitCommitMessage(result.message)
          : { text: result.message, commitMessage: null };
        activity(
          previous.taskId,
          previous.id,
          "run.exited",
          text,
          commitMessage ? { commitMessage } : {},
        );
        db.prepare("DELETE FROM meta WHERE key = ?").run(processKey(runId));
        // After the exit event, so instructions the column sends follow this run's reply.
        if (task && finished && onFinished?.(task, finished)) return null;
        return notify;
      });
    },
    fail(
      task: Task,
      message: string,
      needsInput: TaskNeedsInputReason = reason(message),
    ): TaskNotice | null {
      return transaction(db, () => {
        if (taskRecords.get(task.id)?.status !== "queued") return null;
        tasks.update({ id: task.id, status: "needs_input", needsInputReason: needsInput });
        activity(task.id, null, "run.start_failed", message);
        return notice(task, "needs_input", needsInput);
      });
    },
    /** Claude tasks whose runs saved only an alias, with what is known about the version used. */
    unrecordedClaudeModels(): UnrecordedClaudeModel[] {
      const candidates = taskRecords
        .list({})
        .filter((task) => task.provider === "claude" && isClaudeAlias(task.model));
      if (!candidates.length) return [];
      const started = new Map<string, Run[]>();
      for (const run of runs.list({}))
        if (run.timing.startedAt !== null)
          started.set(run.taskId, [run, ...(started.get(run.taskId) ?? [])]);
      const observed = new Map<string, string>();
      for (const row of db
        .prepare("SELECT run_id, model FROM resume_cache_device_local WHERE model IS NOT NULL")
        .all())
        observed.set(String(row["run_id"]), String(row["model"]));
      const prefix = "Claude session started with ";
      for (const row of db
        .prepare("SELECT run_id, message FROM events WHERE kind = 'run.session' ORDER BY id")
        .all()) {
        const message = String(row["message"]);
        if (message.startsWith(prefix))
          observed.set(String(row["run_id"]), message.slice(prefix.length));
      }
      return candidates.flatMap((task): UnrecordedClaudeModel[] => {
        // Newest first.
        const turns = started.get(task.id) ?? [];
        const run = turns[0];
        // A task that is moving to Claude has its model picked, not recorded from a turn.
        if (run?.provider !== "claude") return [];
        const history = turns.filter((item) => item.provider === "claude");
        // An exact run means the user has since chosen this alias to move to its newest version.
        if (history.some((item) => !isClaudeAlias(item.model))) return [];
        const seen = history.find((item) => observed.has(item.id));
        if (seen) return [{ task, run, model: observed.get(seen.id)!, sessionId: null }];
        const local = history.find((item) => item.sessionId && item.deviceId === deviceId);
        return local ? [{ task, run, model: null, sessionId: local.sessionId }] : [];
      });
    },
    recordClaudeModel(run: Run, model: string) {
      transaction(db, () => {
        const current = runs.get(run.id);
        const task = taskRecords.get(run.taskId);
        if (!current || !task || !isClaudeAlias(current.model) || !isClaudeAlias(task.model))
          return;
        saveRun({ ...current, model, updatedAt: current.updatedAt + 1 });
        tasks.recordModel(run.taskId, model);
      });
    },
    recover() {
      const active = runs
        .list()
        .filter((run) => run.status !== "exited" && run.deviceId === deviceId && !isExternal(run));
      for (const run of active) {
        if (rememberedProcessIsAlive(run.id)) {
          transaction(db, () => {
            saveRun({
              ...run,
              status: "needs_input",
              updatedAt: Math.max(now(), run.updatedAt + 1),
            });
            const task = taskRecords.get(run.taskId);
            if (task?.status === "working")
              tasks.update({ id: task.id, status: "needs_input", needsInputReason: "question" });
            const pid = db
              .prepare("SELECT value FROM meta WHERE key = ?")
              .get(processKey(run.id))?.["value"];
            activity(
              run.taskId,
              run.id,
              "run.interrupted",
              `The previous Codex process (${String(pid)}) may still be running. Stop it before retrying. Bottleneck will keep its execution slot reserved until it exits.`,
            );
          });
          continue;
        }
        this.finish(
          run.id,
          {
            ok: false,
            cancelled: false,
            message:
              "The previous Codex process was interrupted. Check repository changes and queue the task to try again.",
          },
          true,
        );
      }
      for (const task of taskRecords.list({ status: "working" })) {
        if (runs.list({ taskId: task.id }).some((run) => run.status !== "exited")) continue;
        transaction(db, () => {
          tasks.update({ id: task.id, status: "needs_input", needsInputReason: "question" });
          activity(
            task.id,
            null,
            "run.interrupted",
            "There is no active Codex process for this task. Queue it to start a run.",
          );
        });
      }
    },
    reapOrphans(owned: ReadonlySet<string>) {
      for (const run of runs.list({ activeOnly: true })) {
        if (run.deviceId !== deviceId || owned.has(run.id) || rememberedProcessIsAlive(run.id))
          continue;
        // The CLI records an outside agent's process when it can find it.
        if (isExternal(run) && !hasRememberedProcess(run.id)) continue;
        this.finish(
          run.id,
          {
            ok: false,
            cancelled: false,
            message: isExternal(run)
              ? "The agent closed before it finished."
              : "The interrupted Codex process has exited. Check repository changes, then queue a new attempt.",
          },
          true,
        );
      }
    },
  };
}
export type ExecutionStore = ReturnType<typeof createExecutionStore>;
