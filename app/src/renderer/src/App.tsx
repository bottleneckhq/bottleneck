import { DEFAULT_WORKFLOW_ID, GENERAL_PROJECT_ID, uuidv7, type Task } from "#schema";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { modDocsUrl } from "../../shared/browser";
import type { FileSelection } from "../../shared/files";
import type { MergeRequest } from "../../shared/ipc";
import type { Reference } from "../../shared/task-references";
import { notesMod } from "../mods/notes/manifest";
import styles from "./App.module.css";
import { AgentButton } from "./agent/AgentButton";
import { ConversationPane } from "./agent/ConversationPane";
import { useConversation } from "./agent/use-conversation";
import { DefaultAgentPicker } from "./board/AgentPicker";
import { AgentVisibilityContext } from "./board/agent-visibility";
import { AgentUsage } from "./board/AgentUsage";
import { Board } from "./board/Board";
import { Composer } from "./board/Composer";
import { EpicDetail } from "./board/EpicDetail";
import { ForkDialog } from "./board/ForkDialog";
import { ForkNavigation, type ForkPoint } from "./board/fork-task";
import { JournalDialog } from "./board/JournalDialog";
import { JournalPane } from "./board/JournalPane";
import { LinkMenu, OpenLinkInPane } from "./board/LinkMenu";
import type { TaskFilePreview } from "./board/links";
import { ReferenceNavigation, ReferenceTab } from "./board/open-reference";
import { MergeDialog } from "./board/MergeDialog";
import { ProjectDetail } from "./board/ProjectDetail";
import { TaskIdMenu } from "./board/TaskIdMenu";
import { BrowserPane } from "./browser/BrowserPane";
import { fileSelectionKey, FilesPane } from "./files/FilesPane";
import { useMods } from "./mods/use-mods";
import { ProjectDialog } from "./board/ProjectDialog";
import { SearchDialog } from "./board/SearchDialog";
import { SettingsDialog, type SettingsPage } from "./board/SettingsDialog";
import { loadCatalog, selectedModel } from "./board/agent-catalog";
import type { AgentDefaults } from "./board/preferences";
import type { ProjectGroup } from "../../shared/project-groups";
import {
  adjacentPage,
  dialogOpen,
  hasCommand,
  isEditable,
  isPlain,
  nextCatalogEffort,
  nextCatalogModel,
  nextProvider,
  numberedPage,
  pageNumber,
  pageStep,
  paneStep,
} from "./board/shortcuts";
import {
  BoardIcon,
  CloseIcon,
  GearIcon,
  NewTaskIcon,
  PlusIcon,
  BottleneckMark,
} from "./board/icons";
import { ProjectFilter, type ProjectFilterHandle } from "./board/ProjectFilter";
import { WorkflowEditor, type BoardEditorStart } from "./board/WorkflowEditor";
import { Inbox } from "./board/Inbox";
import { StatusCounter } from "./board/StatusCounter";
import { earlyStartWarning, epicTitlesById, errorMessage } from "./board/task-display";
import { findColumn } from "../../shared/board-layout";
import { mergeLayouts, workflowsInView } from "../../shared/workflows";
import { useBoard } from "./board/use-board";
import { useInbox } from "./board/use-inbox";
import { useTheme } from "./theme/use-theme";
import { UsageDialog } from "./usage/UsageDialog";
import { useWindowControlsOverlay } from "./use-window-controls";
import { Modal } from "./board/Modal";
import { Workspace, type WorkspaceHandle } from "./workspace/Workspace";
import { browserContent, tabLayoutSetting, taskLayoutSetting } from "./workspace/layout";
import {
  openTask,
  taskWorkspaceId,
  viewBefore,
  type TaskWorkspace,
} from "./workspace/task-workspaces";
import { TabNameInput } from "./workspace/TabNameInput";
import { loadTaskTabLayout, tabName, useWorkspaceTabs } from "./workspace/use-workspace-tabs";
import { ToastHost } from "./toasts/ToastHost";
import { batchToast, columnMoveOutcome, type TaskOutcome } from "./toasts/task-toasts";
import { useToastDuration } from "./toasts/use-toast-duration";
import { useToastPreferences } from "./toasts/use-toast-preferences";
import { ToastDismiss, ToastPublisher, useToasts } from "./toasts/use-toasts";

export function App() {
  const toastPreferences = useToastPreferences();
  const { toasts, announcement, publish, dismiss } = useToasts(toastPreferences.shows);
  const toastDuration = useToastDuration();
  const board = useBoard(publish);
  const inbox = useInbox(board);
  const [agentOpen, setAgentOpen] = useState(false);
  const conversation = useConversation(agentOpen);
  const theme = useTheme();
  const windowControls = useWindowControlsOverlay();
  const mods = useMods();
  const modTheme = theme.resolved;
  /** The chosen project or project group; empty for all projects. */
  const [chosenFilter, setChosenFilter] = useState("");
  const detailFiles = useRef<HTMLElement>(null);
  const [detailFile, setDetailFile] = useState<{ taskId: string; selection: FileSelection }>();
  const detailBrowserPane = useRef<HTMLElement>(null);
  const detailBrowserFocused = useRef(false);
  const [detailBrowser, setDetailBrowser] = useState<{
    taskId: string;
    url: string;
    key: string;
  }>();
  const [filesDirty, setFilesDirty] = useState(false);
  const [projectPageId, setProjectPageId] = useState<string | null>(null);
  /** The open epic, which closes back to the project page under it or the board. */
  const [epicPageId, setEpicPageId] = useState<string | null>(null);
  const [view, setView] = useState("board");
  const [boardEditor, setBoardEditor] = useState<(BoardEditorStart & { key: string }) | null>(null);
  const [boardDirty, setBoardDirty] = useState(false);
  const [openedViews, setOpenedViews] = useState<string[]>([]);
  const [taskWorkspaces, setTaskWorkspaces] = useState<TaskWorkspace[]>([]);
  const [openTerminalTaskIds, setOpenTerminalTaskIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const terminalTaskIds = board.showTerminalIndicators ? openTerminalTaskIds : undefined;
  const updateTerminalPane = useCallback((taskId: string, open: boolean) => {
    setOpenTerminalTaskIds((current) => {
      if (current.has(taskId) === open) return current;
      const next = new Set(current);
      if (open) next.add(taskId);
      else next.delete(taskId);
      return next;
    });
  }, []);
  const enabledPages = mods.pages.filter((page) => page.enabled);
  const workspaceTabs = useWorkspaceTabs(board.setError);
  const tabs = workspaceTabs.tabs ?? [];
  const [renamingTab, setRenamingTab] = useState<string | null>(null);
  const pages = ["board", ...tabs.map(({ id }) => id)];
  const taskWorkspaceActive = taskWorkspaces.some(({ id }) => id === view);
  /** Notes, which shows the journal over the page it was opened from until the user leaves. */
  const journalPage = enabledPages.find(
    (page) => page.bundled && page.manifest.id === notesMod.manifest.id,
  );
  const journalOpen = view === "journal" && journalPage !== undefined;
  const [journalFrom, setJournalFrom] = useState("");
  const editingBoard = view === "board-editor" && boardEditor !== null;
  const activeView =
    editingBoard || journalOpen || taskWorkspaceActive || pages.includes(view) ? view : "board";
  const inWorkspace = activeView !== "board" && !editingBoard && !journalOpen;
  const workspace = useRef<WorkspaceHandle>(null);
  const currentTab = useRef<HTMLSpanElement>(null);
  const [modal, setModal] = useState<
    "task" | "project" | "editProject" | "settings" | "search" | "journal" | "usage" | null
  >(null);
  /** The journal note being typed, kept while the journal itself is open. */
  const [journalNote, setJournalNote] = useState("");
  const [settingsPage, setSettingsPage] = useState<SettingsPage>("general");
  const [dirty, setDirty] = useState(false);
  const agentFileOpen = detailFile !== undefined && detailFile.taskId === conversation.task?.id;
  const [movingCards, setMovingCards] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [mergeRequest, setMergeRequest] = useState<MergeRequest | null>(null);
  const [fork, setFork] = useState<{ source: Task; point: ForkPoint } | null>(null);
  const projectFilter = useRef<ProjectFilterHandle>(null);
  const projectPage =
    activeView === "board" ? board.projects.find((item) => item.id === projectPageId) : undefined;
  const epicPage =
    activeView === "board" ? board.epics.find((item) => item.id === epicPageId) : undefined;
  const boardVisible = activeView === "board" && !projectPage && !epicPage;
  const filterProject = board.projects.find((project) => project.id === chosenFilter);
  const filterGroup = board.projectGroups.find((group) => group.id === chosenFilter);
  // A deleted project or group no longer filters.
  const filterId = filterProject?.id ?? filterGroup?.id ?? "";
  const projectInFilter = useCallback(
    (id: string) =>
      filterGroup ? filterGroup.projectIds.includes(id) : !filterId || id === filterId,
    [filterGroup, filterId],
  );
  const visible = useMemo(
    () => board.tasks.filter(({ projectId }) => projectInFilter(projectId)),
    [board.tasks, projectInFilter],
  );
  const visibleEpics = useMemo(
    () => board.epics.filter(({ projectId }) => projectInFilter(projectId)),
    [board.epics, projectInFilter],
  );

  /** The workflows of the projects in view, whose columns the board shows. */
  const shownWorkflows = workflowsInView(
    board,
    board.projects.map(({ id }) => id).filter(projectInFilter),
    filterGroup && board.assignments.groups[filterGroup.id],
  );
  const unreadable = board.problem
    ? { problem: board.problem, id: DEFAULT_WORKFLOW_ID }
    : board.workflows.find(({ problem }) => problem);

  const epicTitles = useMemo(() => epicTitlesById(board.epics), [board.epics]);

  const toggleAgent = () => setAgentOpen((open) => !open);

  useEffect(() => window.bottleneck.onDevelopmentRebuild?.(setRebuilding), []);
  useEffect(() => window.bottleneck.onMergeRequest?.(setMergeRequest), []);

  // Re-subscribes every render so the handler always sees current state.
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || rebuilding) return;
      if (event.key === "?" && isPlain(event) && !isEditable(event.target)) {
        if (modal === "settings" && settingsPage === "shortcuts" && !board.busy) {
          event.preventDefault();
          setModal(null);
        } else if (!modal && !dialogOpen()) {
          event.preventDefault();
          openSettings("shortcuts");
        }
        return;
      }
      const key = event.key.toLowerCase();
      if (modal === "journal" && key === "j" && hasCommand(event) && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat) openJournal();
        return;
      }
      if (modal || dialogOpen() || board.loading) return;
      const step = pageStep(event);
      if (step) {
        event.preventDefault();
        const next = adjacentPage(pages, pages.includes(activeView) ? activeView : "board", step);
        if (next !== activeView) changeView(next);
        return;
      }
      const pane = paneStep(event);
      if (pane && inWorkspace) {
        event.preventDefault();
        workspace.current?.focusSteppedPane(pane);
        return;
      }
      const number = pageNumber(event);
      if (number) {
        event.preventDefault();
        const next = numberedPage(pages, number);
        if (next && next !== activeView) changeView(next);
        return;
      }
      if (hasCommand(event)) {
        if (key === ",") {
          event.preventDefault();
          if (!board.busy) openSettings();
        } else if (key === "b" && !event.shiftKey) {
          event.preventDefault();
          if (!event.repeat) toggleAgent();
        } else if (key === "j" && !event.shiftKey && board.journalEnabled) {
          event.preventDefault();
          setModal("journal");
        } else if (key === "k" && !event.shiftKey) {
          event.preventDefault();
          setModal("search");
        } else if (key === "n" && !event.shiftKey) {
          event.preventDefault();
          openComposer();
        } else if (key === "t" && !event.shiftKey) {
          event.preventDefault();
          if (!event.repeat) openNewWorkspace();
        } else if (key === "u" && !event.shiftKey) {
          event.preventDefault();
          setModal("usage");
        } else if (key === "p" && !event.shiftKey) {
          event.preventDefault();
          if (!board.busy) setModal("project");
        } else if (key === "d" && inWorkspace) {
          event.preventDefault();
          if (!event.repeat) workspace.current?.splitFocusedPane(event.shiftKey ? "column" : "row");
        }
        return;
      }
      if (!isPlain(event)) return;
      if (event.key === "Escape") {
        if (
          (journalOpen || taskWorkspaceActive) &&
          !event.repeat &&
          !document.querySelector(":popover-open")
        ) {
          if (journalOpen) closeJournal();
          else workspace.current?.leaveWorkspace();
        } else if (epicPage) closeEpic();
        else if (projectPage) setProjectPageId(null);
        return;
      }
      if (isEditable(event.target)) return;
      const cycleStep = event.shiftKey ? -1 : 1;
      if (key === "p" && !event.shiftKey && boardVisible) {
        event.preventDefault();
        projectFilter.current?.open();
      } else if (key === "a") {
        event.preventDefault();
        saveDefaults(nextProvider(board.defaults, board.visibility, cycleStep));
      } else if (key === "m" || key === "e") {
        event.preventDefault();
        const defaults = board.defaults;
        if (board.busy) return;
        void loadCatalog(defaults.provider)
          .then((catalog) => {
            const next =
              key === "m"
                ? nextCatalogModel(defaults, catalog, board.visibility, cycleStep)
                : nextCatalogEffort(defaults, selectedModel(catalog, defaults.model), cycleStep);
            if (next) saveDefaults(next);
          })
          .catch((reason) => board.setError(errorMessage(reason)));
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });

  // Cmd/Ctrl+W closes the frontmost detail or delegates to the active workspace.
  useEffect(() =>
    window.bottleneck.onCloseRequest?.(() => {
      if (rebuilding || modal || dialogOpen() || board.loading) return;
      if (document.activeElement?.closest("[data-agent-pane]")) setAgentOpen(false);
      else if (detailFiles.current?.contains(document.activeElement)) closeDetailFiles();
      else if (
        detailBrowserPane.current &&
        (detailBrowserFocused.current || detailBrowserPane.current.contains(document.activeElement))
      )
        setDetailBrowser(undefined);
      else if (epicPage) closeEpic();
      else if (projectPage) setProjectPageId(null);
      else if (journalOpen) closeJournal();
      else if (inWorkspace) workspace.current?.closeFocusedPane();
    }),
  );

  useEffect(() => {
    const leaveBrowser = () => {
      detailBrowserFocused.current = false;
    };
    window.addEventListener("focus", leaveBrowser);
    return () => window.removeEventListener("focus", leaveBrowser);
  }, []);

  // More tabs can be open than fit, so scroll to the one shown.
  useEffect(() => {
    currentTab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeView]);

  // The app menu's About and Check for Updates open Settings → About.
  useEffect(() =>
    window.bottleneck.onAboutRequest?.(() => {
      if (rebuilding) return;
      if (modal === "settings") {
        if (!mods.busy) setSettingsPage("about");
      } else if (!modal && !dialogOpen()) {
        openSettings("about");
      }
    }),
  );

  function openComposer() {
    if (board.projects.length > 0 && !board.busy) setModal("task");
  }
  function openSettings(page: SettingsPage = "general") {
    setSettingsPage(page);
    setModal("settings");
  }
  function saveDefaults(next: AgentDefaults) {
    if (board.busy) return;
    void board.saveDefaults(next).catch((reason) => board.setError(errorMessage(reason)));
  }
  /** Returns whether the groups were saved; a failure shows in the board's error message. */
  async function saveProjectGroups(groups: ProjectGroup[]): Promise<boolean> {
    try {
      await board.saveProjectGroups(groups);
      return true;
    } catch (reason) {
      board.setError(errorMessage(reason));
      return false;
    }
  }
  function closeDetailFiles() {
    if (!filesDirty || window.confirm("Discard unsaved file changes?")) setDetailFile(undefined);
  }
  function selectDetailFile(taskId: string, selection: FileSelection) {
    if (
      detailFile?.taskId === taskId &&
      fileSelectionKey(detailFile.selection) === fileSelectionKey(selection)
    ) {
      detailFiles.current?.focus();
      return;
    }
    if (filesDirty && !window.confirm("Discard unsaved file changes?")) return;
    setDetailFile({ taskId, selection });
  }
  function openDetailPreview(taskId: string, preview: TaskFilePreview) {
    if (preview.kind === "files") selectDetailFile(taskId, preview.selection);
    else {
      detailBrowserFocused.current = false;
      setDetailBrowser({ taskId, url: preview.url, key: window.crypto.randomUUID() });
    }
  }
  function closeEpic() {
    if (!dirty || window.confirm("Discard unsaved changes?")) setEpicPageId(null);
  }
  function changeView(next: string) {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    showView(next);
  }
  function showView(next: string) {
    setProjectPageId(null);
    setEpicPageId(null);
    setView(next);
    if (next !== "board" && next !== "board-editor")
      setOpenedViews((current) => (current.includes(next) ? current : [...current, next]));
  }
  function openNewWorkspace() {
    if (!workspaceTabs.tabs || (dirty && !window.confirm("Discard unsaved changes?"))) return;
    const id = workspaceTabs.add();
    if (id) showView(id);
  }
  async function openModDocumentation() {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    const id = await workspaceTabs.addWithLayout("Documentation", {
      paneId: window.crypto.randomUUID(),
      content: browserContent(modDocsUrl),
    });
    if (!id) return;
    showView(id);
    setModal(null);
  }
  /** Opens a task's workspace, or an epic, in a new workspace tab named after it. */
  async function openReferenceTab({ kind, id }: Reference): Promise<boolean> {
    const item = (kind === "task" ? board.tasks : board.epics).find((item) => item.id === id);
    if (!item) {
      board.setError(`This ${kind} is unavailable on this device.`);
      return false;
    }
    if (!workspaceTabs.tabs || (dirty && !window.confirm("Discard unsaved changes?"))) return false;
    try {
      const layout =
        kind === "task"
          ? await loadTaskTabLayout(id)
          : { paneId: window.crypto.randomUUID(), content: { kind, id } };
      const tabId = await workspaceTabs.addWithLayout(item.title, layout);
      if (!tabId) return false;
      showView(tabId);
      if (kind === "task") inbox.markTaskRead(id);
      return true;
    } catch (reason) {
      board.setError(errorMessage(reason));
      return false;
    }
  }
  const openTaskTab = (id: string) => openReferenceTab({ kind: "task", id });
  const onOpenTaskInTab = workspaceTabs.tabs
    ? (taskId: string) => void openTaskTab(taskId)
    : undefined;
  /** Swaps the journal dialog for the journal. An unsaved note waits in the dialog. */
  function openJournal() {
    if (!journalPage) board.setError("Turn on Notes in Settings → Mods to open the journal.");
    else if (!journalOpen) {
      if (dirty && !window.confirm("Discard unsaved changes?")) return;
      setJournalFrom(activeView);
      setView("journal");
    }
    setModal(null);
  }
  function closeJournal() {
    setView(journalFrom);
  }
  /** Closes the active tab once its unsaved edits, and those of a detail over it, can go. */
  function closeActiveTab() {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    workspace.current?.closeWorkspace();
  }
  /** Shows the next tab, else the previous one, or the board after the last tab. */
  function removeTab(id: string) {
    const index = tabs.findIndex((tab) => tab.id === id);
    workspaceTabs.remove(id);
    showView((tabs[index + 1] ?? tabs[index - 1])?.id ?? "board");
  }

  /** Filters the board to a project or project group, or to all projects when `id` is empty. */
  function changeFilter(id: string) {
    if (id === filterId && boardVisible) return;
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    setChosenFilter(id);
    setProjectPageId(null);
    setEpicPageId(null);
    setView("board");
  }
  function openProjectPage(id: string) {
    if (projectPage?.id === id && !epicPage) return;
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    setProjectPageId(id);
    setEpicPageId(null);
    setView("board");
  }
  function openEpic(id: string) {
    if (epicPage?.id === id) return;
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    setEpicPageId(id);
    setView("board");
  }
  /** Returns whether the workspace opened; the user can stay on unsaved changes. */
  function openTaskWorkspace(taskId: string): boolean {
    if (!board.tasks.some((task) => task.id === taskId)) {
      board.setError("This task is unavailable on this device.");
      return false;
    }
    return showTaskWorkspace(taskId);
  }
  /** Opens a task that is known to exist, such as one created since the last render. */
  function showTaskWorkspace(taskId: string): boolean {
    const id = taskWorkspaceId(taskId);
    // The journal closes when a task opens, so go back to the page under it.
    const from = journalOpen ? journalFrom : activeView;
    if (from !== id) {
      if (dirty && !window.confirm("Discard unsaved changes?")) return false;
      setTaskWorkspaces((current) => openTask(current, taskId, from));
    }
    // An open project or epic page stays open under the workspace.
    setView(id);
    inbox.markTaskRead(taskId);
    return true;
  }
  /** Leaves a task workspace for the last view on its trail that is still open. */
  function leaveTaskWorkspace(item: TaskWorkspace) {
    const open = [...pages, ...taskWorkspaces.map(({ id }) => id)];
    if (boardEditor) open.push("board-editor");
    const back = viewBefore(item, open);
    // A workspace can also close while another page is shown.
    setView((current) => (current === item.id ? back : current));
  }
  function openFork(point: ForkPoint) {
    const source = [conversation.task, ...board.tasks].find((task) => task?.id === point.taskId);
    if (source) setFork({ source, point });
    else board.setError("This task is unavailable on this device.");
  }
  function openReference({ kind, id }: Reference) {
    if (kind === "task") openTaskWorkspace(id);
    else if (board.epics.some((epic) => epic.id === id)) openEpic(id);
    else board.setError("This epic is unavailable on this device.");
  }
  async function moveTasks(tasks: Task[], columnId: string) {
    const starting = tasks.filter(
      ({ status, projectId }) =>
        status !== "queued" &&
        status !== "working" &&
        findColumn(board.layoutFor(projectId), columnId)?.arrival.action === "run",
    );
    const early = earlyStartWarning(starting, board.waitingFor);
    const question = starting.length > 1 ? `Start ${starting.length} agents?` : "Start it anyway?";
    if (
      (early || starting.length > 1) &&
      !window.confirm([early, question].filter(Boolean).join("\n\n"))
    )
      return;
    setMovingCards(true);
    const failures: string[] = [];
    const outcomes: TaskOutcome[] = [];
    try {
      // The board writes one task at a time and can ask before deleting unmerged work.
      for (const task of tasks) {
        try {
          const moved = await board.moveTask(task, columnId, tasks.length > 1);
          if (!moved) continue;
          const outcome = columnMoveOutcome(board.layoutFor(task.projectId), task, moved.task);
          if (outcome) outcomes.push(outcome);
        } catch (reason) {
          const message = errorMessage(reason);
          failures.push(tasks.length > 1 ? `${task.title}: ${message}` : message);
        }
      }
      const notice = batchToast(outcomes.filter(({ kind }) => toastPreferences.shows(kind)));
      if (notice) publish(notice);
      if (failures.length > 0) board.setError(failures.join("\n"));
    } finally {
      setMovingCards(false);
    }
  }
  /** Opens the workflow named, or one in view that has the column. */
  function editBoard({ columnId = null, workflowId, create = false }: Partial<BoardEditorStart>) {
    if (dirty && !window.confirm("Discard unsaved changes?")) return;
    const shown = shownWorkflows.find(({ layout }) => findColumn(layout, columnId));
    // Keeps unsaved edits when the editor is already open, unless another workflow was asked for.
    const keeps =
      boardEditor &&
      (!workflowId ||
        (boardDirty && !window.confirm("Discard your changes to the workflow you are editing?")));
    if (!keeps)
      setBoardEditor({
        key: uuidv7(),
        columnId,
        workflowId: workflowId ?? shown?.id ?? shownWorkflows[0]!.id,
        create,
      });
    setModal(null);
    showView("board-editor");
  }
  function closeBoardEditor() {
    setBoardEditor(null);
    setView((current) => (current === "board-editor" ? "board" : current));
  }

  const shell = (
    <AgentVisibilityContext value={board.visibility}>
      <main className={styles.app} data-app-state={board.loading ? "loading" : "ready"}>
        <header className={styles.titlebar} data-window-controls={windowControls ? "" : undefined}>
          <div className={styles.titlebarLeft}>
            <button
              className={styles.brand}
              title="bottleneck · Go to board"
              aria-label="bottleneck, go to board"
              onClick={() => changeView("board")}
            >
              <BottleneckMark className={styles.brandMark} />
              <strong>bottleneck</strong>
            </button>
            <DefaultAgentPicker board={board} />
            <AgentUsage
              key={board.defaults.provider}
              provider={board.defaults.provider}
              onOpenDetails={() => setModal("usage")}
            />
          </div>
          <nav className={styles.viewNav} aria-label="Workspace views">
            <button
              aria-label="Board"
              title="Board"
              aria-current={activeView === "board" ? "page" : undefined}
              onClick={() => changeView("board")}
            >
              <BoardIcon />
            </button>
            {tabs.length > 0 && (
              <div className={styles.workspaceTabs}>
                {tabs.map((tab) => {
                  const { id } = tab;
                  const name = tabName(tab);
                  const current = activeView === id;
                  return (
                    <span
                      key={id}
                      ref={current ? currentTab : undefined}
                      className={styles.workspaceTab}
                      data-current={current ? "" : undefined}
                    >
                      {renamingTab === id ? (
                        <TabNameInput
                          name={name}
                          current={current}
                          onRename={(next) => workspaceTabs.rename(id, next)}
                          onClose={() => setRenamingTab(null)}
                        />
                      ) : (
                        <button
                          aria-current={current ? "page" : undefined}
                          title={current ? `${name} · Click to rename` : name}
                          onClick={() => (current ? setRenamingTab(id) : changeView(id))}
                        >
                          <span className={styles.tabName}>{name}</span>
                        </button>
                      )}
                      {current && (
                        <button
                          className={styles.closeTab}
                          aria-label={`Close ${name}`}
                          title="Close workspace"
                          onClick={closeActiveTab}
                        >
                          <CloseIcon />
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            )}
            <button
              aria-label="New workspace"
              title="New workspace (⌘T)"
              disabled={board.loading || !workspaceTabs.tabs}
              onClick={openNewWorkspace}
            >
              <PlusIcon />
            </button>
          </nav>
          <div className={styles.titlebarRight}>
            <StatusCounter
              statuses={["working"]}
              tasks={board.tasks}
              projects={board.projects}
              describe={(count) => `${count} ${count === 1 ? "task" : "tasks"} working`}
              icon={<span className={styles.pillSpinner} aria-hidden="true" />}
              onSelect={openTaskWorkspace}
            />
            <Inbox
              board={board}
              inbox={inbox}
              projectInFilter={projectInFilter}
              onSelect={openTaskWorkspace}
            />
            <button
              className={styles.iconButton}
              aria-label="Settings"
              title="Settings"
              disabled={board.loading || board.busy}
              onClick={() => openSettings()}
            >
              <GearIcon />
            </button>
            <AgentButton
              open={agentOpen}
              unread={conversation.unread}
              disabled={board.loading}
              onToggle={toggleAgent}
            />
            <ProjectFilter
              ref={projectFilter}
              projects={board.projects}
              groups={board.projectGroups}
              tasks={board.tasks}
              value={filterId}
              disabled={board.loading}
              createDisabled={board.busy}
              onChange={changeFilter}
              onCreateProject={() => setModal("project")}
              onGroupsChange={saveProjectGroups}
            />
            <button
              className={styles.iconButton}
              aria-label="New task"
              title="New task (⌘N)"
              disabled={board.loading || board.busy || board.projects.length === 0}
              onClick={() => setModal("task")}
            >
              <NewTaskIcon />
            </button>
          </div>
        </header>
        <ToastHost
          toasts={toasts}
          announcement={announcement}
          durationMs={toastDuration.seconds * 1_000}
          canOpenTask={(id) => board.tasks.some((task) => task.id === id)}
          onOpenTask={openTaskWorkspace}
          onOpenTaskInTab={openTaskTab}
          onDismiss={dismiss}
        />
        {board.error && (
          <div className={styles.errorBanner} role="alert">
            <span>{board.error}</span>
            <button onClick={() => board.setError(null)} aria-label="Dismiss error">
              ×
            </button>
          </div>
        )}
        {board.loading ? (
          <div className={styles.loading} role="status">
            Opening your workspace…
          </div>
        ) : (
          <div className={styles.workspace}>
            <section className={styles.boardPane} hidden={!boardVisible}>
              {unreadable && (
                <p className={styles.boardProblem} role="status">
                  {unreadable.problem}
                  <button type="button" onClick={() => editBoard({ workflowId: unreadable.id })}>
                    Edit board
                  </button>
                </p>
              )}
              <Board
                key={filterId}
                layout={mergeLayouts(shownWorkflows.map(({ layout }) => layout))}
                layoutFor={board.layoutFor}
                tasks={visible}
                projects={board.projects}
                epicTitles={epicTitles}
                runningTaskIds={board.runningTaskIds}
                cliTaskIds={board.cliTaskIds}
                activityPreviews={board.activityPreviews}
                waitingFor={board.waitingFor}
                cardWorkspaces={board.cardWorkspaces}
                terminalTaskIds={terminalTaskIds}
                showWarmCacheIndicators={boardVisible && board.showWarmCacheIndicators}
                busy={board.busy || movingCards}
                onSelect={openTaskWorkspace}
                onOpenEpic={openEpic}
                onMove={moveTasks}
                onCreate={() => setModal("task")}
                onEditColumn={(columnId) => editBoard({ columnId })}
              />
            </section>
            {boardEditor && (
              <section className={styles.boardPane} hidden={!editingBoard}>
                <WorkflowEditor
                  key={boardEditor.key}
                  board={board}
                  start={boardEditor}
                  busy={board.busy || movingCards}
                  onAssign={() => openSettings("board")}
                  onDirtyChange={setBoardDirty}
                  onClose={closeBoardEditor}
                />
              </section>
            )}
            {tabs
              .filter(({ id }) => openedViews.includes(id))
              .map(({ id }) => (
                <Workspace
                  key={id}
                  setting={tabLayoutSetting(id)}
                  ref={activeView === id ? workspace : null}
                  active={activeView === id}
                  board={board}
                  mods={mods}
                  theme={modTheme}
                  terminalTaskIds={terminalTaskIds}
                  onOpenTask={openTaskWorkspace}
                  onOpenTaskInTab={onOpenTaskInTab}
                  onOpenProject={openProjectPage}
                  onOpenEpic={openEpic}
                  onCloseWorkspace={() => removeTab(id)}
                />
              ))}
            {taskWorkspaces.map((item) => {
              const { id, taskId } = item;
              return (
                <Workspace
                  key={id}
                  setting={taskLayoutSetting(taskId)}
                  initialTaskId={taskId}
                  ref={activeView === id ? workspace : null}
                  active={activeView === id}
                  board={board}
                  mods={mods}
                  theme={modTheme}
                  terminalTaskIds={terminalTaskIds}
                  onOpenTask={openTaskWorkspace}
                  onOpenTaskInTab={onOpenTaskInTab}
                  onOpenProject={openProjectPage}
                  onOpenEpic={openEpic}
                  onTerminalPaneChange={updateTerminalPane}
                  onHideWorkspace={() => leaveTaskWorkspace(item)}
                  onCloseWorkspace={() => {
                    setTaskWorkspaces((current) => current.filter((item) => item.id !== id));
                    leaveTaskWorkspace(item);
                  }}
                />
              );
            })}
            {journalOpen && (
              <JournalPane
                page={journalPage}
                sdk={mods.sdk}
                theme={modTheme}
                onOpenTask={openTaskWorkspace}
              />
            )}
            {projectPage && !epicPage && (
              <ProjectDetail
                key={projectPage.id}
                project={projectPage}
                epics={board.epics.filter((epic) => epic.projectId === projectPage.id)}
                onOpenEpic={openEpic}
                onCreateEpic={board.createEpic}
                tasks={board.tasks.filter((task) => task.projectId === projectPage.id)}
                runningTaskIds={board.runningTaskIds}
                cliTaskIds={board.cliTaskIds}
                activityPreviews={board.activityPreviews}
                waitingFor={board.waitingFor}
                cardWorkspaces={board.cardWorkspaces}
                terminalTaskIds={terminalTaskIds}
                onClose={() => setProjectPageId(null)}
                onShowOnBoard={() => changeFilter(projectPage.id)}
                onEdit={
                  projectPage.id === GENERAL_PROJECT_ID
                    ? undefined
                    : () => {
                        if (!board.busy) setModal("editProject");
                      }
                }
                onSelectTask={openTaskWorkspace}
              />
            )}
            {epicPage && (
              <EpicDetail
                key={epicPage.id}
                epic={epicPage}
                board={board}
                terminalTaskIds={terminalTaskIds}
                onClose={closeEpic}
                onOpenProject={() => openProjectPage(epicPage.projectId)}
                onSelectTask={openTaskWorkspace}
                onDirtyChange={setDirty}
              />
            )}
            {detailFile && agentFileOpen && (
              <section
                ref={detailFiles}
                className={styles.sidePane}
                tabIndex={-1}
                aria-label="Files pane"
              >
                <button
                  type="button"
                  className={`${styles.iconButton} ${styles.closeSidePane}`}
                  aria-label="Close Files pane"
                  title="Close Files pane"
                  onClick={closeDetailFiles}
                >
                  <CloseIcon />
                </button>
                <OpenLinkInPane
                  value={(url) => openDetailPreview(detailFile.taskId, { kind: "browser", url })}
                >
                  <FilesPane
                    key={detailFile.taskId}
                    taskId={detailFile.taskId}
                    projects={board.projects}
                    selection={detailFile.selection}
                    onSelect={(selection) => selectDetailFile(detailFile.taskId, selection)}
                    onDirtyChange={setFilesDirty}
                  />
                </OpenLinkInPane>
              </section>
            )}
            {detailBrowser && agentOpen && detailBrowser.taskId === conversation.task?.id && (
              <section
                ref={detailBrowserPane}
                className={styles.sidePane}
                aria-label="Browser pane"
              >
                <button
                  type="button"
                  className={`${styles.iconButton} ${styles.closeSidePane}`}
                  aria-label="Close Browser pane"
                  title="Close Browser pane"
                  onClick={() => setDetailBrowser(undefined)}
                >
                  <CloseIcon />
                </button>
                <BrowserPane
                  key={detailBrowser.key}
                  url={detailBrowser.url}
                  active
                  covered={false}
                  onNavigate={() => {}}
                  onFocus={() => {
                    detailBrowserFocused.current = true;
                  }}
                />
              </section>
            )}
            {agentOpen && (
              <ConversationPane
                conversation={conversation}
                board={board}
                onClose={() => setAgentOpen(false)}
                onOpenFile={openDetailPreview}
                hasUnsavedFileChanges={agentFileOpen && filesDirty}
              />
            )}
          </div>
        )}
        {modal === "task" && (
          <Composer
            projects={board.projects}
            projectId={
              epicPage?.projectId ??
              projectPage?.id ??
              (filterGroup
                ? board.projects.find((project) => filterGroup.projectIds.includes(project.id))?.id
                : filterProject?.id) ??
              ""
            }
            epic={epicPage}
            board={board}
            onClose={() => setModal(null)}
          />
        )}
        {modal === "project" && (
          <ProjectDialog
            board={board}
            onClose={() => setModal(null)}
            onSaved={() => setModal(null)}
          />
        )}
        {modal === "editProject" && projectPage && (
          <ProjectDialog
            board={board}
            project={projectPage}
            onClose={() => setModal(null)}
            onSaved={() => setModal(null)}
          />
        )}
        {modal === "search" && (
          <SearchDialog
            tasks={visible}
            epics={visibleEpics}
            projects={board.projects}
            scope={filterProject?.name ?? filterGroup?.name}
            showProjects={!filterProject}
            agent={board.searchAgent}
            onClose={() => setModal(null)}
            onSelect={(reference) => {
              setModal(null);
              openReference(reference);
            }}
            onSelectInTab={
              workspaceTabs.tabs
                ? (reference) => {
                    setModal(null);
                    void openReferenceTab(reference);
                  }
                : undefined
            }
          />
        )}
        {modal === "journal" && (
          <JournalDialog
            text={journalNote}
            onTextChange={setJournalNote}
            onClose={() => {
              // A save can finish after another dialog replaced this one.
              setModal((current) => (current === "journal" ? null : current));
              setJournalNote("");
            }}
          />
        )}
        {modal === "usage" && (
          <UsageDialog
            selected={board.defaults.provider}
            tasks={board.tasks}
            projects={board.projects}
            onOpenTask={(id) => {
              setModal(null);
              openTaskWorkspace(id);
            }}
            onClose={() => setModal(null)}
          />
        )}
        {modal === "settings" && (
          <SettingsDialog
            board={board}
            theme={theme}
            mods={mods}
            toastDuration={toastDuration}
            toastPreferences={toastPreferences}
            page={settingsPage}
            onPageChange={setSettingsPage}
            onOpenDocumentation={workspaceTabs.tabs ? openModDocumentation : undefined}
            onEditBoard={(workflowId, create) => editBoard({ workflowId, create })}
            onClose={() => setModal(null)}
          />
        )}
        {fork && (
          <ForkDialog
            source={fork.source}
            point={fork.point}
            board={board}
            onClose={() => setFork(null)}
            onCreated={(task) => {
              setFork(null);
              showTaskWorkspace(task.id);
            }}
          />
        )}
        {mergeRequest && (
          <MergeDialog
            key={mergeRequest.id}
            request={mergeRequest}
            onAnswer={(answer) => {
              setMergeRequest(null);
              void window.bottleneck
                .answerMerge(mergeRequest.id, answer)
                .catch((reason) => board.setError(errorMessage(reason)));
            }}
          />
        )}
        {rebuilding && (
          <Modal
            title="Rebuilding Bottleneck"
            busy
            onClose={() => {}}
            className={styles.rebuildModal}
          >
            <p className={styles.rebuildStatus} role="status" aria-live="polite" aria-busy="true">
              Rebuilding and relaunching Bottleneck…
            </p>
          </Modal>
        )}
      </main>
    </AgentVisibilityContext>
  );
  return (
    <ReferenceNavigation value={openReference}>
      <ReferenceTab
        value={workspaceTabs.tabs ? (reference) => void openReferenceTab(reference) : undefined}
      >
        <ToastPublisher value={publish}>
          <ToastDismiss value={dismiss}>
            <ForkNavigation value={openFork}>
              <TaskIdMenu onError={board.setError}>
                <LinkMenu preferences={board.linkPreferences} onError={board.setError}>
                  {shell}
                </LinkMenu>
              </TaskIdMenu>
            </ForkNavigation>
          </ToastDismiss>
        </ToastPublisher>
      </ReferenceTab>
    </ReferenceNavigation>
  );
}
