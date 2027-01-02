import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type Ref,
} from "react";

import type { FileSelection } from "../../../shared/files";
import type { Reference } from "../../../shared/task-references";
import { paneDataSchema, type ModTheme } from "../../../contract/mod/index";
import { codeDiffMod } from "../../mods/code-diff/manifest";
import { api } from "../api";
import { BrowserPane } from "../browser/BrowserPane";
import { SearchDialog } from "../board/SearchDialog";
import { EpicDetail } from "../board/EpicDetail";
import { TaskDetail, type TaskDetailCloseReason } from "../board/TaskDetail";
import { OpenLinkInPane } from "../board/LinkMenu";
import { OpenReferenceInPane } from "../board/open-reference";
import type { TaskFilePreview } from "../board/links";
import { adjacentPage, dialogOpen } from "../board/shortcuts";
import { errorMessage } from "../board/task-display";
import type { BoardState } from "../board/use-board";
import { fileSelectionKey, FilesPane } from "../files/FilesPane";
import { CodeDiffHost } from "../mods/CodeDiffHost";
import { focusFrame, ModHost } from "../mods/ModHost";
import type { ModsState } from "../mods/use-mods";
import {
  blankPane,
  browserContent,
  closePane,
  dragRatio,
  modTaskId,
  movePane,
  openAdjacentMod,
  positionPanes,
  positionSplits,
  readLayout,
  resizeSplit,
  rightPane,
  setPaneContent,
  setPaneData,
  showTask,
  splitPane,
  type Layout,
  type LayoutSetting,
  type PaneContent,
  type PositionedSplit,
  type SplitDirection,
} from "./layout";
import { PaneMenu } from "./PaneMenu";
import { PanePicker } from "./PanePicker";
import { TaskListPane } from "./TaskListPane";
import { usePaneDrag } from "./use-pane-drag";
import styles from "./Workspace.module.css";

export type WorkspaceHandle = {
  leaveWorkspace: () => void;
  closeWorkspace: () => void;
  closeFocusedPane: () => void;
  splitFocusedPane: (direction: SplitDirection) => void;
  focusSteppedPane: (step: -1 | 1) => void;
};

const codeDiffModId = codeDiffMod.manifest.id;

/**
 * Focus what the user works with in a pane: the mod's frame, the task's prompt or reply, or
 * the browser's page or address bar, the task list, or an empty pane's search field.
 */
function focusContent(pane: HTMLElement) {
  // The page may have been hidden until this commit. Measure so focus sees it shown.
  pane.getBoundingClientRect();
  const target = pane.querySelector<HTMLElement>(
    "iframe, textarea:not(:disabled), [data-pane-focus]",
  );
  if (target instanceof HTMLIFrameElement) focusFrame(target);
  else
    (target ?? pane.querySelector<HTMLElement>("[data-pane-handle]"))?.focus({
      preventScroll: true,
    });
}

export function Workspace({
  setting,
  active,
  board,
  mods,
  theme,
  onOpenTask,
  onOpenTaskInTab,
  onOpenProject,
  onOpenEpic,
  initialTaskId,
  onCloseWorkspace,
  onTerminalPaneChange,
  terminalTaskIds,
  onHideWorkspace,
  ref,
}: {
  /** Where the layout is saved. */
  setting: LayoutSetting;
  active: boolean;
  board: BoardState;
  mods: ModsState;
  theme: ModTheme;
  onOpenTask: (id: string) => void;
  /** Opens a task in a new workspace tab. Undefined until the saved tabs load. */
  onOpenTaskInTab?: ((id: string) => void) | undefined;
  onOpenProject: (id: string) => void;
  onOpenEpic: (id: string) => void;
  initialTaskId?: string;
  onCloseWorkspace: () => void;
  onTerminalPaneChange?: (taskId: string, open: boolean) => void;
  terminalTaskIds?: ReadonlySet<string> | undefined;
  onHideWorkspace?: () => void;
  ref: Ref<WorkspaceHandle>;
}) {
  const [layout, setLayout] = useState<Layout | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pickingTask, setPickingTask] = useState<string | null>(null);
  // The pane whose mod frame has focus. CSS cannot see focus inside a frame.
  const [framePane, setFramePane] = useState<string | null>(null);
  const currentLayout = useRef(layout);
  const root = useRef<HTMLElement>(null);
  const lastPane = useRef<string | null>(null);
  const focusPane = useRef<string | null>(null);
  const entered = useRef(false);
  const dirtyPanes = useRef(new Set<string>());
  const pendingSave = useRef(Promise.resolve());
  const pages = mods.pages.filter((page) => page.enabled);
  const canOpenDiff = pages.some((page) => page.bundled && page.manifest.id === codeDiffModId);
  const panes = layout ? positionPanes(layout) : [];
  const hasTerminal = panes.some(
    ({ content }) =>
      content?.kind === "mod" &&
      pages.some(({ manifest }) => manifest.id === content.id && manifest.terminal),
  );
  const canMove = panes.length > 1;
  const { preview, handlers: dragHandlers } = usePaneDrag(
    active,
    canMove,
    (paneId, targetId, edge) =>
      changeLayout((current) => movePane(current, paneId, targetId, edge)),
  );
  // Moving an iframe node in the DOM can reload the mod. Move only its visual bounds.
  const paneElements = panes
    .map((pane, order) => ({ ...pane, order }))
    .sort((a, b) => (a.paneId < b.paneId ? -1 : 1));

  useEffect(() => {
    let current = true;
    void api.call("settings.get", setting).then(
      ({ setting: saved }) => {
        if (!current) return;
        let restored = readLayout(saved?.value) ?? blankPane(window.crypto.randomUUID());
        if (initialTaskId) restored = showTask(restored, initialTaskId, window.crypto.randomUUID());
        currentLayout.current = restored;
        setLayout(restored);
      },
      (reason: unknown) => {
        if (current) setLoadError(errorMessage(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [loadAttempt, setting.key, initialTaskId]);

  useEffect(() => {
    if (!initialTaskId || !hasTerminal || !onTerminalPaneChange) return;
    onTerminalPaneChange(initialTaskId, true);
    return () => onTerminalPaneChange(initialTaskId, false);
  }, [initialTaskId, hasTerminal, onTerminalPaneChange]);

  function focus(paneId: string) {
    const pane = root.current?.querySelector<HTMLElement>(
      `[data-workspace-pane="${CSS.escape(paneId)}"]`,
    );
    if (!pane) return;
    lastPane.current = paneId;
    focusContent(pane);
  }

  // Task workspaces enter on their assigned task so Escape reaches the shell.
  // A workspace tab resumes the last pane used, or the first.
  useLayoutEffect(() => {
    if (!active) entered.current = false;
    if (!active || !layout) return;
    const assigned = entered.current
      ? undefined
      : panes.find(({ content }) => content?.kind === "task" && content.id === initialTaskId);
    const entry = entered.current ? null : (lastPane.current ?? panes[0]?.paneId);
    const paneId = assigned?.paneId ?? focusPane.current ?? entry;
    entered.current = true;
    focusPane.current = null;
    if (paneId && !dialogOpen()) {
      if (assigned) setFramePane(null);
      focus(paneId);
    }
  }, [active, layout]);

  // The shell's window regains focus when it leaves a frame.
  useEffect(() => {
    const leaveFrame = () => setFramePane(null);
    window.addEventListener("focus", leaveFrame);
    return () => window.removeEventListener("focus", leaveFrame);
  }, []);

  function save(value: Layout) {
    const write = pendingSave.current.then(async () => {
      await api.call("settings.update", { ...setting, value });
    });
    const settled = write.catch(() => {});
    pendingSave.current = settled;
    void write.then(
      () => {
        if (pendingSave.current === settled) setSaveError(null);
      },
      (reason: unknown) => {
        if (pendingSave.current === settled) setSaveError(errorMessage(reason));
      },
    );
    return write;
  }

  function showLayout(edit: (current: Layout) => Layout) {
    const current = currentLayout.current;
    if (!current) return false;
    const next = edit(current);
    if (next === current) return false;
    currentLayout.current = next;
    setLayout(next);
    return true;
  }

  function saveLayout() {
    if (currentLayout.current) save(currentLayout.current);
  }

  function changeLayout(edit: (current: Layout) => Layout) {
    if (showLayout(edit)) saveLayout();
  }

  function canDiscard(paneId: string) {
    return (
      !dirtyPanes.current.has(paneId) || window.confirm("Discard unsaved changes in this pane?")
    );
  }

  function choose(paneId: string, content: PaneContent | null) {
    if (!canDiscard(paneId)) return;
    focusPane.current = paneId;
    changeLayout((current) => setPaneContent(current, paneId, content));
  }

  function split(paneId: string, direction: SplitDirection, content: PaneContent | null = null) {
    if (!currentLayout.current) return;
    const id = window.crypto.randomUUID();
    lastPane.current = focusPane.current = id;
    changeLayout((current) => splitPane(current, paneId, direction, id, content));
  }

  function openDiff(paneId: string, taskId: string) {
    const existing = rightPane(
      panes,
      paneId,
      ({ content, openedFrom }) =>
        !openedFrom &&
        content?.kind === "mod" &&
        content.id === codeDiffModId &&
        modTaskId(content, initialTaskId) === taskId,
    );
    if (existing) focus(existing.paneId);
    else split(paneId, "row", { kind: "mod", id: codeDiffModId, taskId });
  }

  /** Shows a page beside a pane, or focuses the pane already showing it. */
  function openBrowserPane(paneId: string, url: string) {
    const current = currentLayout.current;
    if (!current) return;
    const existing = positionPanes(current).find(
      ({ content }) => content?.kind === "browser" && content.url === url,
    );
    if (existing) focus(existing.paneId);
    else split(paneId, "row", browserContent(url));
  }

  /** Shows a task or epic beside a pane, or focuses the pane already showing it. */
  function openReferencePane(paneId: string, { kind, id }: Reference) {
    const current = currentLayout.current;
    if (!current) return;
    const existing = positionPanes(current).find(
      ({ content }) => content?.kind === kind && content.id === id,
    );
    if (existing) focus(existing.paneId);
    else split(paneId, "row", { kind, id });
  }

  function openFilePreview(paneId: string, taskId: string, preview: TaskFilePreview) {
    const current = currentLayout.current;
    if (!current) return;
    const currentPanes = positionPanes(current);
    const source = currentPanes.find((pane) => pane.paneId === paneId)?.content;
    if (source?.kind !== "task" || source.id !== taskId) return;
    if (preview.kind === "browser") {
      openBrowserPane(paneId, preview.url);
      return;
    }
    const { selection } = preview;
    const next = { kind: "files", taskId, selection } as const;
    const existing = currentPanes.find(
      ({ content }) => content?.kind === "files" && (content.taskId ?? initialTaskId) === taskId,
    );
    if (!existing) split(paneId, "row", next);
    else if (
      existing.content?.kind === "files" &&
      fileSelectionKey(existing.content.selection) === fileSelectionKey(selection)
    )
      focus(existing.paneId);
    else choose(existing.paneId, next);
  }

  function openModPane(paneId: string, modId: string, data: string) {
    if (!pages.some(({ manifest }) => manifest.id === modId))
      throw new Error("Enable the destination mod in Settings → Mods first.");
    const newId = window.crypto.randomUUID();
    changeLayout((current) => openAdjacentMod(current, paneId, modId, data, newId));
  }

  async function savePaneData(paneId: string, data: string) {
    const parsed = paneDataSchema.safeParse(data);
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid pane data.");
    showLayout((current) => setPaneData(current, paneId, parsed.data));
    // Save even when nothing changed, so a retry after a failed write reaches the database.
    if (currentLayout.current) await save(currentLayout.current);
  }

  function close(paneId: string) {
    const content = panes.find((pane) => pane.paneId === paneId)?.content;
    if (content?.kind === "task" && content.id === initialTaskId) {
      leaveWorkspace();
      return;
    }
    if (panes.length === 1) {
      closeWorkspace();
      return;
    }
    if (!layout || !canDiscard(paneId)) return;
    const index = panes.findIndex((pane) => pane.paneId === paneId);
    lastPane.current = focusPane.current = (panes[index + 1] ?? panes[index - 1])?.paneId ?? paneId;
    changeLayout((current) => closePane(current, paneId));
  }

  /** The focused pane, or the last one used when focus is elsewhere. */
  function currentPane() {
    if (!active) return undefined;
    if (framePane) return framePane;
    const focused = document.activeElement?.closest<HTMLElement>("[data-workspace-pane]");
    return focused?.dataset["workspacePane"] ?? lastPane.current ?? panes[0]?.paneId;
  }

  function hasTaskShortcutFocus(paneId: string) {
    const focused = document.activeElement;
    // Clicking non-focusable content can leave focus on the body. Use the pane last used.
    if (focused !== document.body && !root.current?.contains(focused)) return false;
    return currentPane() === paneId;
  }

  function closeWorkspace() {
    if (!dirtyPanes.current.size || window.confirm("Discard unsaved changes in this workspace?"))
      onCloseWorkspace();
  }

  /**
   * Closing unloads mods and ends their shells, so a workspace with a terminal only hides,
   * unless its task is done: a finished task doesn't keep shells or pages running.
   */
  function leaveWorkspace() {
    const done = board.tasks.find((task) => task.id === initialTaskId)?.status === "done";
    if (hasTerminal && !done) onHideWorkspace?.();
    else closeWorkspace();
  }

  // Deletion ends the workspace even when it is shown. A done task's workspace ends its
  // shells and pages whenever it is out of view, however it was left, once its changes are
  // safe to discard.
  const taskStatus = board.tasks.find((task) => task.id === initialTaskId)?.status;
  useEffect(() => {
    if (!initialTaskId) return;
    if (!taskStatus || (!active && taskStatus === "done" && !dirtyPanes.current.size))
      onCloseWorkspace();
  }, [active, initialTaskId, taskStatus]);

  useImperativeHandle(ref, () => ({
    leaveWorkspace,
    closeWorkspace,
    closeFocusedPane() {
      const paneId = currentPane();
      if (paneId) close(paneId);
    },
    splitFocusedPane(direction) {
      const paneId = currentPane();
      if (paneId) split(paneId, direction);
    },
    focusSteppedPane(step) {
      const paneId = currentPane();
      const ids = panes.map((pane) => pane.paneId);
      if (paneId) focus(adjacentPage(ids, paneId, step));
    },
  }));

  return (
    <section ref={root} className={styles.workspace} hidden={!active} aria-label="Workspace">
      {loadError ? (
        <div className={styles.notice} role="alert">
          <span>Could not load the layout. {loadError}</span>
          <button
            type="button"
            onClick={() => {
              setLoadError(null);
              setLoadAttempt((attempt) => attempt + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : (
        !layout && (
          <p className={styles.status} role="status">
            Opening Workspace…
          </p>
        )
      )}
      {saveError && layout && (
        <div className={styles.notice} role="alert">
          <span>Could not save the layout. {saveError}</span>
          <button type="button" onClick={() => save(layout)}>
            Retry
          </button>
        </div>
      )}
      <div
        className={styles.layout}
        data-in-frame={framePane ? "" : undefined}
        data-can-move={canMove ? "" : undefined}
        data-pane-pressed={preview ? "" : undefined}
        {...dragHandlers}
      >
        {paneElements.map(({ paneId, content, paneData, x, y, width, height, order }) => {
          const page =
            content?.kind === "mod"
              ? pages.find((item) => item.manifest.id === content.id)
              : undefined;
          const pageTaskId = modTaskId(content, initialTaskId);
          const modTask = board.tasks.find((item) => item.id === pageTaskId);
          const Host = page?.bundled && page.manifest.id === codeDiffModId ? CodeDiffHost : ModHost;
          const task =
            content?.kind === "task"
              ? board.tasks.find((item) => item.id === content.id)
              : undefined;
          const epic =
            content?.kind === "epic"
              ? board.epics.find((item) => item.id === content.id)
              : undefined;
          const assignedTask = content?.kind === "task" && content.id === initialTaskId;
          return (
            <div
              key={paneId}
              data-workspace-pane={paneId}
              data-focused={framePane === paneId ? "" : undefined}
              data-dragging={preview?.moved && preview.paneId === paneId ? "" : undefined}
              className={styles.pane}
              style={
                {
                  left: `${x}%`,
                  top: `${y}%`,
                  width: `${width}%`,
                  height: `${height}%`,
                  "--pane-order": order,
                } as CSSProperties
              }
              onFocusCapture={() => {
                lastPane.current = paneId;
              }}
              onPointerDownCapture={() => {
                lastPane.current = paneId;
              }}
            >
              <PaneMenu
                content={content}
                taskTitle={task?.title}
                epicTitle={epic?.title}
                assignedTask={assignedTask}
                onlyPane={panes.length === 1}
                entries={mods.paneEntries}
                onChoose={(next) => choose(paneId, next)}
                onPickTask={() => setPickingTask(paneId)}
                onSplit={(direction) => split(paneId, direction)}
                onClose={() => close(paneId)}
              />
              <div className={styles.panel}>
                <OpenReferenceInPane value={(reference) => openReferencePane(paneId, reference)}>
                  <OpenLinkInPane value={(url) => openBrowserPane(paneId, url)}>
                    {!content && (
                      <PanePicker
                        entries={mods.paneEntries}
                        onlyPane={panes.length === 1}
                        onChoose={(next) => choose(paneId, next)}
                        onPickTask={() => setPickingTask(paneId)}
                        onClose={() => close(paneId)}
                      />
                    )}
                    {page && (
                      <Host
                        key={`${page.manifest.id}:${pageTaskId ?? ""}`}
                        page={page}
                        projectId={modTask?.projectId}
                        taskId={pageTaskId}
                        taskStatus={modTask?.status}
                        sdk={mods.sdk}
                        active={active}
                        embedded
                        paneId={paneId}
                        theme={theme}
                        onOpenTask={onOpenTask}
                        paneData={paneData}
                        onOpenPane={(modId, data) => openModPane(paneId, modId, data)}
                        onSavePane={(data) => savePaneData(paneId, data)}
                        onFocus={() => {
                          lastPane.current = paneId;
                          setFramePane(paneId);
                        }}
                      />
                    )}
                    {task && (
                      <WorkspaceTask
                        key={task.id}
                        task={task}
                        active={active}
                        hasShortcutFocus={() => hasTaskShortcutFocus(paneId)}
                        board={board}
                        confirmArchiveWorkspace={
                          assignedTask
                            ? () =>
                                ![...dirtyPanes.current].some((id) => id !== paneId) ||
                                window.confirm(
                                  "Discard unsaved changes in the other workspace panes?",
                                )
                            : undefined
                        }
                        onClose={(reason) => {
                          if (initialTaskId && reason === "saved") {
                            // The save succeeded, but React may not have reported the pane clean yet.
                            dirtyPanes.current.delete(paneId);
                            leaveWorkspace();
                            return;
                          }
                          if (initialTaskId && reason === "done") {
                            closeWorkspace();
                            return;
                          }
                          // A saved task stays in the tab that shows it.
                          if (reason === "saved") return;
                          // The task's disappearance closes its workspace after archiving.
                          if (assignedTask) return;
                          changeLayout((current) => {
                            const shown = positionPanes(current).find(
                              (pane) => pane.paneId === paneId,
                            )?.content;
                            if (shown?.kind !== "task" || shown.id !== task.id) return current;
                            focusPane.current = paneId;
                            return setPaneContent(current, paneId, null);
                          });
                        }}
                        onOpenProject={() => onOpenProject(task.projectId)}
                        onOpenEpic={onOpenEpic}
                        onOpenFile={(preview) => openFilePreview(paneId, task.id, preview)}
                        onOpenInTab={
                          // A tab that shows only this task is already what the button would open.
                          onOpenTaskInTab && (initialTaskId || panes.length > 1)
                            ? () => onOpenTaskInTab(task.id)
                            : undefined
                        }
                        onOpenDiff={canOpenDiff ? () => openDiff(paneId, task.id) : undefined}
                        dirtyPanes={dirtyPanes.current}
                        paneId={paneId}
                      />
                    )}
                    {epic && (
                      <WorkspaceEpic
                        key={epic.id}
                        epic={epic}
                        board={board}
                        terminalTaskIds={terminalTaskIds}
                        onClose={() => choose(paneId, null)}
                        onOpenProject={() => onOpenProject(epic.projectId)}
                        onSelectTask={onOpenTask}
                        dirtyPanes={dirtyPanes.current}
                        paneId={paneId}
                      />
                    )}
                    {content?.kind === "files" && (
                      <FilesPane
                        taskId={content.taskId ?? initialTaskId}
                        projectId={content.projectId}
                        projects={board.projects}
                        selection={content.selection}
                        onProject={(id) =>
                          choose(paneId, id ? { kind: "files", projectId: id } : { kind: "files" })
                        }
                        onSelect={(selection: FileSelection) => {
                          if (fileSelectionKey(selection) !== fileSelectionKey(content.selection))
                            choose(paneId, { ...content, selection });
                        }}
                        onDirtyChange={(dirty) => {
                          if (dirty) dirtyPanes.current.add(paneId);
                          else dirtyPanes.current.delete(paneId);
                        }}
                      />
                    )}
                    {content?.kind === "browser" && (
                      <BrowserPane
                        url={content.url}
                        active={active}
                        covered={Boolean(preview)}
                        onNavigate={(url) =>
                          changeLayout((current) => {
                            const shown = positionPanes(current).find(
                              (pane) => pane.paneId === paneId,
                            )?.content;
                            const next = browserContent(url);
                            return shown?.kind === "browser" && shown.url !== next.url
                              ? setPaneContent(current, paneId, next)
                              : current;
                          })
                        }
                        onFocus={() => {
                          lastPane.current = paneId;
                          setFramePane(paneId);
                        }}
                      />
                    )}
                    {content?.kind === "task-list" && (
                      <TaskListPane
                        board={board}
                        terminalTaskIds={terminalTaskIds}
                        onOpenTask={onOpenTask}
                        onOpenEpic={onOpenEpic}
                      />
                    )}
                    {((content?.kind === "task" && !task) ||
                      (content?.kind === "epic" && !epic) ||
                      (content?.kind === "mod" && !page)) && (
                      <p className={styles.status} role="status">
                        {content.kind === "task"
                          ? "This task is unavailable. Choose another task or mod."
                          : content.kind === "epic"
                            ? "This epic is unavailable on this device."
                            : mods.loading
                              ? "Loading mods…"
                              : "This mod is unavailable. Enable it in Settings → Mods or choose another."}
                      </p>
                    )}
                  </OpenLinkInPane>
                </OpenReferenceInPane>
              </div>
              {preview?.drop?.paneId === paneId && (
                <div className={styles.dropIndicator} data-edge={preview.drop.edge} aria-hidden />
              )}
            </div>
          );
        })}
        {layout &&
          positionSplits(layout).map((split) => (
            <Divider
              key={split.path.join(".")}
              split={split}
              onResize={(ratio) => showLayout((current) => resizeSplit(current, split.path, ratio))}
              onResized={saveLayout}
            />
          ))}
      </div>
      {active && pickingTask && (
        <SearchDialog
          tasks={board.tasks}
          projects={board.projects}
          showProjects
          agent={board.searchAgent}
          onClose={() => setPickingTask(null)}
          onSelect={(reference) => {
            setPickingTask(null);
            choose(pickingTask, reference);
          }}
        />
      )}
    </section>
  );
}

/** The border between a split's two sides. Dragging resizes the panes touching it, then saves. */
function Divider({
  split: { split, ratio, before, after, x, y, width, height },
  onResize,
  onResized,
}: {
  split: PositionedSplit;
  onResize: (ratio: number) => void;
  onResized: () => void;
}) {
  const drag = useRef<{
    start: number;
    from: Pick<PositionedSplit, "ratio" | "before" | "after">;
    size: number;
    moved: boolean;
  } | null>(null);
  const row = split === "row";
  return (
    <div
      role="separator"
      aria-orientation={row ? "vertical" : "horizontal"}
      className={styles.divider}
      data-split={split}
      style={
        row
          ? { left: `${x + width * ratio}%`, top: `${y}%`, height: `${height}%` }
          : { left: `${x}%`, top: `${y + height * ratio}%`, width: `${width}%` }
      }
      // Keep focus in the pane the user was working in.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        const layout = event.currentTarget.parentElement;
        if (event.button !== 0 || !layout) return;
        // Capture keeps the drag going outside the border; CSS keeps mod frames out of its way.
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          start: row ? event.clientX : event.clientY,
          from: { ratio, before, after },
          size: (row ? layout.clientWidth * width : layout.clientHeight * height) / 100,
          moved: false,
        };
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current) return;
        const delta = (row ? event.clientX : event.clientY) - current.start;
        if (!delta && !current.moved) return;
        current.moved = true;
        onResize(dragRatio(current.from, delta, current.size));
      }}
      onLostPointerCapture={() => {
        if (drag.current?.moved) onResized();
        drag.current = null;
      }}
    />
  );
}

function WorkspaceEpic({
  dirtyPanes,
  paneId,
  ...props
}: Omit<ComponentProps<typeof EpicDetail>, "onDirtyChange"> & {
  dirtyPanes: Set<string>;
  paneId: string;
}) {
  const onDirtyChange = useCallback(
    (dirty: boolean) => {
      if (dirty) dirtyPanes.add(paneId);
      else dirtyPanes.delete(paneId);
    },
    [dirtyPanes, paneId],
  );

  return <EpicDetail {...props} onDirtyChange={onDirtyChange} />;
}

function WorkspaceTask({
  task,
  active,
  hasShortcutFocus,
  board,
  onClose,
  confirmArchiveWorkspace,
  onOpenProject,
  onOpenEpic,
  onOpenDiff,
  onOpenFile,
  onOpenInTab,
  dirtyPanes,
  paneId,
}: {
  task: BoardState["tasks"][number];
  active: boolean;
  hasShortcutFocus: () => boolean;
  board: BoardState;
  onClose: (reason: TaskDetailCloseReason) => void;
  confirmArchiveWorkspace?: (() => boolean) | undefined;
  onOpenProject: () => void;
  onOpenEpic: (id: string) => void;
  onOpenDiff?: (() => void) | undefined;
  onOpenFile: (preview: TaskFilePreview) => void;
  onOpenInTab: (() => void) | undefined;
  dirtyPanes: Set<string>;
  paneId: string;
}) {
  const onDirtyChange = useCallback(
    (dirty: boolean) => {
      if (dirty) dirtyPanes.add(paneId);
      else dirtyPanes.delete(paneId);
    },
    [dirtyPanes, paneId],
  );

  return (
    <TaskDetail
      task={task}
      project={board.projects.find((item) => item.id === task.projectId)}
      board={board}
      active={active}
      hasShortcutFocus={hasShortcutFocus}
      onClose={onClose}
      confirmArchiveWorkspace={confirmArchiveWorkspace}
      onOpenProject={onOpenProject}
      onOpenEpic={onOpenEpic}
      onOpenDiff={onOpenDiff}
      onOpenFile={onOpenFile}
      onOpenInTab={onOpenInTab}
      onDirtyChange={onDirtyChange}
    />
  );
}
