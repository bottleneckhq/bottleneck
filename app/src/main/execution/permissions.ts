import type { ExecutionQuestion, ExecutionState, QuestionAnswers } from "#api";
import { uuidv7, type Event, type Run } from "#schema";
import { z } from "zod";

import { executionStateSchema } from "../../contract/api/execution.js";
import {
  configuredPermissionMode,
  hiddenModes,
  readVisibility,
  visibilityKey,
} from "../../shared/agent-visibility.js";
import {
  defaultPermissionMode,
  fullAccessMode,
  lastPermissionModesKey,
  modeSandboxed,
  permissionModes,
} from "../../shared/permission-modes.js";
import {
  executionKey,
  pausedQuestionKey,
  permissionModeKey,
  readAccess,
} from "../../shared/execution.js";
import { assignTaskAgent } from "../services/agent-assignment.js";
import { isExternal } from "../services/external-runs.js";
import { createTaskRepliesService } from "../services/task-replies.js";
import type { Database } from "../db/connection.js";
import { transaction } from "../db/connection.js";
import { ApiError } from "../ipc/router.js";
import type { SettingsService } from "../services/settings.js";
import type { TasksService } from "../services/tasks.js";
import type { PermissionDecision, SessionHandle, SessionRequest } from "../agents/types.js";
import type { ExecutionStore } from "./store.js";
import { pausedAnswer } from "./task-turn.js";

const pausedQuestionSchema = z.object({
  request: executionStateSchema.shape.requests.element,
  planModes: z.record(z.string(), z.string()),
});
type PausedQuestion = z.infer<typeof pausedQuestionSchema>;

interface Pending {
  key: string;
  view: ExecutionState["requests"][number];
  planModes: Record<string, string>;
  resolve(decision: PermissionDecision): void;
}
interface Live {
  run: Run;
  mode: string;
  effective: string | null;
  pendingMode: string | null;
  restarting: boolean;
  sandbox: boolean | null;
  modes: ExecutionState["modes"];
  requests: Map<string, Pending>;
  handle?: SessionHandle;
}

/** Only main holds provider callbacks. Public IDs cannot target another process. */
export function createExecutionPermissions(
  db: Database,
  tasks: TasksService,
  settings: SettingsService,
  store: ExecutionStore,
) {
  const live = new Map<string, Live>();
  const observedModes = new Map<ExecutionState["provider"], ExecutionState["modes"]>();
  const identity = (id: string) => ({
    scope: "project" as const,
    projectId: tasks.get(id).projectId,
    key: permissionModeKey(id),
  });
  function selection(id: string, provider: ExecutionState["provider"], startingRunId?: string) {
    const key = identity(id);
    const value = settings.get(key)?.value;
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      value["provider"] === provider &&
      typeof value["mode"] === "string"
    )
      return { mode: value["mode"] };
    if (provider === "opencode") return { mode: null };
    const legacy = settings.get({ ...key, key: executionKey(id) });
    if (legacy && readAccess(legacy.value) === "read-only") return { mode: "plan" };
    const visibility = readVisibility(
      settings.get({ scope: "app", projectId: null, key: visibilityKey })?.value,
    );
    const configured = configuredPermissionMode(visibility, provider);
    // Existing sessions keep their permissions when the app default changes.
    if (
      configured &&
      !store.runs
        .list({ taskId: id })
        .some((run) => run.provider === provider && run.id !== startingRunId)
    )
      return { mode: configured, configured: true };
    return { mode: defaultPermissionMode(provider, hiddenModes(visibility, provider)) };
  }
  /** The question that can outlive this run. Secret answers must never reach the timeline. */
  function pausable(current: Live): Pending | undefined {
    return [...current.requests.values()].find(
      ({ view }) => view.questions.length > 0 && !view.questions.some((item) => item.secret),
    );
  }
  function saveQuestion(id: string, value: PausedQuestion | null) {
    const key = { ...identity(id), key: pausedQuestionKey(id) };
    if (value || settings.get(key)) settings.update({ ...key, value });
  }
  /** Saved while the question is live, so a crash cannot lose it. */
  function syncQuestion(current: Live) {
    const pending = pausable(current);
    saveQuestion(
      current.run.taskId,
      pending ? { request: pending.view, planModes: pending.planModes } : null,
    );
  }
  /** A question whose process has ended; answering it resumes the session in a new run. */
  function pausedQuestion(id: string): PausedQuestion | null {
    if ([...live.values()].some((value) => value.run.taskId === id)) return null;
    const task = tasks.get(id);
    if (task.deletedAt !== null || (task.status !== "needs_input" && task.status !== "draft"))
      return null;
    const saved = settings.get({ ...identity(id), key: pausedQuestionKey(id) });
    const parsed = pausedQuestionSchema.safeParse(saved?.value);
    if (!parsed.success) return null;
    // Continuing the task in a terminal leaves the question behind.
    const latest = store.runs.list({ taskId: id }).at(-1);
    return latest && isExternal(latest) ? null : parsed.data;
  }
  function resume(id: string, paused: PausedQuestion, message: string, mode?: string) {
    const run = store.runs.get(paused.request.runId);
    if (!run) throw new ApiError("invalid_input", "The run that asked this question is missing.");
    transaction(db, () => {
      if (mode) saveMode(run, mode);
      createTaskRepliesService(db, run.deviceId, tasks).submit({ id, message }, pausedAnswer);
      saveQuestion(id, null);
      // The paused process may still be exiting; the dispatcher waits for it before starting.
      tasks.update({ id, status: "queued" });
    });
    return get(id);
  }
  function saveMode(run: Run, mode: string) {
    settings.update({ ...identity(run.taskId), value: { provider: run.provider, mode } });
  }
  function modeUnavailable(current: Live, mode: string): string | null {
    if (!current.effective) return "Wait for the agent to finish starting.";
    if (current.pendingMode) return "Wait for the permission change to finish.";
    if (modeSandboxed(current.effective) !== modeSandboxed(mode)) {
      if (!current.handle || !store.runs.get(current.run.id)?.sessionId)
        return "Wait for the agent to record its session.";
      if ([...current.requests.values()].some(({ view }) => view.kind === "question"))
        return "Answer the pending question before switching modes.";
      return null;
    }
    const { provider } = current.run;
    if (provider === "grok" || provider === "antigravity")
      return `Stop this ${provider === "grok" ? "Grok" : "Antigravity"} turn before changing its mode.`;
    if (provider === "claude" && (current.effective === "plan") !== (mode === "plan"))
      return "Stop this Claude turn before entering or leaving Plan mode.";
    return current.requests.size
      ? "Resolve the pending permission request or stop the task first."
      : null;
  }
  function get(id: string): ExecutionState {
    const task = tasks.get(id);
    const current = [...live.values()].find((value) => value.run.taskId === id);
    const provider = current?.run.provider ?? assignTaskAgent(db, task).provider ?? "codex";
    const modes = current?.modes ?? observedModes.get(provider) ?? permissionModes(provider);
    const paused = current ? null : pausedQuestion(id);
    return {
      taskId: id,
      provider,
      selectedMode: provider === "custom" ? null : (current?.mode ?? selection(id, provider).mode),
      effectiveMode: current?.effective ?? null,
      pendingMode: current?.pendingMode ?? null,
      runId: current?.run.id ?? null,
      sandboxEnabled: current?.sandbox ?? null,
      modes: modes.map((mode) => {
        if (!mode.available || !current || mode.id === current.effective) return mode;
        const reason = modeUnavailable(current, mode.id);
        return reason ? { ...mode, available: false, unavailableReason: reason } : mode;
      }),
      requests: current
        ? [...current.requests.values()].map((value) => value.view)
        : paused
          ? [paused.request]
          : [],
    };
  }
  function audit(current: Live, kind: string, message: string) {
    store.event(current.run.id, { kind, message });
  }
  function expire(current: Live, id: string, saved = false) {
    const pending = current.requests.get(id);
    if (!pending) return;
    current.requests.delete(id);
    pending.resolve({ decision: "deny", note: "The request expired or the run was stopped." });
    audit(
      current,
      "permission.expired",
      saved ? "Question saved to answer later" : `Permission request ${id} expired`,
    );
    if (!current.requests.size) store.waiting(current.run.id, false);
  }
  function pending(id: string, requestId: string) {
    const state = get(id);
    const current = state.runId ? live.get(state.runId) : undefined;
    const request = current?.requests.get(requestId);
    const task = tasks.get(id);
    if (
      !current ||
      !request ||
      current.pendingMode ||
      task.status !== "needs_input" ||
      task.needsInputReason !== "permission"
    )
      throw new ApiError(
        "invalid_input",
        "This request has expired or does not belong to the active task.",
      );
    return { current, request };
  }
  function settle(
    current: Live,
    requestId: string,
    request: Pending,
    decision: PermissionDecision,
  ) {
    current.requests.delete(requestId);
    request.resolve(decision);
    syncQuestion(current);
  }
  return {
    get,
    begin(run: Run, request: SessionRequest): SessionRequest {
      const { mode, configured } = selection(run.taskId, run.provider, run.id);
      const modes = permissionModes(run.provider);
      if (!mode || !modes.some((value) => value.id === mode && value.available))
        throw new ApiError("invalid_input", "The selected native permission mode is unavailable.");
      if (configured) saveMode(run, mode);
      const current: Live = {
        run,
        mode,
        effective: null,
        pendingMode: null,
        restarting: false,
        sandbox: null,
        modes,
        requests: new Map(),
      };
      live.set(run.id, current);
      saveQuestion(run.taskId, null);
      audit(
        current,
        "permission.selected",
        mode === fullAccessMode
          ? "Selected Full Access; sandbox disabled"
          : `Selected native mode: ${mode}; sandbox ${modeSandboxed(mode) ? "required" : "disabled"}`,
      );
      return {
        ...request,
        permissionMode: mode,
        sandbox: mode === "plan" ? "read-only" : "workspace-write",
        permissions: {
          ready(next, sandbox) {
            if (live.get(run.id) !== current) return;
            if (sandbox !== modeSandboxed(next))
              throw new Error("The provider did not apply the selected mode's sandbox setting.");
            if (next !== current.mode && next !== current.pendingMode)
              throw new Error("The provider activated an unexpected permission mode.");
            current.effective = next;
            current.sandbox = sandbox;
            audit(
              current,
              "permission.effective",
              sandbox
                ? `Native mode active: ${next}; sandbox enabled`
                : next === fullAccessMode
                  ? "Full Access active; sandbox disabled"
                  : "OpenCode native approvals active; sandbox disabled",
            );
          },
          modes(next) {
            if (live.get(run.id) !== current) return;
            // A provider cannot inject a mode the host does not define.
            current.modes = modes.map((mode) => {
              const found = next.find((value) => value.id === mode.id);
              return found
                ? {
                    ...mode,
                    available: found.available,
                    unavailableReason: found.unavailableReason,
                  }
                : {
                    ...mode,
                    available: false,
                    unavailableReason: "Not advertised by this provider session.",
                  };
            });
            observedModes.set(run.provider, current.modes);
          },
          ask(request) {
            if (live.get(run.id) !== current || current.restarting)
              return Promise.resolve({ decision: "deny", note: "Run is ending." });
            if ([...current.requests.values()].some((value) => value.key === request.key))
              throw new Error("Duplicate provider permission request");
            const id = uuidv7();
            return new Promise((resolve) => {
              current.requests.set(id, {
                key: request.key,
                resolve,
                planModes: request.planModes ?? {},
                view: {
                  id,
                  runId: run.id,
                  kind: request.kind,
                  title: request.title.slice(0, 250),
                  detail: request.detail.slice(0, 16_000),
                  canAllow:
                    request.canAllow && current.sandbox !== null && current.effective !== null,
                  questions:
                    request.kind === "question" ? (request.questions ?? []).slice(0, 20) : [],
                  createdAt: Date.now(),
                },
              });
              // Audit identity and outcome, not raw tool arguments or secrets.
              audit(current, "permission.requested", `Permission request ${id} (${request.kind})`);
              syncQuestion(current);
              store.waiting(run.id, true);
            });
          },
          expire(key) {
            for (const [id, value] of current.requests)
              if (value.key === key) {
                expire(current, id);
                syncQuestion(current);
              }
          },
          approvePlan(next) {
            if (live.get(run.id) !== current) return;
            if (
              next === "plan" ||
              !current.modes.some((value) => value.id === next && value.available)
            )
              throw new Error("The mode chosen for the approved plan is unavailable.");
            // The plan run stays read-only; the reply resumes its session in the chosen mode.
            transaction(db, () => {
              saveMode(run, next);
              audit(
                current,
                "permission.selected",
                `Plan approved; next turn uses native mode: ${next}`,
              );
              createTaskRepliesService(db, run.deviceId, tasks).submit({
                id: run.taskId,
                message: planApproved,
              });
            });
          },
        },
      };
    },
    attach(runId: string, handle: SessionHandle) {
      const current = live.get(runId);
      if (current) current.handle = handle;
    },
    waiting(runId: string) {
      return Boolean(live.get(runId)?.requests.size);
    },
    end(runId: string) {
      const current = live.get(runId);
      if (!current) return;
      // Deleting a live task cancels its run. Its callbacks still need to expire.
      const task = store.tasks.get(current.run.taskId);
      const answerable = task?.status === "needs_input" || task?.status === "draft";
      const saved = answerable ? pausable(current)?.view.id : undefined;
      // The saved question outlives its process, so the task keeps waiting on the user.
      if (saved && task?.status === "needs_input")
        tasks.update({ id: task.id, status: "needs_input", needsInputReason: "question" });
      for (const id of current.requests.keys()) expire(current, id, id === saved);
      live.delete(runId);
    },
    restarting(runId: string) {
      return live.get(runId)?.restarting ?? false;
    },
    /** Called inside finish after the original process has closed. */
    continueWithMode(run: Run): boolean {
      const current = live.get(run.id);
      const mode = current?.pendingMode;
      if (!current?.restarting || !mode || !run.sessionId) return false;
      saveMode(run, mode);
      audit(
        current,
        "permission.selected",
        `Continuing the recorded session in native mode: ${mode}`,
      );
      createTaskRepliesService(db, run.deviceId, tasks).submit(
        {
          id: run.taskId,
          message:
            "Continue the current task from its present state. Do not repeat completed actions.",
        },
        pausedAnswer,
      );
      return true;
    },
    async setMode(id: string, mode: string) {
      const state = get(id);
      const choice = state.modes.find((value) => value.id === mode);
      if (!choice?.available)
        throw new ApiError(
          "invalid_input",
          choice?.unavailableReason ?? "This native mode is not available for the task's agent.",
        );
      const current = state.runId ? live.get(state.runId) : undefined;
      if (!current && store.active().some((run) => run.taskId === id))
        throw new ApiError(
          "invalid_input",
          "An interrupted process may still be running. Wait for it to exit before changing modes.",
        );
      if (current) {
        if (
          !current.pendingMode &&
          current.handle &&
          current.effective &&
          modeSandboxed(current.effective) !== modeSandboxed(mode)
        ) {
          current.pendingMode = mode;
          current.restarting = true;
          current.handle.cancel();
          return get(id);
        }
        if (current.pendingMode || current.requests.size)
          throw new ApiError(
            "invalid_input",
            "Resolve the pending request or stop the task before changing modes.",
          );
        if (current.effective === mode) return get(id);
        if (!current.handle?.setMode || !current.effective)
          throw new ApiError(
            "invalid_input",
            "The agent is starting. Wait until its mode is confirmed.",
          );
        current.pendingMode = mode;
        try {
          await current.handle.setMode(mode);
          if (live.get(current.run.id) !== current)
            throw new Error("The run ended before the mode switch was acknowledged.");
          current.effective = mode;
          current.mode = mode;
        } catch (error) {
          audit(current, "permission.change_failed", `Could not activate native mode: ${mode}`);
          throw new ApiError(
            "invalid_input",
            error instanceof Error ? error.message : "Could not change mode.",
          );
        } finally {
          current.pendingMode = null;
        }
        audit(current, "permission.effective", `Native mode active: ${mode}; sandbox enabled`);
      }
      transaction(db, () => {
        // The mode is saved for its agent without assigning one, so an unassigned draft
        // still resolves defaults when queued; another agent ignores this mode.
        settings.update({ ...identity(id), value: { provider: state.provider, mode } });
        if (state.provider === "opencode") return;
        // New task starts on the agent's last chosen mode.
        const last = { scope: "app" as const, projectId: null, key: lastPermissionModesKey };
        const previous = settings.get(last)?.value;
        settings.update({
          ...last,
          value: {
            ...(previous && typeof previous === "object" && !Array.isArray(previous)
              ? previous
              : {}),
            [state.provider]: mode,
          },
        });
      });
      return get(id);
    },
    resolve(id: string, requestId: string, decision: "allow" | "deny", note?: string) {
      const paused = pausedQuestion(id);
      if (paused?.request.id === requestId && decision === "deny") {
        const asked = paused.request.questions.map((item) => item.question || item.header);
        return resume(
          id,
          paused,
          [
            `I skipped your question: ${asked.join(" / ")}`,
            note?.trim() || "Continue without it.",
          ].join("\n\n"),
        );
      }
      const { current, request } = pending(id, requestId);
      if (decision === "allow" && !request.view.canAllow)
        throw new ApiError(
          "forbidden",
          "This request cannot be approved without leaving the sandbox or using an unsupported response.",
        );
      transaction(db, () => {
        audit(
          current,
          `permission.${decision === "allow" ? "allowed" : "denied"}`,
          `Permission request ${requestId}: ${decision}`,
        );
        if (note?.trim())
          createTaskRepliesService(db, current.run.deviceId, tasks).submit({ id, message: note });
        if (current.requests.size === 1) store.waiting(current.run.id, false);
        else tasks.recordActivity(id);
      });
      settle(current, requestId, request, { decision, ...(note ? { note } : {}) });
      return get(id);
    },
    /**
     * Saves a reply that takes the place of approving a plan, if one is waiting. The task stays in
     * its mode, and a run that is waiting for the approval ends so the reply can start the next.
     */
    setAsidePlan(id: string, reply: (data: Event["data"]) => void) {
      const isPlan = ({ planModes }: { planModes: Record<string, string> }) =>
        Object.keys(planModes).length > 0;
      const unanswered = "Answer the agent's request first, or stop the task.";
      const paused = pausedQuestion(id);
      if (paused) {
        if (!isPlan(paused)) throw new ApiError("invalid_input", unanswered);
        transaction(db, () => {
          reply(pausedAnswer);
          saveQuestion(id, null);
          // The paused process may still be exiting; the dispatcher waits for it before starting.
          tasks.update({ id, status: "queued" });
        });
        return;
      }
      const current = [...live.values()].find((value) => value.run.taskId === id);
      const [waiting, ...others] = current ? [...current.requests] : [];
      if (!current || !waiting) {
        reply({});
        return;
      }
      const [requestId, request] = waiting;
      if (others.length > 0 || current.pendingMode || !isPlan(request))
        throw new ApiError("invalid_input", unanswered);
      transaction(db, () => {
        audit(current, "permission.denied", `Permission request ${requestId}: plan set aside`);
        reply({});
        store.waiting(current.run.id, false);
      });
      settle(current, requestId, request, { decision: "deny", note: planSetAside });
    },
    /** Answers every question in one native request; the agent receives only valid choices. */
    answer(id: string, requestId: string, answers: QuestionAnswers) {
      const paused = pausedQuestion(id);
      if (paused?.request.id === requestId) {
        const { questions } = paused.request;
        checkAnswers(questions, answers);
        const mode = Object.entries(paused.planModes).find(([label]) =>
          questions.some((question) => answers[question.id]![0] === label),
        )?.[1];
        if (mode && !get(id).modes.some((value) => value.id === mode && value.available))
          throw new ApiError("invalid_input", "The mode chosen for the plan is unavailable.");
        return resume(
          id,
          paused,
          mode
            ? planApproved
            : questions
                .map(
                  (question) =>
                    `Question: ${question.question || question.header}\nAnswer: ${answers[question.id]!.join(", ")}`,
                )
                .join("\n\n"),
          mode,
        );
      }
      const { current, request } = pending(id, requestId);
      const questions = request.view.questions;
      if (request.view.kind !== "question" || !questions.length)
        throw new ApiError("invalid_input", "This request does not accept answers.");
      checkAnswers(questions, answers);
      // An approved plan posts its go-ahead as the next reply, so recording the choice
      // as well would show the approval twice.
      const approvesPlan = questions.some((question) =>
        Object.hasOwn(request.planModes, answers[question.id]![0]!),
      );
      const lines = questions.map(
        (question) =>
          `${question.header || question.question}: ${question.secret ? "(hidden)" : answers[question.id]!.join(", ")}`,
      );
      transaction(db, () => {
        audit(current, "permission.answered", `Question request ${requestId}: answered`);
        // A separate kind keeps answers out of the next turn's follow-up replies.
        if (!approvesPlan) audit(current, "user.answer", lines.join("\n"));
        if (current.requests.size === 1) store.waiting(current.run.id, false);
        else tasks.recordActivity(id);
      });
      settle(current, requestId, request, { decision: "allow", answers });
      return get(id);
    },
  };
}
export type ExecutionPermissions = ReturnType<typeof createExecutionPermissions>;

const planApproved = "Plan approved. Implement it.";
const planSetAside =
  "The user kept this plan but doesn't want it implemented in this turn. What to do with it is in their next message. End your turn now without calling more tools or repeating the plan.";

function checkAnswers(questions: ExecutionQuestion[], answers: QuestionAnswers) {
  const ids = new Set(questions.map((question) => question.id));
  if (Object.keys(answers).some((key) => !ids.has(key)))
    throw new ApiError("invalid_input", "An answer does not match a pending question.");
  for (const question of questions) {
    const problem = answerProblem(question, answers[question.id]);
    if (problem) throw new ApiError("invalid_input", problem);
  }
}

function answerProblem(question: ExecutionQuestion, values: string[] | undefined): string | null {
  const name = question.header || question.question || "this question";
  if (!values?.length) return `Answer “${name}” before sending.`;
  if (!question.multiSelect && values.length !== 1) return `Choose one answer for “${name}”.`;
  const labels = new Set(question.options.map((option) => option.label));
  if (!question.allowsOther && values.some((value) => !labels.has(value)))
    return `Choose one of the listed options for “${name}”.`;
  return null;
}
