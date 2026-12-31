import { getAgentUsage } from "./agents/usage.js";
import {
  isDiscoverable,
  modelDiscovery,
  type AgentCatalog,
  type DiscoverableProvider,
} from "./agents/catalog.js";
import { API_VERSION, type Citation, type DiffComment, type DiffComparison } from "#api";

import { isBoardSetting } from "../shared/workflows.js";
import type { MergeAnswer } from "../shared/ipc.js";
import { ApiError, type Handlers } from "./ipc/router.js";
import type { EventsRepository } from "./repositories/events.js";
import type { ProjectsService } from "./services/projects.js";
import type { SettingsService } from "./services/settings.js";
import type { ConversationsService } from "./services/conversations.js";
import type { BoardService } from "./services/board.js";
import type { EpicsService } from "./services/epics.js";
import type { TasksService } from "./services/tasks.js";
import type { RunsRepository } from "./repositories/runs.js";
import type { TaskRepliesService } from "./services/task-replies.js";
import type { ExecutionPermissions } from "./execution/permissions.js";
import { createTaskDiffs } from "./execution/task-diffs.js";
import type { MergeApproval, Workspaces } from "./execution/workspaces.js";
import type { SystemMetrics } from "./system/metrics.js";
import type { UsageReports } from "./usage/report.js";
import type { AttachmentsService } from "./services/attachments.js";

export interface HandlerDeps {
  appVersion: string;
  projects: ProjectsService;
  tasks: TasksService;
  settings: SettingsService;
  events: EventsRepository;
  runs?: RunsRepository;
  replies?: TaskRepliesService;
  discoverModels?: (provider: DiscoverableProvider) => Promise<AgentCatalog>;
  onTasksChanged?: () => void;
  permissions?: ExecutionPermissions;
  attachments?: AttachmentsService;
  workspaces?: Workspaces;
  board?: BoardService;
  epics?: EpicsService;
  conversations?: ConversationsService;
  usageReports?: UsageReports;
  systemMetrics?: SystemMetrics;
  /** Resolves with the approved commit message, or null when the user cancels. */
  confirmMerge?: (details: MergeApproval) => Promise<MergeAnswer | null>;
}

export function createHandlers({
  appVersion,
  projects,
  tasks,
  settings,
  events,
  runs,
  replies,
  discoverModels = (provider) => modelDiscovery[provider](),
  onTasksChanged,
  permissions,
  attachments,
  workspaces,
  board,
  epics,
  conversations,
  usageReports,
  systemMetrics,
  confirmMerge,
}: HandlerDeps): Handlers {
  const diffs = workspaces && createTaskDiffs(workspaces);
  function project(id: string) {
    const found = projects.get(id);
    if (!found) throw new ApiError("not_found", `Project ${id} not found`);
    return found;
  }
  const requestMerge = (id: string, onLanded?: () => void) =>
    workspaces!.requestMerge(id, confirmMerge ?? (() => Promise.resolve(null)), onLanded);
  return {
    ...(board
      ? {
          "board.get": board.get,
          "board.save": (input: Parameters<BoardService["save"]>[0]) => board.save(input),
          "board.assign": (input: Parameters<BoardService["assign"]>[0]) => board.assign(input),
          "board.deleteWorkflow": ({ id }: { id: string }) => board.deleteWorkflow(id),
          "tasks.move": async (input: Parameters<BoardService["move"]>[0]) => {
            try {
              const workspace = await board.move(input, {
                permissions,
                workspaces: workspaces && {
                  state: workspaces.state,
                  discard: workspaces.discard,
                  finishEmpty: workspaces.finishEmpty,
                  merge: requestMerge,
                },
              });
              return { task: tasks.get(input.id), workspace };
            } finally {
              onTasksChanged?.();
            }
          },
        }
      : {}),
    ...(epics
      ? {
          "epics.list": epics.list,
          "epics.create": epics.create,
          "epics.update": epics.update,
          "epics.addTask": epics.addTask,
          "epics.setTask": (input: Parameters<EpicsService["setTask"]>[0]) => {
            const { epicId } = tasks.get(input.taskId);
            const result = epics.setTask(input);
            if (input.epicId && input.epicId !== epicId) workspaces?.followEpic(input.taskId);
            return result;
          },
        }
      : {}),
    ...(conversations
      ? {
          "conversations.current": () => ({ task: conversations.current() }),
          "conversations.send": (input: Parameters<ConversationsService["send"]>[0]) => {
            const { id } = conversations.send(input);
            onTasksChanged?.();
            return { task: tasks.get(id) };
          },
        }
      : {}),
    ...(attachments
      ? {
          "attachments.create": (input: { filename: string; dataUrl: string }) => ({
            attachment: attachments.create(input),
          }),
          "attachments.read": ({ id }: { id: string }) => ({ dataUrl: attachments.read(id) }),
          "attachments.list": ({ taskId }: { taskId: string }) => {
            tasks.get(taskId);
            return { attachments: attachments.list(taskId) };
          },
        }
      : {}),
    ...(permissions
      ? {
          "tasks.execution": ({ id }: { id: string }) => permissions.get(id),
          "tasks.setPermissionMode": ({ id, mode }: { id: string; mode: string }) =>
            permissions.setMode(id, mode),
          "tasks.resolveApproval": ({
            id,
            requestId,
            decision,
            note,
          }: {
            id: string;
            requestId: string;
            decision: "allow" | "deny";
            note?: string;
          }) => permissions.resolve(id, requestId, decision, note),
          "tasks.answerQuestion": ({
            id,
            requestId,
            answers,
          }: {
            id: string;
            requestId: string;
            answers: Record<string, string[]>;
          }) => permissions.answer(id, requestId, answers),
        }
      : {}),
    ...(workspaces
      ? {
          "tasks.workspace": ({ id }: { id: string }) => workspaces.state(id),
          "tasks.changes": ({ id }: { id: string }) => workspaces.changes(id),
          "tasks.branches": ({ id, directory }: { id: string; directory?: string }) =>
            workspaces.branches(id, directory),
          "tasks.branchConflicts": ({
            id,
            branch,
            directory,
          }: {
            id: string;
            branch: string;
            directory?: string;
          }) => workspaces.branchConflicts(id, branch, directory),
          "tasks.setBranch": async ({
            id,
            branch,
            directory,
            resolveConflicts,
          }: {
            id: string;
            branch: string;
            directory?: string;
            resolveConflicts?: boolean;
          }) => {
            try {
              return await workspaces.setBranch(id, branch, { resolveConflicts, directory });
            } finally {
              // Queued work waits while the project folder switches.
              onTasksChanged?.();
            }
          },
          "tasks.merge": ({ id }: { id: string }) => requestMerge(id),
          "tasks.resolveCheck": ({ id, action }: { id: string; action: "fix" | "dismiss" }) =>
            workspaces.resolveCheck(id, action),
        }
      : {}),
    ...(diffs
      ? {
          "tasks.diff": ({
            id,
            compare,
            directory,
          }: {
            id: string;
            compare?: DiffComparison;
            directory?: string;
          }) => diffs.diff(id, compare, directory),
          "tasks.diffFile": ({
            id,
            path,
            compare,
            directory,
          }: {
            id: string;
            path: string;
            compare?: DiffComparison;
            directory?: string;
          }) => diffs.file(id, path, compare, directory),
          "tasks.diffOptions": ({ id, directory }: { id: string; directory?: string }) =>
            diffs.options(id, directory),
          "projects.directories": async ({ id }: { id: string }) => ({
            projectId: project(id).id,
            directories: await workspaces.projectCheckouts(id),
          }),
          "projects.diff": ({
            id,
            compare,
            directory,
          }: {
            id: string;
            compare?: DiffComparison;
            directory?: string;
          }) => diffs.projectDiff(project(id).id, compare, directory),
          "projects.diffFile": ({
            id,
            path,
            compare,
            directory,
          }: {
            id: string;
            path: string;
            compare?: DiffComparison;
            directory?: string;
          }) => diffs.projectFile(project(id).id, path, compare, directory),
          "projects.diffOptions": ({ id, directory }: { id: string; directory?: string }) =>
            diffs.projectOptions(project(id).id, directory),
        }
      : {}),
    ...(usageReports ? { "usage.report": usageReports.report } : {}),
    ...(systemMetrics ? { "system.metrics": systemMetrics.read } : {}),
    "agents.usage": ({ provider }) => getAgentUsage(provider),
    "agents.catalog": async ({ provider }) => {
      if (!isDiscoverable(provider))
        throw new ApiError(
          "not_implemented",
          `Live model discovery is not available for ${provider} yet.`,
        );
      try {
        return await discoverModels(provider);
      } catch (error) {
        throw new ApiError(
          "internal",
          error instanceof Error ? error.message : "Model discovery failed.",
        );
      }
    },
    "meta.versions": () => ({
      apiVersion: API_VERSION,
      minSupportedVersion: appVersion,
      latestVersion: appVersion,
    }),
    "projects.list": () => ({ projects: projects.list() }),
    "projects.get": ({ id }) => ({ project: project(id) }),
    "projects.create": async (input) => ({ project: await projects.create(input) }),
    "projects.update": async (input) => ({ project: await projects.update(input) }),
    "tasks.list": (input) => ({ tasks: tasks.list(input).filter((task) => !task.conversation) }),
    "tasks.get": ({ id }) => ({ task: tasks.get(id) }),
    "tasks.create": (input) => {
      const task = tasks.create(input);
      workspaces?.inheritChoice(task);
      return { task };
    },
    "tasks.update": (input) => {
      if (
        (input.status === "working" || input.status === "queued") &&
        permissions?.get(input.id).requests.length
      )
        throw new ApiError(
          "invalid_input",
          "Resolve the pending permission request or stop the task first.",
        );
      // A manual move requests execution; only the dispatcher marks a live run Working.
      const finishing = input.status === "done" && tasks.get(input.id).status !== "done";
      const task = tasks.update(
        input.status === "working" && tasks.get(input.id).status !== "working" && onTasksChanged
          ? { ...input, status: "queued" }
          : input,
      );
      if (finishing) workspaces?.discard(task.id);
      onTasksChanged?.();
      return { task: tasks.get(task.id) };
    },
    "tasks.delete": ({ id }) => {
      const task = tasks.archive(id);
      workspaces?.cancel(id);
      onTasksChanged?.();
      return { task };
    },
    ...(replies
      ? {
          "tasks.respond": (input: {
            id: string;
            message: string;
            attachments?: { id: string; filename: string }[];
            comments?: DiffComment[];
            citations?: Citation[];
          }) => {
            const task = replies.submit(input);
            onTasksChanged?.();
            return { task: tasks.get(task.id) };
          },
        }
      : {}),
    ...(runs ? { "runs.list": (input: { taskId?: string }) => ({ runs: runs.list(input) }) } : {}),
    "events.list": (input) => {
      tasks.get(input.taskId);
      return { events: events.list(input) };
    },
    "settings.get": (input) => ({ setting: settings.get(input) }),
    "settings.update": (input) => {
      if (isBoardSetting(input.key))
        throw new ApiError("invalid_input", "Use board.save to change the board's columns.");
      return { setting: settings.update(input) };
    },
  };
}
