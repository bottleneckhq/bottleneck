import type { SideChat, SideChatRequest } from "../../shared/side-chats.js";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserWindow, IpcMainInvokeEvent, OpenDialogReturnValue } from "electron";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

import {
  RESUME_CHANNEL,
  SWITCH_OPTIONS_CHANNEL,
  COMPACT_CONTEXT_CHANNEL,
  DELEGATE_CHANNEL,
  CREATE_BRANCH_CHANNEL,
  ADD_NOTE_CHANNEL,
  FEEDBACK_CHANNEL,
  INVOKE_CHANNEL,
  MERGE_ANSWER_CHANNEL,
  OPEN_FILE_CHANNEL,
  FILES_LIST_CHANNEL,
  FILES_READ_CHANNEL,
  FILES_SAVE_CHANNEL,
  PICK_FOLDER_CHANNEL,
  PICK_FOLDERS_CHANNEL,
  PROJECT_PATHS_CHANNEL,
  READ_JOURNAL_CHANNEL,
  SAVE_JOURNAL_CHANNEL,
  SEARCH_TASKS_CHANNEL,
  SIDE_CHAT_CHANNEL,
  TERMINAL_TRACKING_CHANNEL,
  SET_EPIC_BRANCH_CHANNEL,
  type SearchTasksRequest,
} from "../../shared/ipc.js";
import { uuidv7, type Task } from "#schema";

import type { DelegateRequest } from "../../shared/delegation.js";
import { registerIpc } from "./register.js";

const electron = vi.hoisted(() => ({
  handle: vi.fn(),
  showOpenDialog: vi.fn<() => Promise<OpenDialogReturnValue>>(),
  showMessageBox: vi.fn(),
  openPath: vi.fn<(path: string) => Promise<string>>(),
  showItemInFolder: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: electron.handle },
  dialog: { showOpenDialog: electron.showOpenDialog, showMessageBox: electron.showMessageBox },
  shell: { openPath: electron.openPath, showItemInFolder: electron.showItemInFolder },
}));

const url = "file:///bottleneck/out/renderer/index.html";
const onWindow = vi.fn();
const onPage = vi.fn();
const window = { on: onWindow, webContents: { id: 7, on: onPage } } as unknown as BrowserWindow;
const merges = { answer: vi.fn(), cancel: vi.fn() };
const estimateResume = vi.fn(async (_taskId: string) => null);
const switchOptions = vi.fn(async () => null);
const compactContext = vi.fn(async (_taskId: string) => {});
const delegate = vi.fn(async (_request: DelegateRequest) => {});
const createBranch = vi.fn();
const setEpicBranch = vi.fn();
const sideChat = vi.fn((_request: SideChatRequest): SideChat[] => []);
const searchTasks = vi.fn(async (_request: SearchTasksRequest) => [taskId]);
const terminalTracking = vi.fn(async (_enabled?: boolean) => ({ enabled: true, blocked: null }));
const event = {
  sender: { id: 7 },
  senderFrame: { parent: null, url },
} as IpcMainInvokeEvent;
const taskId = uuidv7();
let root: string;
let worktree: string | null = null;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "bottleneck-picker-")));
});
afterAll(async () => rm(root, { recursive: true, force: true }));
beforeEach(() => {
  vi.resetAllMocks();
  worktree = null;
  electron.showMessageBox.mockResolvedValue({ response: 0 });
  registerIpc(
    {},
    window,
    (candidate) => candidate === url,
    {
      localPaths: (projectId) =>
        projectId === "project" ? { repoPath: root, extraDirectoryPaths: [] } : null,
      lastRepoPath: () => null,
    },
    { get: (id) => ({ projectId: id === taskId ? "project" : "other" }) as Task },
    {
      folder: (id) => (id === taskId ? worktree : null),
      removedFolders: () => [],
      worktreeDirectories: async () => [],
      defaultBranches: async () => [],
      createBranch,
      setEpicBranch,
    },
    merges,
    estimateResume,
    switchOptions,
    compactContext,
    delegate,
    join(root, "journal.md"),
    searchTasks,
    sideChat,
    terminalTracking,
  );
});

function handler<T>(channel: string) {
  const registration = electron.handle.mock.calls.find(([name]) => name === channel);
  if (!registration) throw new Error(`${channel} was not registered`);
  return registration[1] as (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<T>;
}

function pick(sender = event): Promise<string | null> {
  const registration = electron.handle.mock.calls.find(
    ([channel]) => channel === PICK_FOLDER_CHANNEL,
  );
  if (!registration) throw new Error("Folder picker was not registered");
  const handler = registration[1] as (event: IpcMainInvokeEvent) => Promise<string | null>;
  return handler(sender);
}

test("opens a native folder dialog attached to the app window and returns the selected path", async () => {
  electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [root] });
  await expect(pick()).resolves.toBe(root);
  expect(electron.showOpenDialog).toHaveBeenCalledWith(window, {
    defaultPath: homedir(),
    properties: ["openDirectory", "createDirectory", "promptToCreate"],
  });
  expect(electron.handle.mock.calls.map(([channel]) => channel)).toEqual([
    INVOKE_CHANNEL,
    PICK_FOLDER_CHANNEL,
    PICK_FOLDERS_CHANNEL,
    PROJECT_PATHS_CHANNEL,
    RESUME_CHANNEL,
    SWITCH_OPTIONS_CHANNEL,
    COMPACT_CONTEXT_CHANNEL,
    DELEGATE_CHANNEL,
    CREATE_BRANCH_CHANNEL,
    SET_EPIC_BRANCH_CHANNEL,
    FILES_LIST_CHANNEL,
    FILES_READ_CHANNEL,
    FILES_SAVE_CHANNEL,
    OPEN_FILE_CHANNEL,
    MERGE_ANSWER_CHANNEL,
    FEEDBACK_CHANNEL,
    ADD_NOTE_CHANNEL,
    READ_JOURNAL_CHANNEL,
    SAVE_JOURNAL_CHANNEL,
    SEARCH_TASKS_CHANNEL,
    SIDE_CHAT_CHANNEL,
    TERMINAL_TRACKING_CHANNEL,
  ]);
});

test("selects several folders at once, only for the app window", async () => {
  const pickMany = handler<string[]>(PICK_FOLDERS_CHANNEL);
  await expect(pickMany({ ...event, senderFrame: null })).rejects.toThrow("only available");
  expect(electron.showOpenDialog).not.toHaveBeenCalled();

  const paths = [join(root, "first"), join(root, "second")];
  electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: paths });
  await expect(pickMany(event)).resolves.toEqual(paths);
  expect(electron.showOpenDialog).toHaveBeenCalledWith(window, {
    defaultPath: homedir(),
    properties: ["openDirectory", "createDirectory", "promptToCreate", "multiSelections"],
  });

  electron.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
  await expect(pickMany(event)).resolves.toEqual([]);
});

test("creates merge targets only for a valid request from the app's top-level page", async () => {
  const id = uuidv7();
  const request = { id, branch: "feature/review", from: "main", directory: "api" };
  const create = handler(CREATE_BRANCH_CHANNEL);
  await expect(create({ ...event, senderFrame: null }, request)).rejects.toThrow("only available");
  await expect(create(event, { ...request, id: "bad-id" })).rejects.toThrow();
  await expect(create(event, { ...request, branch: " " })).rejects.toThrow();
  expect(createBranch).not.toHaveBeenCalled();

  const changes = { taskId: id, branch: "main", directories: [{ branch: request.branch }] };
  createBranch.mockResolvedValue(changes);
  await expect(create(event, request)).resolves.toEqual(changes);
  expect(createBranch).toHaveBeenCalledWith(id, request.branch, request.from, request.directory);
});

test("changes an epic's branch only for a valid request from the app window", async () => {
  const id = uuidv7();
  const set = handler(SET_EPIC_BRANCH_CHANNEL);
  await expect(
    set({ ...event, senderFrame: null }, { id, branch: "epic/checkout" }),
  ).rejects.toThrow("only available");
  await expect(set(event, { id: "bad-id", branch: "epic/checkout" })).rejects.toThrow();
  await expect(set(event, { id, branch: " " })).rejects.toThrow();
  expect(setEpicBranch).not.toHaveBeenCalled();

  await set(event, { id, branch: " epic/checkout " });
  await set(event, { id, branch: null });
  expect(setEpicBranch.mock.calls).toEqual([
    [id, "epic/checkout"],
    [id, null],
  ]);
});

test("reads resume estimates only for a valid task ID from the app window", async () => {
  const id = uuidv7();
  const estimate = handler(RESUME_CHANNEL);
  await expect(estimate(event, "../session", "claude")).rejects.toThrow();
  await expect(estimate({ ...event, senderFrame: null }, id)).rejects.toThrow("only available");
  expect(estimateResume).not.toHaveBeenCalled();
  await expect(estimate(event, id, "other")).rejects.toThrow();
  await expect(estimate(event, id, "codex")).resolves.toBeNull();
  expect(estimateResume).toHaveBeenCalledWith(id, "codex");
});

test("estimates a switch only for a valid agent requested by Bottleneck's top-level page", async () => {
  const request = { taskId: uuidv7(), provider: "codex", model: null, defaultModel: null };
  const options = handler<null>(SWITCH_OPTIONS_CHANNEL);
  await expect(options(event, { ...request, provider: "unknown" })).rejects.toThrow();
  await expect(options({ ...event, senderFrame: null }, request)).rejects.toThrow("only available");
  expect(switchOptions).not.toHaveBeenCalled();
  await options(event, request);
  expect(switchOptions).toHaveBeenCalledWith(request);
});

test("compacts only a valid task ID requested by Bottleneck's top-level page", async () => {
  const id = uuidv7();
  const compact = handler<void>(COMPACT_CONTEXT_CHANNEL);
  await expect(compact(event, "not-a-task-id")).rejects.toThrow();
  await expect(
    compact({ ...event, senderFrame: { parent: {}, url } } as IpcMainInvokeEvent, id),
  ).rejects.toThrow("only available");
  expect(compactContext).not.toHaveBeenCalled();
  await expect(compact(event, id)).resolves.toBeUndefined();
  expect(compactContext).toHaveBeenCalledOnce();
  expect(compactContext).toHaveBeenCalledWith(id);
  compactContext.mockRejectedValueOnce(new Error("Wait until the task is idle"));
  await expect(compact(event, id)).rejects.toThrow("Wait until the task is idle");
});

test("delegates only a valid request from Bottleneck's top-level page", async () => {
  const request: DelegateRequest = { taskId: uuidv7(), epic: "new", message: "" };
  const send = handler<void>(DELEGATE_CHANNEL);
  await expect(send(event, { ...request, taskId: "bad-id" })).rejects.toThrow();
  await expect(send(event, { ...request, epic: "other" })).rejects.toThrow();
  await expect(send({ ...event, senderFrame: null }, request)).rejects.toThrow("only available");
  expect(delegate).not.toHaveBeenCalled();
  await send(event, request);
  expect(delegate).toHaveBeenCalledWith(request);
});

test.each([
  { canceled: true, filePaths: ["/ignored"] },
  { canceled: false, filePaths: [] },
])("returns null for a canceled or empty selection: %j", async (result) => {
  electron.showOpenDialog.mockResolvedValue(result);
  await expect(pick()).resolves.toBeNull();
});

test("creates a folder returned by Windows promptToCreate", async () => {
  const path = join(root, "new directory");
  electron.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path] });
  await expect(pick()).resolves.toBe(path);
  expect((await stat(path)).isDirectory()).toBe(true);
});

test.each([
  { ...event, sender: { id: 8 } },
  { ...event, senderFrame: null },
  { ...event, senderFrame: { parent: {}, url } },
  { ...event, senderFrame: { parent: null, url: "https://example.test" } },
])("rejects an untrusted sender before opening the picker: %j", async (sender) => {
  await expect(pick(sender as IpcMainInvokeEvent)).rejects.toThrow("only available");
  expect(electron.showOpenDialog).not.toHaveBeenCalled();
});

test("a dialog failure rejects without returning a fabricated selection", async () => {
  electron.showOpenDialog.mockRejectedValue(new Error("Dialog unavailable"));
  await expect(pick()).rejects.toThrow("Dialog unavailable");
});

test("routes Markdown and code links to Files and leaves other formats to the default app", async () => {
  const open = handler<boolean>(OPEN_FILE_CHANNEL);
  await writeFile(join(root, "notes.md"), "# A plan");
  await writeFile(join(root, "source.ts"), "export const answer = 42;");
  await writeFile(join(root, "asset.bin"), Buffer.from([0, 1, 2]));
  await expect(open(event, taskId, "notes.md:12")).resolves.toBe(true);
  await expect(open(event, taskId, "source.ts")).resolves.toBe(true);
  expect(electron.openPath).not.toHaveBeenCalled();
  electron.openPath.mockResolvedValue("");
  await expect(open(event, taskId, "asset.bin")).resolves.toBe(false);
  expect(electron.openPath).toHaveBeenCalledWith(join(root, "asset.bin"));
  expect(electron.showMessageBox).not.toHaveBeenCalled();
});

test("opens a file link outside the app on request, without launching code", async () => {
  const open = handler<boolean>(OPEN_FILE_CHANNEL);
  const path = join(root, "outside.md");
  const script = join(root, "outside.command");
  await writeFile(path, "# A plan");
  await writeFile(script, "echo hi");
  electron.openPath.mockResolvedValue("");
  await expect(open(event, taskId, "outside.md:2", "defaultApp")).resolves.toBe(false);
  expect(electron.openPath).toHaveBeenCalledExactlyOnceWith(path);
  await expect(open(event, taskId, "outside.md", "folder")).resolves.toBe(false);
  expect(electron.showItemInFolder).toHaveBeenLastCalledWith(path);
  await expect(open(event, taskId, "outside.command", "defaultApp")).resolves.toBe(false);
  expect(electron.showItemInFolder).toHaveBeenLastCalledWith(script);
  await expect(open(event, taskId, "outside.md", "other")).rejects.toThrow("default app or folder");
  expect(electron.openPath).toHaveBeenCalledOnce();
});

test("lists, opens, and saves files in the task's worktree", async () => {
  worktree = join(root, "worktree");
  await mkdir(worktree, { recursive: true });
  const selection = { kind: "link", href: "only-here.md:3" };
  const scope = { taskId };
  const path = join(worktree, "only-here.md");
  await writeFile(path, "# Worktree");
  await expect(
    handler(FILES_LIST_CHANNEL)(event, { scope, directory: "" }),
  ).resolves.toContainEqual({ kind: "file", name: "only-here.md" });
  await expect(handler(FILES_READ_CHANNEL)(event, { scope, selection })).resolves.toEqual({
    path,
    name: "only-here.md",
    text: "# Worktree",
    markdown: true,
    editable: true,
  });
  const save = handler(FILES_SAVE_CHANNEL);
  const edit = { scope, selection, path, previous: "# Worktree", text: "# Updated" };
  await expect(save(event, edit)).resolves.toBeUndefined();
  await expect(save(event, { ...edit, text: "# Stale" })).rejects.toThrow("changed on disk");
  await expect(readFile(path, "utf8")).resolves.toBe("# Updated");
  worktree = null;
  await writeFile(join(root, "only-here.md"), "# Worktree");
  await expect(save(event, edit)).rejects.toThrow("location changed");
});

test("blocks mod frames from accessing Files", async () => {
  const frame = { ...event, senderFrame: { parent: {}, url } } as IpcMainInvokeEvent;
  for (const channel of [FILES_LIST_CHANNEL, FILES_READ_CHANNEL, FILES_SAVE_CHANNEL])
    expect(() => handler(channel)(frame, {})).toThrow("only available");
});

test("project paths say whether the folder is a Git repository", async () => {
  await expect(handler(PROJECT_PATHS_CHANNEL)(event, "project")).resolves.toEqual({
    repoPath: root,
    extraDirectoryPaths: [],
    git: false,
    worktreeDirectoryPaths: [],
    defaultBranches: [],
  });
});

test("explains a file link that can't be opened instead of failing silently", async () => {
  await handler<void>(OPEN_FILE_CHANNEL)(event, "other", "notes.md");
  expect(electron.openPath).not.toHaveBeenCalled();
  expect(electron.showMessageBox).toHaveBeenCalledWith(
    window,
    expect.objectContaining({ message: "Couldn't open link" }),
  );
});

test("only the app's own page can approve a merge, not a mod's frame", async () => {
  const answer = (sender: unknown) =>
    // Electron turns a thrown error into a rejection.
    Promise.resolve().then(() =>
      handler(MERGE_ANSWER_CHANNEL)(sender as IpcMainInvokeEvent, 1, "Fix login"),
    );
  await expect(answer({ ...event, senderFrame: { parent: {}, url } })).rejects.toThrow(
    "only be approved",
  );
  expect(merges.answer).not.toHaveBeenCalled();
  await answer(event);
  expect(merges.answer).toHaveBeenCalledWith(1, "Fix login");
});

test("only the app's own page can use the journal, not a mod's frame", async () => {
  const add = handler<void>(ADD_NOTE_CHANNEL);
  const modFrame = { ...event, senderFrame: { parent: {}, url } } as IpcMainInvokeEvent;
  await expect(add(modFrame, "From a mod")).rejects.toThrow("only available");
  for (const channel of [READ_JOURNAL_CHANNEL, SAVE_JOURNAL_CHANNEL])
    await expect(handler(channel)(modFrame, { text: "From a mod", previous: "" })).rejects.toThrow(
      "only available",
    );
  await add(event, "An idea");
  const journal = await readFile(join(root, "journal.md"), "utf8");
  expect(journal).toMatch(/- \[ \] .* An idea\n$/);
  expect(journal).not.toContain("From a mod");
  await expect(handler(READ_JOURNAL_CHANNEL)(event)).resolves.toBe(journal);
  const edit = { text: "Edited\n", previous: journal };
  await expect(handler(SAVE_JOURNAL_CHANNEL)(event, edit)).resolves.toEqual({
    saved: true,
    text: "Edited\n",
  });
});

test("searches with the agent only for the app's own window and valid requests", async () => {
  const agent = { provider: "claude", model: null };
  const request = { agent, query: " popup size ", taskIds: [taskId] };
  const search = handler<string[]>(SEARCH_TASKS_CHANNEL);
  await expect(
    search({ ...event, sender: { id: 8 } } as IpcMainInvokeEvent, request),
  ).rejects.toThrow("only available");
  await expect(search(event, { ...request, query: " " })).rejects.toThrow();
  await expect(search(event, { ...request, taskIds: ["../x"] })).rejects.toThrow();
  await expect(search(event, { ...request, agent: { provider: "grok" } })).rejects.toThrow();
  expect(searchTasks).not.toHaveBeenCalled();
  await expect(search(event, request)).resolves.toEqual([taskId]);
  expect(searchTasks).toHaveBeenCalledWith({ agent, query: "popup size", taskIds: [taskId] });
});

test("losing the page cancels an open merge question", () => {
  const listeners = [...onPage.mock.calls, ...onWindow.mock.calls] as [string, () => void][];
  expect(listeners.map(([name]) => name)).toEqual([
    "did-navigate",
    "render-process-gone",
    "closed",
  ]);
  for (const [, listener] of listeners) listener();
  expect(merges.cancel).toHaveBeenCalledTimes(3);
});

test("rejects file links from an untrusted sender", async () => {
  await expect(
    handler<void>(OPEN_FILE_CHANNEL)(
      { ...event, sender: { id: 8 } } as IpcMainInvokeEvent,
      taskId,
      "notes.md",
    ),
  ).rejects.toThrow("only available");
  expect(electron.openPath).not.toHaveBeenCalled();
});

test("side questions come only from the window and are checked before they reach an agent", async () => {
  const ask = handler<SideChat[]>(SIDE_CHAT_CHANNEL);
  const fallback = { provider: "claude", model: null, effortLevel: null };
  const request = { action: "ask", taskId, question: " Why? ", fallback };
  const untrusted = { ...event, senderFrame: { parent: {}, url } } as IpcMainInvokeEvent;
  expect(() => ask(untrusted, request)).toThrow("only available in Bottleneck's window");
  expect(() => ask(event, { ...request, question: " " })).toThrow();
  expect(() => ask(event, { action: "delete", taskId })).toThrow();
  expect(sideChat).not.toHaveBeenCalled();
  void ask(event, request);
  expect(sideChat).toHaveBeenCalledWith({ ...request, question: "Why?" });
});

test("switches terminal tracking only for the app window, and only with a boolean", async () => {
  const track = handler(TERMINAL_TRACKING_CHANNEL);
  expect(() => track({ ...event, senderFrame: null }, true)).toThrow("only available");
  expect(() => track(event, "yes")).toThrow();
  expect(terminalTracking).not.toHaveBeenCalled();
  await track(event, false);
  expect(terminalTracking).toHaveBeenCalledWith(false);
});
