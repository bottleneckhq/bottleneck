import { BOARD_COLUMN_IDS, type Epic, type Task } from "#schema";
import type * as ReactModule from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { App } from "./App";
import { Board } from "./board/Board";
import { JournalPane } from "./board/JournalPane";
import { SearchDialog } from "./board/SearchDialog";
import { ProjectDetail } from "./board/ProjectDetail";
import { StatusCounter } from "./board/StatusCounter";
import type { ReferenceNavigation } from "./board/open-reference";
import type { AgentCatalog } from "./board/agent-catalog";
import type * as CatalogModule from "./board/agent-catalog";
import { standardLayout } from "../../shared/board-layout";
import type * as TabsModule from "./workspace/use-workspace-tabs";
import { UsageDialog } from "./usage/UsageDialog";
import { Workspace } from "./workspace/Workspace";
import { ToastHost } from "./toasts/ToastHost";
import type { Toast } from "./toasts/use-toasts";

const mocks = vi.hoisted(() => ({
  modal: null as string | null,
  board: {
    defaults: { provider: "codex", model: "deep", effortLevel: "high" },
    visibility: { disabledProviders: [], disabledModels: { codex: ["hidden"] } },
    tasks: [] as Task[],
    waitingFor: new Map<string, Task[]>(),
    epics: [] as Epic[],
    projects: [] as object[],
    projectGroups: [],
    busy: false,
    loading: false,
    journalEnabled: false,
    saveDefaults: vi.fn().mockResolvedValue(undefined),
    setError: vi.fn(),
    layout: null as unknown,
    layoutFor: () => mocks.board.layout,
    workflowOf: () => "",
    workflows: [],
    assignments: { groups: {}, projects: {} },
    projectWorkflows: {},
    problem: null,
    moveTask: vi.fn(),
  },
  loadCatalog: vi.fn(),
  apiCall: vi.fn(),
  markTaskRead: vi.fn(),
  setState: vi.fn(),
  view: "board",
  taskWorkspaces: [] as object[],
  pages: [] as object[],
  workspace: { splitFocusedPane: vi.fn(), focusSteppedPane: vi.fn(), scrollIntoView: vi.fn() },
  tabs: {
    tabs: [
      { id: "first", number: 1 },
      { id: "third", number: 3, name: "Release" },
    ],
    add: vi.fn(() => "new"),
    addWithLayout: vi.fn(),
    remove: vi.fn(),
  },
}));
vi.mock("./api", () => ({ api: { call: mocks.apiCall } }));
vi.mock("./board/use-board", () => ({ useBoard: () => mocks.board }));
vi.mock("./board/use-inbox", () => ({ useInbox: () => ({ markTaskRead: mocks.markTaskRead }) }));
vi.mock("./agent/use-conversation", () => ({ useConversation: () => ({ unread: false }) }));
vi.mock("./theme/use-theme", () => ({ useTheme: () => ({ themeId: "default" }) }));
vi.mock("./toasts/use-toast-duration", () => ({
  useToastDuration: () => ({ seconds: 12 }),
}));
vi.mock("./toasts/use-toast-preferences", () => ({
  useToastPreferences: () => ({ shows: () => true }),
}));
vi.mock("./mods/use-mods", () => ({ useMods: () => ({ pages: mocks.pages }) }));
vi.mock("./workspace/use-workspace-tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof TabsModule>()),
  useWorkspaceTabs: () => mocks.tabs,
}));
vi.mock("./board/agent-catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof CatalogModule>()),
  loadCatalog: mocks.loadCatalog,
}));
// Capture the real App keyboard handler with the existing hook-test approach.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: (initial: unknown) => [
    initial === "board"
      ? mocks.view
      : initial === null
        ? mocks.modal
        : Array.isArray(initial) && mocks.taskWorkspaces.length
          ? mocks.taskWorkspaces
          : initial,
    mocks.setState,
  ],
  useEffect: (effect: () => void) => effect(),
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
  useRef: () => ({ current: mocks.workspace }),
}));

const catalog: AgentCatalog = {
  provider: "codex",
  models: [
    {
      id: "deep",
      label: "Deep",
      isDefault: true,
      supportedEfforts: ["low", "high", "max"],
      defaultEffort: "high",
    },
    { id: "hidden", label: "Hidden", isDefault: false, supportedEfforts: [], defaultEffort: null },
    {
      id: "fast",
      label: "Fast",
      isDefault: false,
      supportedEfforts: ["low"],
      defaultEffort: "low",
    },
    {
      id: "balanced",
      label: "Balanced",
      isDefault: false,
      supportedEfforts: ["high"],
      defaultEffort: "high",
    },
  ],
};
let handler: (event: KeyboardEvent) => void;
let dialog: object | null;
class Element {
  isContentEditable = false;
  closest() {
    return {};
  }
}

beforeEach(() => {
  mocks.board.layout = standardLayout;
  vi.clearAllMocks();
  mocks.view = "board";
  mocks.taskWorkspaces = [];
  mocks.board.projects = [];
  mocks.modal = null;
  mocks.pages = [];
  mocks.board.busy = false;
  mocks.board.loading = false;
  mocks.board.tasks = [];
  mocks.board.waitingFor = new Map();
  mocks.board.epics = [];
  mocks.board.journalEnabled = false;
  mocks.loadCatalog.mockResolvedValue(catalog);
  mocks.apiCall.mockResolvedValue({ setting: null });
  dialog = null;
  vi.stubGlobal("HTMLElement", Element);
  vi.stubGlobal("document", { querySelector: () => dialog });
  vi.stubGlobal("window", {
    bottleneck: {},
    addEventListener: (type: string, listener: typeof handler) => {
      if (type === "keydown") handler = listener;
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

async function press(overrides: Partial<KeyboardEvent> = {}) {
  App();
  const event = {
    key: "m",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    target: null,
    preventDefault: vi.fn(),
    ...overrides,
  };
  handler(event as unknown as KeyboardEvent);
  await Promise.resolve();
  await Promise.resolve();
  return event;
}

it("M loads the current provider catalog and saves the next visible model", async () => {
  const event = await press();
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(mocks.loadCatalog).toHaveBeenCalledWith("codex");
  expect(mocks.board.saveDefaults).toHaveBeenCalledWith({
    provider: "codex",
    model: "fast",
    effortLevel: "low",
  });
});

it.each([
  ["A", { provider: "claude" }],
  ["M", { model: "balanced" }],
  ["E", { effortLevel: "low" }],
])("cycles backward on Shift+%s", async (key, selection) => {
  const event = await press({ key, shiftKey: true });
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(mocks.board.saveDefaults).toHaveBeenCalledWith(expect.objectContaining(selection));
});

it.each([
  { target: new Element() },
  { key: "M", shiftKey: true, target: new Element() },
  { metaKey: true },
  { ctrlKey: true },
  { altKey: true },
  { isComposing: true },
  { defaultPrevented: true },
])("leaves typing and modified or handled keys alone: %o", async (overrides) => {
  await press(overrides as Partial<KeyboardEvent>);
  expect(mocks.loadCatalog).not.toHaveBeenCalled();
  expect(mocks.board.saveDefaults).not.toHaveBeenCalled();
});

it.each(["busy", "loading", "dialog"])("does not change models while %s", async (state) => {
  if (state === "dialog") dialog = {};
  else mocks.board[state as "busy" | "loading"] = true;
  await press();
  expect(mocks.loadCatalog).not.toHaveBeenCalled();
});

it("reports discovery failures without changing the selection", async () => {
  mocks.loadCatalog.mockRejectedValueOnce(new Error("CLI unavailable"));
  await press();
  expect(mocks.board.saveDefaults).not.toHaveBeenCalled();
  expect(mocks.board.setError).toHaveBeenCalledWith("CLI unavailable");
});

it.each([
  [{ key: "d", metaKey: true }, "row"],
  [{ key: "D", ctrlKey: true, shiftKey: true }, "column"],
])("splits the focused Workspace pane for %o", async (keys, direction) => {
  mocks.view = "first";
  const event = await press(keys);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(mocks.workspace.splitFocusedPane).toHaveBeenCalledExactlyOnceWith(direction);
});

it.each([
  { key: "b", metaKey: true },
  { key: "b", ctrlKey: true, target: new Element() as unknown as HTMLElement },
])("toggles Bot with %o", async (keys) => {
  const event = await press(keys);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  const toggles = mocks.setState.mock.calls.flat().filter((value) => typeof value === "function");
  expect(toggles).toHaveLength(1);
  expect(toggles[0](false)).toBe(true);
  expect(toggles[0](true)).toBe(false);
});

it("does not toggle Bot on held keys, the rebuild shortcut, or over a dialog", async () => {
  const shortcut = { key: "b", metaKey: true };
  const repeat = await press({ ...shortcut, repeat: true });
  expect(repeat.preventDefault).toHaveBeenCalledOnce();
  const rebuild = await press({ ...shortcut, key: "B", shiftKey: true });
  expect(rebuild.preventDefault).not.toHaveBeenCalled();
  dialog = {};
  const blocked = await press(shortcut);
  expect(blocked.preventDefault).not.toHaveBeenCalled();
  expect(mocks.setState).not.toHaveBeenCalledWith(expect.any(Function));
});

it.each([
  ["K", "search"],
  ["N", "task"],
  ["P", "project"],
])("leaves Shift+Cmd/Ctrl+%s alone", async (key, modal) => {
  for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
    const event = await press({ key, shiftKey: true, ...modifier });
    expect(event.preventDefault).not.toHaveBeenCalled();
  }
  expect(mocks.setState).not.toHaveBeenCalledWith(modal);
});

it("opens the journal note with Cmd/Ctrl+J from any page, but not over a dialog", async () => {
  mocks.board.journalEnabled = true;
  const event = await press({ key: "j", metaKey: true });
  expect(event.preventDefault).toHaveBeenCalledOnce();
  mocks.view = "first";
  await press({ key: "j", ctrlKey: true, target: new Element() as unknown as HTMLElement });
  expect(mocks.setState.mock.calls.filter(([value]) => value === "journal")).toHaveLength(2);

  mocks.setState.mockClear();
  await press({ key: "j" });
  dialog = {};
  await press({ key: "j", metaKey: true });
  expect(mocks.setState).not.toHaveBeenCalledWith("journal");
});

it("shows usage details with Cmd/Ctrl+U from any page, but not over a dialog", async () => {
  const event = await press({ key: "u", metaKey: true });
  expect(event.preventDefault).toHaveBeenCalledOnce();
  mocks.view = "first";
  await press({ key: "u", ctrlKey: true, target: new Element() as unknown as HTMLElement });
  expect(mocks.setState.mock.calls.filter(([value]) => value === "usage")).toHaveLength(2);

  mocks.setState.mockClear();
  await press({ key: "u" });
  await press({ key: "U", metaKey: true, shiftKey: true });
  dialog = {};
  await press({ key: "u", metaKey: true });
  expect(mocks.setState).not.toHaveBeenCalledWith("usage");
});

/** What App set besides null, which it sets on every render here. */
const shown = () => mocks.setState.mock.calls.flat().filter((value) => value !== null);

it("opens the journal when Cmd/Ctrl+J is pressed in its dialog, without adding a tab", async () => {
  mocks.pages = [modPage("bottleneck.notes", "Notes")];
  mocks.modal = "journal";
  dialog = {};
  await press({ key: "j", metaKey: true, repeat: true });
  await press({ key: "j" });
  expect(shown()).toEqual([]);

  mocks.view = "first";
  const target = new Element() as unknown as HTMLElement;
  const event = await press({ key: "j", metaKey: true, target });
  expect(event.preventDefault).toHaveBeenCalledOnce();
  // It remembers the page to go back to.
  expect(shown()).toEqual(["first", "journal"]);
  expect(mocks.tabs.add).not.toHaveBeenCalled();

  // Over the open journal, it keeps the first page to go back to.
  mocks.setState.mockClear();
  mocks.view = "journal";
  await press({ key: "j", metaKey: true });
  expect(shown()).toEqual([]);
});

it("explains why the journal can't open while Notes is off", async () => {
  mocks.modal = "journal";
  await press({ key: "j", metaKey: true });
  expect(mocks.board.setError).toHaveBeenCalledWith(expect.stringContaining("Turn on Notes"));
  expect(mocks.setState).not.toHaveBeenCalledWith("journal");
});

it("shows the journal until Escape closes it or the user goes elsewhere", async () => {
  mocks.pages = [modPage("bottleneck.notes", "Notes")];
  expect(find(App(), JournalPane)).toBeUndefined();
  mocks.view = "journal";
  expect(find(App(), JournalPane)).toBeDefined();

  await press({ key: "Escape", repeat: true });
  dialog = {};
  await press({ key: "Escape" });
  expect(shown()).toEqual([]);
  dialog = null;
  await press({ key: "Escape" });
  // Back to the page it was opened from.
  expect(shown()).toEqual([""]);
  await press({ key: "1", code: "Digit1", metaKey: true });
  expect(mocks.setState).toHaveBeenCalledWith("board");
});

it("leaves Cmd/Ctrl+J alone while the experimental journal is off", async () => {
  const event = await press({ key: "j", metaKey: true });
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(mocks.setState).not.toHaveBeenCalledWith("journal");
});

it("splits only in Workspace, without a dialog, and once per press", async () => {
  await press({ key: "d", metaKey: true });
  mocks.view = "first";
  await press({ key: "d" });
  await press({ key: "d", metaKey: true, repeat: true });
  dialog = {};
  await press({ key: "d", metaKey: true });
  expect(mocks.workspace.splitFocusedPane).not.toHaveBeenCalled();
});

it("cycles Workspace panes with brackets, leaving Shift to pages", async () => {
  await press({ key: "]", code: "BracketRight", metaKey: true });
  expect(mocks.workspace.focusSteppedPane).not.toHaveBeenCalled();
  mocks.view = "first";
  await press({ key: "]", code: "BracketRight", metaKey: true });
  await press({ key: "[", code: "BracketLeft", ctrlKey: true });
  await press({ key: "}", code: "BracketRight", metaKey: true, shiftKey: true });
  expect(mocks.workspace.focusSteppedPane.mock.calls).toEqual([[1], [-1]]);
});

type Node = { type?: unknown; props?: { children?: unknown } };

function find(node: unknown, type: unknown): Node | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = find(child, type);
      if (match) return match;
    }
    return undefined;
  }
  const element = node as Node | null | undefined;
  if (element && element.type === type) return element;
  return element?.props ? find(element.props.children, type) : undefined;
}

function text(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  const element = node as Node | null | undefined;
  return element?.props ? text(element.props.children) : "";
}

const modPage = (id: string, title: string) => ({
  manifest: { id, page: { title } },
  bundled: true,
  inNewPanes: true,
  enabled: true,
});

it("lists the board, each workspace, and New workspace in the navbar, but no mods", () => {
  mocks.pages = [modPage("bottleneck.terminal", "Terminal"), modPage("personal.notes", "Notes")];
  const nav = find(App(), "nav");
  const [board, tabs, add] = [nav?.props?.children].flat() as Node[];
  expect(text(board).trim()).toBe("");
  expect(board?.props).toHaveProperty("aria-label", "Board");
  expect([tabs?.props?.children].flat().map(text)).toEqual(["Workspace 1", "Release"]);
  expect(text(add).trim()).toBe("");
  expect(add?.props).toHaveProperty("title", "New workspace (⌘T)");
});

it("opens one workspace per Cmd/Ctrl+T press, from the board or a workspace", async () => {
  const event = await press({ key: "t", metaKey: true });
  expect(event.preventDefault).toHaveBeenCalledOnce();
  mocks.view = "first";
  await press({ key: "t", ctrlKey: true });
  expect(mocks.tabs.add).toHaveBeenCalledTimes(2);

  await press({ key: "t", metaKey: true, repeat: true });
  await press({ key: "T", metaKey: true, shiftKey: true });
  await press({ key: "t" });
  dialog = {};
  await press({ key: "t", metaKey: true });
  expect(mocks.tabs.add).toHaveBeenCalledTimes(2);
});

const moveCards = () =>
  (find(App(), Board)?.props as ReactModule.ComponentProps<typeof Board>).onMove;
const card = (id: string, status: Task["status"] = "draft") =>
  ({ id, title: `Task ${id}`, status, needsInputReason: null }) as Task;
const publishedToasts = () =>
  mocks.setState.mock.calls.flatMap(([update]) =>
    typeof update === "function" ? ((update({ toasts: [] })?.toasts ?? []) as Toast[]) : [],
  );

it("uses the saved toast duration in the notification stack", () => {
  expect(find(App(), ToastHost)?.props).toHaveProperty("durationMs", 12_000);
});

it("opens a search result in the same task workspace as its board card", () => {
  const task = card("found");
  mocks.board.tasks = [task];
  mocks.modal = "search";
  const search = find(App(), SearchDialog)?.props as ReactModule.ComponentProps<
    typeof SearchDialog
  >;
  mocks.setState.mockClear();
  search.onSelect({ kind: "task", id: task.id });
  const [registerWorkspace, view] = shown();
  expect(view).toBe("workspace:found");
  const workspaces = registerWorkspace([]);
  expect(workspaces).toEqual([{ id: view, taskId: task.id, trail: ["board"] }]);
  expect(registerWorkspace(workspaces)).toEqual(workspaces);

  const board = find(App(), Board)?.props as ReactModule.ComponentProps<typeof Board>;
  mocks.setState.mockClear();
  mocks.markTaskRead.mockClear();
  board.onSelect(task.id);
  const [registerFromBoard, boardView] = shown();
  expect(boardView).toBe(view);
  expect(registerFromBoard(workspaces)).toEqual(workspaces);
  expect(mocks.markTaskRead).toHaveBeenCalledExactlyOnceWith(task.id);
});

it("opens an epic search result on its detail page", () => {
  const epic = { id: "release", title: "Release" } as Epic;
  mocks.board.epics = [epic];
  mocks.modal = "search";
  mocks.view = "first";
  const search = find(App(), SearchDialog)?.props as ReactModule.ComponentProps<
    typeof SearchDialog
  >;
  expect(search.epics).toEqual([epic]);
  mocks.setState.mockClear();
  search.onSelect({ kind: "epic", id: epic.id });
  expect(mocks.setState.mock.calls).toEqual([[null], [epic.id], ["board"]]);
});

it.each([
  ["task", "Task found"],
  ["epic", "Release"],
] as const)("opens a %s search result in a new workspace tab", async (kind, title) => {
  mocks.board.tasks = [card("found")];
  mocks.board.epics = [{ id: "release", title: "Release" } as Epic];
  const id = kind === "task" ? "found" : "release";
  mocks.modal = "search";
  vi.stubGlobal("window", { ...window, crypto: { randomUUID: () => "pane" } });
  const search = find(App(), SearchDialog)?.props as ReactModule.ComponentProps<
    typeof SearchDialog
  >;
  mocks.setState.mockClear();
  mocks.tabs.addWithLayout.mockResolvedValueOnce("new");
  search.onSelectInTab?.({ kind, id });
  await vi.waitFor(() => expect(mocks.setState).toHaveBeenCalledWith("new"));
  expect(mocks.setState).toHaveBeenCalledWith(null);
  expect(mocks.tabs.addWithLayout).toHaveBeenCalledExactlyOnceWith(title, {
    paneId: "pane",
    content: { kind, id },
  });
});

it("opens a task in a new workspace tab named after it, and reports a failed save", async () => {
  mocks.board.tasks = [card("found")];
  vi.stubGlobal("window", { ...window, crypto: { randomUUID: () => "pane" } });
  mocks.taskWorkspaces = [{ id: "workspace:found", taskId: "found", trail: ["board"] }];
  const props = find(App(), Workspace)?.props as ReactModule.ComponentProps<typeof Workspace>;
  mocks.setState.mockClear();
  mocks.tabs.addWithLayout.mockResolvedValueOnce("new");
  props.onOpenTaskInTab?.("found");
  await vi.waitFor(() => expect(mocks.setState).toHaveBeenCalledWith("new"));
  expect(mocks.tabs.addWithLayout).toHaveBeenCalledExactlyOnceWith("Task found", {
    paneId: "pane",
    content: { kind: "task", id: "found" },
  });

  mocks.setState.mockClear();
  mocks.tabs.addWithLayout.mockRejectedValueOnce(new Error("Disk full"));
  props.onOpenTaskInTab?.("found");
  await vi.waitFor(() => expect(mocks.board.setError).toHaveBeenCalledWith("Disk full"));
  expect(mocks.setState).not.toHaveBeenCalled();
});

it("opens a task's saved workspace, with its panes, in a new tab", async () => {
  const id = "01986d48-9f1f-702e-ad97-9dd80e951403";
  const detail = { paneId: "task", content: { kind: "task", id } };
  const saved = {
    split: "row",
    first: detail,
    second: { paneId: "list", content: { kind: "task-list" } },
  };
  mocks.board.tasks = [card(id)];
  mocks.apiCall.mockResolvedValue({ setting: { value: saved } });
  vi.stubGlobal("window", { ...window, crypto: { randomUUID: () => "new-pane" } });
  mocks.tabs.addWithLayout.mockResolvedValueOnce("new");
  const host = find(App(), ToastHost)?.props as ReactModule.ComponentProps<typeof ToastHost>;

  await expect(host.onOpenTaskInTab(id)).resolves.toBe(true);
  expect(mocks.apiCall).toHaveBeenCalledWith("settings.get", {
    scope: "app",
    projectId: null,
    key: `ui.taskWorkspace.${id}`,
  });
  expect(mocks.tabs.addWithLayout).toHaveBeenCalledExactlyOnceWith(`Task ${id}`, saved);
});

it("opens a toast's task in its workspace, unless the task is gone", () => {
  mocks.board.tasks = [card("found")];
  const host = find(App(), ToastHost)?.props as ReactModule.ComponentProps<typeof ToastHost>;
  expect(host.canOpenTask("found")).toBe(true);
  expect(host.canOpenTask("archived")).toBe(false);
  mocks.setState.mockClear();
  expect(host.onOpenTask("found")).toBe(true);
  expect(shown()[1]).toBe("workspace:found");
});

it("opens a toast's task in a new navbar workspace tab on request", async () => {
  mocks.board.tasks = [card("found")];
  vi.stubGlobal("window", { ...window, crypto: { randomUUID: () => "pane" } });
  const host = find(App(), ToastHost)?.props as ReactModule.ComponentProps<typeof ToastHost>;
  mocks.setState.mockClear();
  mocks.tabs.addWithLayout.mockResolvedValueOnce("new");

  await expect(host.onOpenTaskInTab("found")).resolves.toBe(true);
  expect(mocks.tabs.addWithLayout).toHaveBeenCalledExactlyOnceWith("Task found", {
    paneId: "pane",
    content: { kind: "task", id: "found" },
  });
  expect(mocks.setState).toHaveBeenCalledWith("new");

  mocks.tabs.addWithLayout.mockRejectedValueOnce(new Error("Disk full"));
  await expect(host.onOpenTaskInTab("found")).resolves.toBe(false);
  expect(mocks.markTaskRead).toHaveBeenCalledExactlyOnceWith("found");
});

it("opens a task reference link in the task's workspace, unless the task is gone", () => {
  mocks.board.tasks = [card("found")];
  const { value: open } = App().props as ReactModule.ComponentProps<typeof ReferenceNavigation>;
  mocks.setState.mockClear();
  open?.({ kind: "task", id: "found" });
  expect(shown()[1]).toBe("workspace:found");

  mocks.setState.mockClear();
  open?.({ kind: "task", id: "archived" });
  expect(mocks.setState).not.toHaveBeenCalled();
  expect(mocks.board.setError).toHaveBeenCalledWith("This task is unavailable on this device.");
});

it("opens tasks in workspaces from counts, usage, projects, the journal, and panes", () => {
  mocks.board.tasks = [card("found")];
  mocks.board.projects = [{ id: "project", name: "Project" }];
  mocks.pages = [modPage("bottleneck.notes", "Notes")];
  const opens = (open: (id: string) => unknown) => {
    mocks.setState.mockClear();
    open("found");
    expect(shown().at(-1)).toBe("workspace:found");
  };

  opens(
    (find(App(), StatusCounter)?.props as ReactModule.ComponentProps<typeof StatusCounter>)
      .onSelect,
  );
  mocks.modal = "usage";
  opens(
    (find(App(), UsageDialog)?.props as ReactModule.ComponentProps<typeof UsageDialog>).onOpenTask,
  );
  // The open project page is state that starts as null, which reads the mocked modal.
  mocks.modal = "project";
  opens(
    (find(App(), ProjectDetail)?.props as ReactModule.ComponentProps<typeof ProjectDetail>)
      .onSelectTask,
  );
  mocks.modal = null;
  mocks.view = "journal";
  opens(
    (find(App(), JournalPane)?.props as ReactModule.ComponentProps<typeof JournalPane>).onOpenTask,
  );
  mocks.view = "workspace:other";
  mocks.taskWorkspaces = [{ id: "workspace:other", taskId: "other", trail: ["first"] }];
  const pane = find(App(), Workspace)?.props as ReactModule.ComponentProps<typeof Workspace>;
  opens(pane.onOpenTask);

  // Leaving goes back to the page the task was opened from.
  mocks.setState.mockClear();
  pane.onHideWorkspace?.();
  const [leave] = shown();
  expect(leave("workspace:other")).toBe("first");
  expect(leave("third")).toBe("third");
});

it("waits for each card move and reports individual failures after moving the rest", async () => {
  const { needsInput } = BOARD_COLUMN_IDS;
  mocks.board.moveTask.mockRejectedValueOnce(new Error("Could not move")).mockResolvedValueOnce({
    task: { ...card("b"), placement: { columnId: needsInput, status: "draft" } },
    workspace: null,
  });

  const moving = moveCards()([card("a"), card("b")], needsInput);
  expect(mocks.board.moveTask).toHaveBeenCalledExactlyOnceWith(card("a"), needsInput, true);
  await moving;

  expect(mocks.board.moveTask).toHaveBeenLastCalledWith(card("b"), needsInput, true);
  expect(mocks.board.setError).toHaveBeenCalledWith("Task a: Could not move");
  expect(publishedToasts()).toEqual([
    expect.objectContaining({
      message: "Moved to Needs input",
      description: "Task b",
      taskId: "b",
    }),
  ]);
});

it("asks before one move starts several agents", async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal("window", { ...window, confirm });
  const { queued } = BOARD_COLUMN_IDS;
  await moveCards()([card("a"), card("b")], queued);
  expect(confirm).toHaveBeenCalledExactlyOnceWith("Start 2 agents?");
  expect(mocks.board.moveTask).not.toHaveBeenCalled();
  // Cards that are already running don't count.
  mocks.board.moveTask.mockResolvedValue(null);
  await moveCards()([card("a"), card("b", "working")], queued);
  expect(confirm).toHaveBeenCalledOnce();
  expect(mocks.board.moveTask).toHaveBeenCalledTimes(2);
});

it("warns before starting a task whose prerequisites aren't done", async () => {
  const confirm = vi.fn((_message: string) => false);
  vi.stubGlobal("window", { ...window, confirm });
  mocks.board.waitingFor = new Map([["b", [card("a")]]]);
  const { queued, needsInput } = BOARD_COLUMN_IDS;
  await moveCards()([card("b")], queued);
  expect(confirm.mock.lastCall![0]).toMatch(/Task b: waiting for Task a\n\nStart it anyway\?$/);
  expect(mocks.board.moveTask).not.toHaveBeenCalled();
  // Moving it somewhere that starts nothing needs no warning.
  mocks.board.moveTask.mockResolvedValue(null);
  await moveCards()([card("b")], needsInput);
  expect(confirm).toHaveBeenCalledOnce();
});

it("reports only the tasks that moved in a group dropped on Done", async () => {
  const [review, canceled, draft] = [
    card("review", "pending_approval"),
    card("canceled"),
    card("draft"),
  ] as const;
  mocks.board.moveTask
    .mockResolvedValueOnce({ task: { ...review, status: "done" }, workspace: null })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ task: { ...draft, status: "done" }, workspace: null });

  await moveCards()([review, canceled, draft], BOARD_COLUMN_IDS.done);

  for (const [index, task] of [review, canceled, draft].entries())
    expect(mocks.board.moveTask).toHaveBeenNthCalledWith(
      index + 1,
      task,
      BOARD_COLUMN_IDS.done,
      true,
    );
  expect(publishedToasts()).toEqual([
    expect.objectContaining({ message: "2 tasks moved to Done" }),
  ]);
});

it("reports the returned status for a Working drop", async () => {
  const task = card("abc");
  mocks.board.tasks = [task];
  mocks.board.moveTask.mockResolvedValueOnce({
    task: { ...task, title: "Saved title", status: "queued" },
    workspace: null,
  });

  await moveCards()([task], BOARD_COLUMN_IDS.working);

  expect(publishedToasts()).toEqual([
    expect.objectContaining({
      message: "Queued",
      description: "Saved title",
    }),
  ]);
});

it("publishes one summary for confirmed batch outcomes", async () => {
  vi.stubGlobal("window", { ...window, confirm: vi.fn(() => true) });
  const [first, second, third] = [card("a"), card("b"), card("c")] as const;
  mocks.board.moveTask
    .mockResolvedValueOnce({ task: { ...first, status: "queued" }, workspace: null })
    .mockResolvedValueOnce({ task: { ...second, status: "queued" }, workspace: null })
    .mockResolvedValueOnce({ task: { ...third, status: "working" }, workspace: null });

  await moveCards()([first, second, third], BOARD_COLUMN_IDS.working);

  expect(publishedToasts()).toEqual([
    expect.objectContaining({ message: "2 tasks queued · 1 task moved to Working" }),
  ]);
  expect(publishedToasts()[0]).not.toHaveProperty("taskId");
});
