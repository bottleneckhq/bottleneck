import type { Operations, WorkspaceState } from "#api";
import {
  DEFAULT_WORKFLOW_ID,
  GENERAL_PROJECT_ID,
  type BoardLayout,
  type ButtonAction,
  type Epic,
  type Project,
  type Run,
  type Task,
} from "#schema";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { z } from "zod";

import { systemNotificationsSetting } from "../../../shared/notifications";
import { api } from "../api";
import { resolveColumn, standardLayout } from "../../../shared/board-layout";
import {
  initialVisibility,
  readVisibility,
  visibilityKey,
  visibilityValue,
  type AgentVisibility,
} from "./agent-visibility";
import { prerequisitesLeft } from "../../../shared/task-dependencies";
import { useActivityPreviews } from "./use-activity-previews";
import { useWorkspaceCards } from "./use-workspaces";
import { discardWarning, isMerging, unmergedWorkError } from "./workspace-display";
import {
  agentSearchKey,
  defaultsKey,
  defaultsValue,
  initialDefaults,
  conversationWidthKey,
  initialConversationWidth,
  initialLinkPreferences,
  linksKey,
  readAgentSearch,
  readDefaults,
  readConversationWidth,
  readLinkPreferences,
  searchAgent,
  type AgentDefaults,
  type AgentSearchChoice,
  type ConversationWidth,
  type LinkPreferences,
} from "./preferences";
import {
  projectGroupsSetting,
  projectGroupsValue,
  readProjectGroups,
  type ProjectGroup,
} from "../../../shared/project-groups";
import { errorMessage, isExternalRun } from "./task-display";
import { lastPermissionModesKey } from "../../../shared/permission-modes";
import { createAgentWatch } from "../toasts/agent-watch";
import { batchToast, mergeOutcome, taskToast } from "../toasts/task-toasts";
import type { PublishToast } from "../toasts/use-toasts";

const warmCacheSetting = {
  scope: "app",
  projectId: null,
  key: "ui.showWarmCacheIndicators",
} as const;

const terminalIndicatorSetting = {
  scope: "app",
  projectId: null,
  key: "ui.showTerminalIndicators",
} as const;

const mergeStatusSetting = { scope: "app", projectId: null, key: "ui.showMergeStatus" } as const;

const journalSetting = { scope: "app", projectId: null, key: "ui.enableJournal" } as const;

const agentSearchSetting = { scope: "app", projectId: null, key: agentSearchKey } as const;

const linksSetting = { scope: "app", projectId: null, key: linksKey } as const;

const conversationWidthSetting = {
  scope: "app",
  projectId: null,
  key: conversationWidthKey,
} as const;

const collapsePreviousTurnsSetting = {
  scope: "app",
  projectId: null,
  key: "ui.collapsePreviousTurns",
} as const;

type SavedBoard = z.output<Operations["board.get"]["output"]>;
type SaveInput = z.input<Operations["board.save"]["input"]>;

export function useBoard(publishToast: PublishToast) {
  const [columns, setColumns] = useState<SavedBoard>({
    layout: standardLayout,
    previous: null,
    problem: null,
    workflows: [],
    assignments: { groups: {}, projects: {} },
    projectWorkflows: {},
  });
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectGroups, setProjectGroups] = useState<ProjectGroup[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [epics, setEpics] = useState<Epic[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  /** Tasks with a run that hasn't exited; it holds an execution slot whatever the task's column. */
  const runningTaskIds = useMemo(
    () => new Set(runs.filter((run) => run.status !== "exited").map((run) => run.taskId)),
    [runs],
  );
  /** Tasks whose latest run was in a terminal, recorded by the Bottleneck CLI. */
  const cliTaskIds = useMemo(() => {
    // runs.list is oldest first, so each task's latest run wins.
    const latest = new Map(runs.map((run) => [run.taskId, run]));
    return new Set([...latest.values()].filter(isExternalRun).map((run) => run.taskId));
  }, [runs]);
  const activityPreviews = useActivityPreviews(tasks, runs);
  /** The unfinished tasks that each draft with a known order waits for. */
  const waitingFor = useMemo(() => prerequisitesLeft(tasks), [tasks]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [defaults, setDefaults] = useState<AgentDefaults>(initialDefaults);
  const [visibility, setVisibility] = useState<AgentVisibility>(initialVisibility);
  const [showWarmCacheIndicators, setShowWarmCacheIndicators] = useState(false);
  const [showTerminalIndicators, setShowTerminalIndicators] = useState(false);
  const [showMergeStatus, setShowMergeStatus] = useState(false);
  const inboxMenu = useRef<HTMLDivElement>(null);
  const [systemNotifications, setSystemNotifications] = useState(false);
  const [journalEnabled, setJournalEnabled] = useState(false);
  const [agentSearch, setAgentSearch] = useState<AgentSearchChoice | null>(null);
  const [linkPreferences, setLinkPreferences] = useState<LinkPreferences>(initialLinkPreferences);
  const [conversationWidth, setConversationWidth] =
    useState<ConversationWidth>(initialConversationWidth);
  const [collapsePreviousTurns, setCollapsePreviousTurns] = useState(false);
  const { cardWorkspaces, watch: watchWorkspace } = useWorkspaceCards(tasks, showMergeStatus);
  /** Raw `agent.lastPermissionModes` value; read it with `lastPermissionMode`. */
  const [lastModes, setLastModes] = useState<unknown>(null);
  const savedVisibility = useRef<unknown>(null);
  const savedDefaults = useRef<z.output<Operations["settings.update"]["input"]>["value"]>(null);
  const [agentWatch] = useState(createAgentWatch);
  const request = useRef(0);
  const mounted = useRef(false);
  const writing = useRef(false);

  const refresh = useCallback(async () => {
    const generation = ++request.current;
    try {
      const [
        projectResult,
        taskResult,
        epicResult,
        runResult,
        settingsResult,
        visibilityResult,
        modesResult,
        warmCacheResult,
        terminalIndicatorResult,
        mergeStatusResult,
        notificationsResult,
        journalResult,
        groupsResult,
        agentSearchResult,
        linksResult,
        conversationWidthResult,
        collapsePreviousTurnsResult,
        columnsResult,
      ] = await Promise.all([
        api.call("projects.list", {}),
        api.call("tasks.list", {}),
        api.call("epics.list", {}),
        api.call("runs.list", {}),
        api.call("settings.get", { scope: "app", projectId: null, key: defaultsKey }),
        api.call("settings.get", { scope: "app", projectId: null, key: visibilityKey }),
        api.call("settings.get", { scope: "app", projectId: null, key: lastPermissionModesKey }),
        api.call("settings.get", warmCacheSetting),
        api.call("settings.get", terminalIndicatorSetting),
        api.call("settings.get", mergeStatusSetting),
        api.call("settings.get", systemNotificationsSetting),
        api.call("settings.get", journalSetting),
        api.call("settings.get", projectGroupsSetting),
        api.call("settings.get", agentSearchSetting),
        api.call("settings.get", linksSetting),
        api.call("settings.get", conversationWidthSetting),
        api.call("settings.get", collapsePreviousTurnsSetting),
        api.call("board.get", {}),
      ]);
      if (!mounted.current || generation !== request.current) return;
      setProjects(projectResult.projects);
      setProjectGroups(readProjectGroups(groupsResult.setting?.value));
      setTasks(taskResult.tasks);
      const enabled = notificationsResult.setting?.value === true;
      setSystemNotifications(enabled);
      const outcomes = agentWatch.refreshed(taskResult.tasks, runResult.runs);
      for (const outcome of outcomes) publishToast(taskToast(outcome));
      if (
        enabled &&
        outcomes.length &&
        !document.hasFocus() &&
        typeof Notification !== "undefined"
      ) {
        try {
          const notice = batchToast(outcomes)!;
          const alert = new Notification(notice.message, {
            body: notice.description ?? "Open the Bottleneck inbox",
          });
          alert.onclick = () => {
            window.focus();
            inboxMenu.current?.showPopover();
            alert.close();
          };
        } catch {
          // Desktop notifications are best effort. Keep refreshing the board if the OS refuses.
        }
      }
      setEpics(epicResult.epics);
      // Unchanged columns keep their identity, so polling doesn't disturb the board editor.
      setColumns((current) =>
        JSON.stringify(current) === JSON.stringify(columnsResult) ? current : columnsResult,
      );
      setRuns(runResult.runs);
      savedDefaults.current = settingsResult.setting?.value ?? null;
      setDefaults(readDefaults(savedDefaults.current));
      savedVisibility.current = visibilityResult.setting?.value ?? null;
      setVisibility(readVisibility(savedVisibility.current));
      setLastModes(modesResult.setting?.value ?? null);
      setShowWarmCacheIndicators(warmCacheResult.setting?.value === true);
      setShowTerminalIndicators(terminalIndicatorResult.setting?.value === true);
      setShowMergeStatus(mergeStatusResult.setting?.value === true);
      setJournalEnabled(journalResult.setting?.value === true);
      setAgentSearch(readAgentSearch(agentSearchResult.setting?.value));
      setConversationWidth(readConversationWidth(conversationWidthResult.setting?.value));
      setCollapsePreviousTurns(collapsePreviousTurnsResult.setting?.value === true);
      // Unchanged preferences keep their identity, so polling doesn't render every link.
      const links = readLinkPreferences(linksResult.setting?.value);
      setLinkPreferences((current) =>
        current.web === links.web && current.file === links.file ? current : links,
      );
      setError(null);
    } catch (reason) {
      if (mounted.current && generation === request.current) setError(errorMessage(reason));
      throw reason;
    } finally {
      if (mounted.current && generation === request.current) setLoading(false);
    }
  }, [agentWatch, publishToast]);

  useEffect(() => {
    mounted.current = true;
    const reload = () => {
      if (!writing.current) void refresh().catch(() => {});
    };
    reload();
    const poll = window.setInterval(reload, 1_000);
    window.addEventListener("focus", reload);
    return () => {
      mounted.current = false;
      window.clearInterval(poll);
      request.current++;
      window.removeEventListener("focus", reload);
    };
  }, [refresh]);

  async function mutate<T>(work: () => Promise<T>, accept: (result: T) => void): Promise<T> {
    if (writing.current) throw new Error("Please wait for the current change to finish.");
    writing.current = true;
    setBusy(true);
    request.current++;
    try {
      const result = await work();
      if (mounted.current) {
        accept(result);
        setError(null);
      }
      return result;
    } finally {
      writing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  /** Shows a saved task. Use `acceptMove` when the save set its status. */
  function acceptTask({ task }: { task: Task }, setsStatus = false) {
    agentWatch.saved(task, setsStatus);
    setTasks((current) => {
      const remaining = current.filter((item) => item.id !== task.id);
      if (task.deletedAt !== null) return remaining;
      return [...remaining, task].sort(
        (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
      );
    });
  }

  const workflowOf = (projectId: string) =>
    columns.projectWorkflows[projectId] ?? DEFAULT_WORKFLOW_ID;

  /** The columns and rules of a project's workflow, which its tasks follow. */
  const layoutFor = (projectId: string): BoardLayout =>
    columns.workflows.find(({ id }) => id === workflowOf(projectId))?.layout ?? columns.layout;

  const acceptMove = (result: { task: Task }) => acceptTask(result, true);

  function acceptEpic({ epic }: { epic: Epic }) {
    setEpics((current) =>
      current.some((item) => item.id === epic.id)
        ? current.map((item) => (item.id === epic.id ? epic : item))
        : [...current, epic],
    );
  }

  function acceptProject({ project }: { project: Project }) {
    setProjects((current) =>
      // Match projects.list: General first, then by name.
      [...current.filter((item) => item.id !== project.id), project].sort(
        (a, b) =>
          Number(b.id === GENERAL_PROJECT_ID) - Number(a.id === GENERAL_PROJECT_ID) ||
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
      ),
    );
  }

  /** `moves` says that the task goes to a column of its own once its changes land. */
  async function watchMerge(task: Task, state: WorkspaceState, updatedAt: number, moves = false) {
    async function readOutcome(workspace: WorkspaceState) {
      const { task: saved } = await api.call("tasks.get", { id: task.id });
      if (!mounted.current) return;
      const layout = layoutFor(task.projectId);
      const column = resolveColumn(layout, saved);
      const moved = moves && column.id !== resolveColumn(layout, task).id;
      return mergeOutcome(task, saved, workspace, moved ? column.name : undefined);
    }
    if (isMerging(state)) {
      const toastId = publishToast(
        taskToast({ kind: "mergeStarted", task, action: "merge started" }),
      );
      watchWorkspace(task.id, state, updatedAt, (workspace) => {
        void readOutcome(workspace)
          .then((outcome) => {
            if (outcome) publishToast(taskToast(outcome), toastId);
          })
          .catch(() => {});
      });
    } else {
      watchWorkspace(task.id, state, updatedAt);
      if (state.phase === "merged") {
        const outcome = await readOutcome(state).catch(() => undefined);
        if (outcome) publishToast(taskToast(outcome));
      }
    }
  }

  /**
   * Moves a card to a column, and does what the column does when a card arrives or `action`
   * instead. Asks first if marking the task done would delete unmerged work, and returns null when
   * the user declines.
   */
  async function moveTask(
    task: Task,
    columnId: string,
    showTitle = false,
    action?: ButtonAction,
  ): Promise<{ task: Task; workspace: WorkspaceState | null } | null> {
    const input = { id: task.id, columnId, ...(action && { action }) };
    if (action === "merge") {
      // A merge waits for the user to approve it, so it doesn't hold up other changes.
      const result = await api.call("tasks.move", input);
      if (result.workspace) await watchMerge(task, result.workspace, result.task.updatedAt, true);
      await refresh().catch(() => {});
      return result;
    }
    try {
      return await mutate(() => api.call("tasks.move", input), acceptMove);
    } catch (reason) {
      // Only the main process can tell whether the task's worktree holds work that would be lost.
      if (!errorMessage(reason).includes(unmergedWorkError)) throw reason;
    }
    if (!window.confirm(showTitle ? `${task.title}\n\n${discardWarning}` : discardWarning))
      return null;
    return mutate(() => api.call("tasks.move", { ...input, discardUnmerged: true }), acceptMove);
  }

  return {
    ...columns,
    workflowOf,
    layoutFor,
    projects,
    projectGroups,
    tasks,
    runs,
    inboxMenu,
    systemNotifications,
    saveSystemNotifications: async (value: boolean) => {
      await mutate(
        () => api.call("settings.update", { ...systemNotificationsSetting, value }),
        ({ setting }) => setSystemNotifications(setting.value === true),
      );
    },
    epics,
    runningTaskIds,
    cliTaskIds,
    activityPreviews,
    waitingFor,
    cardWorkspaces,
    showWarmCacheIndicators,
    showTerminalIndicators,
    showMergeStatus,
    journalEnabled,
    linkPreferences,
    conversationWidth,
    collapsePreviousTurns,
    agentSearch,
    /** The agent the search dialog offers, or null when agent search is off. */
    searchAgent: searchAgent(agentSearch, defaults, visibility),
    defaults,
    visibility,
    lastModes,
    loading,
    busy,
    error,
    refresh,
    setError,
    createTask: async (input: z.input<Operations["tasks.create"]["input"]>) =>
      (await mutate(() => api.call("tasks.create", input), acceptTask)).task,
    updateTask: async (input: z.input<Operations["tasks.update"]["input"]>) =>
      (await mutate(() => api.call("tasks.update", input), input.status ? acceptMove : acceptTask))
        .task,
    /**
     * Saves a task in the background, without disabling the board or waiting for its other changes.
     * `onSaved` runs before the board shows the saved task.
     */
    autosaveTask: async (save: () => Promise<Task>, onSaved: (task: Task) => void) => {
      const saved = await save();
      // A refresh already under way may have read the task before this.
      request.current++;
      onSaved(saved);
      if (mounted.current) acceptTask({ task: saved });
    },
    /**
     * Starts merging a task's worktree. Landed changes wait in review to be verified. With nothing
     * to merge, the task is done and its state is already `merged`.
     */
    mergeTask: async (task: Task) => {
      const state = await api.call("tasks.merge", { id: task.id });
      await watchMerge(task, state, task.updatedAt);
      if (state.phase === "merged") await refresh().catch(() => {});
      return state;
    },
    moveTask,
    /** Saves a workflow: Default, or the one in `workflow`, which is added if it is new. */
    saveLayout: async (input: SaveInput) => {
      await mutate(() => api.call("board.save", input), setColumns);
      await refresh().catch(() => {});
    },
    /** Chooses a project's or group's workflow, or with null stops choosing one. */
    assignWorkflow: async (
      target: { kind: "project" | "group"; id: string },
      id: string | null,
    ) => {
      await mutate(() => api.call("board.assign", { target, workflowId: id }), setColumns);
    },
    deleteWorkflow: async (id: string) => {
      await mutate(() => api.call("board.deleteWorkflow", { id }), setColumns);
    },
    respondTask: async (input: z.input<Operations["tasks.respond"]["input"]>) =>
      (await mutate(() => api.call("tasks.respond", input), acceptMove)).task,
    archiveTask: async (id: string) =>
      (await mutate(() => api.call("tasks.delete", { id }), acceptTask)).task,
    createEpic: async (input: z.input<Operations["epics.create"]["input"]>) =>
      (await mutate(() => api.call("epics.create", input), acceptEpic)).epic,
    updateEpic: async (input: z.input<Operations["epics.update"]["input"]>) =>
      (await mutate(() => api.call("epics.update", input), acceptEpic)).epic,
    /** Sets, renames, or with null stops using the branch an epic's tasks share. */
    setEpicBranch: async (id: string, branch: string | null) =>
      (
        await mutate(
          async () => ({ epic: await window.bottleneck.setEpicBranch({ id, branch }) }),
          acceptEpic,
        )
      ).epic,
    addEpicTask: async (input: z.input<Operations["epics.addTask"]["input"]>) =>
      (await mutate(() => api.call("epics.addTask", input), acceptTask)).task,
    /** Moves a task into an epic, or out of its epic when `epicId` is null. */
    setTaskEpic: async (input: z.input<Operations["epics.setTask"]["input"]>) =>
      (await mutate(() => api.call("epics.setTask", input), acceptTask)).task,
    createProject: async (input: z.input<Operations["projects.create"]["input"]>) =>
      (await mutate(() => api.call("projects.create", input), acceptProject)).project,
    updateProject: async (input: z.input<Operations["projects.update"]["input"]>) =>
      (await mutate(() => api.call("projects.update", input), acceptProject)).project,
    saveProjectGroups: async (groups: readonly ProjectGroup[]) => {
      await mutate(
        () =>
          api.call("settings.update", {
            ...projectGroupsSetting,
            value: projectGroupsValue(groups),
          }),
        ({ setting }) => setProjectGroups(readProjectGroups(setting.value)),
      );
      // A group can have its own workflow, so its projects' columns can change with it.
      await refresh().catch(() => {});
    },
    saveWarmCacheIndicators: async (value: boolean) => {
      await mutate(
        () => api.call("settings.update", { ...warmCacheSetting, value }),
        ({ setting }) => setShowWarmCacheIndicators(setting.value === true),
      );
    },
    saveTerminalIndicators: async (value: boolean) => {
      await mutate(
        () => api.call("settings.update", { ...terminalIndicatorSetting, value }),
        ({ setting }) => setShowTerminalIndicators(setting.value === true),
      );
    },
    saveMergeStatus: async (value: boolean) => {
      await mutate(
        () => api.call("settings.update", { ...mergeStatusSetting, value }),
        ({ setting }) => setShowMergeStatus(setting.value === true),
      );
    },
    saveJournalEnabled: async (value: boolean) => {
      await mutate(
        () => api.call("settings.update", { ...journalSetting, value }),
        ({ setting }) => setJournalEnabled(setting.value === true),
      );
    },
    saveAgentSearch: async (value: AgentSearchChoice | null) => {
      await mutate(
        () => api.call("settings.update", { ...agentSearchSetting, value }),
        ({ setting }) => setAgentSearch(readAgentSearch(setting.value)),
      );
    },
    saveLinkPreferences: async (value: LinkPreferences) => {
      await mutate(
        () => api.call("settings.update", { ...linksSetting, value }),
        ({ setting }) => setLinkPreferences(readLinkPreferences(setting.value)),
      );
    },
    saveConversationWidth: async (value: ConversationWidth) => {
      await mutate(
        () => api.call("settings.update", { ...conversationWidthSetting, value }),
        ({ setting }) => setConversationWidth(readConversationWidth(setting.value)),
      );
    },
    saveCollapsePreviousTurns: async (value: boolean) => {
      await mutate(
        () => api.call("settings.update", { ...collapsePreviousTurnsSetting, value }),
        ({ setting }) => setCollapsePreviousTurns(setting.value === true),
      );
    },
    saveVisibility: async (next: AgentVisibility) => {
      await mutate(
        () =>
          api.call("settings.update", {
            scope: "app",
            projectId: null,
            key: visibilityKey,
            value: visibilityValue(savedVisibility.current, next),
          }),
        ({ setting }) => {
          savedVisibility.current = setting.value;
          setVisibility(readVisibility(setting.value));
        },
      );
    },
    saveDefaults: async (next: AgentDefaults) => {
      await mutate(
        () =>
          api.call("settings.update", {
            scope: "app",
            projectId: null,
            key: defaultsKey,
            value: defaultsValue(savedDefaults.current, next),
          }),
        ({ setting }) => {
          savedDefaults.current = setting.value;
          setDefaults(readDefaults(setting.value));
        },
      );
    },
  };
}
export type BoardState = ReturnType<typeof useBoard>;
