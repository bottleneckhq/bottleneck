import { mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";

import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { agentProviderSchema, uuidV7Schema } from "#schema";
import { z } from "zod";

import {
  RESUME_CHANNEL,
  SWITCH_OPTIONS_CHANNEL,
  COMPACT_CONTEXT_CHANNEL,
  DELEGATE_CHANNEL,
  CREATE_BRANCH_CHANNEL,
  SET_EPIC_BRANCH_CHANNEL,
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
  type JournalSave,
  type TerminalTracking,
  type ResumeEstimate,
  type ResumeProvider,
  type ProjectPaths,
  type SearchTasksRequest,
} from "../../shared/ipc.js";
import {
  listFilesSchema,
  readFilesSchema,
  saveFilesSchema,
  type FilesScope,
} from "../../shared/files.js";
import { canPreviewFile, isMarkdown, listFiles, readDocument, saveDocument } from "../files.js";
import {
  sideChatRequestSchema,
  type SideChat,
  type SideChatRequest,
} from "../../shared/side-chats.js";
import { searchAgentSchema } from "../../shared/agent-search.js";
import type { SwitchOptions, SwitchOptionsRequest } from "../../shared/agent-switch.js";
import { delegateEpics, type DelegateRequest } from "../../shared/delegation.js";
import type { MergeConfirmation } from "../merge-confirmation.js";
import { submitFeedback } from "../feedback.js";
import { resolveFileLink } from "../file-links.js";
import { addNote, readJournal, saveJournal } from "../journal.js";
import type { ProjectsService } from "../services/projects.js";
import type { TasksService } from "../services/tasks.js";
import { isRepository } from "../execution/git.js";
import type { Workspaces } from "../execution/workspaces.js";
import { isTrustedAppSender } from "../security.js";
import { handleInvoke, type Handlers } from "./router.js";

const journalUnavailable = "The journal is only available in Bottleneck's window";

const createBranchRequest = z.object({
  id: uuidV7Schema,
  branch: z.string().trim().min(1),
  from: z.string().min(1),
  directory: z.string().min(1).optional(),
});

const setEpicBranchRequest = z.object({
  id: uuidV7Schema,
  branch: z.string().trim().min(1).max(200).nullable(),
});

const delegateRequest = z.object({
  taskId: uuidV7Schema,
  epic: z.enum(delegateEpics),
  message: z.string().max(100_000),
});

const searchTasksRequest = z.object({
  agent: searchAgentSchema,
  query: z.string().trim().min(1).max(500),
  taskIds: z.array(uuidV7Schema),
});

const switchOptionsRequest = z.object({
  taskId: uuidV7Schema,
  provider: agentProviderSchema,
  model: z.string().min(1).nullable(),
  defaultModel: z.string().min(1).nullable(),
});

export function registerIpc(
  handlers: Handlers,
  window: BrowserWindow,
  isTrustedUrl: (url: string) => boolean,
  projects: Pick<ProjectsService, "localPaths" | "lastRepoPath">,
  tasks: Pick<TasksService, "get">,
  workspaces: Pick<
    Workspaces,
    | "folder"
    | "removedFolders"
    | "worktreeDirectories"
    | "defaultBranches"
    | "createBranch"
    | "setEpicBranch"
  >,
  merges: Pick<MergeConfirmation, "answer" | "cancel">,
  resumeEstimate: (taskId: string, provider: ResumeProvider) => Promise<ResumeEstimate | null>,
  switchOptions: (request: SwitchOptionsRequest) => Promise<SwitchOptions | null>,
  compactContext: (taskId: string) => Promise<void>,
  delegate: (request: DelegateRequest) => Promise<void>,
  journalPath: string,
  searchTasks: (request: SearchTasksRequest) => Promise<string[]>,
  sideChat: (request: SideChatRequest) => SideChat[],
  terminalTracking: (enabled?: boolean) => Promise<TerminalTracking>,
): void {
  const trusted = (event: IpcMainInvokeEvent) =>
    isTrustedAppSender(event.sender.id, event.senderFrame, window.webContents.id, isTrustedUrl);
  ipcMain.handle(INVOKE_CHANNEL, (event, request: unknown) =>
    handleInvoke(handlers, request, trusted(event)),
  );
  // Start beside the last folder picked this session, else this device's newest project folder.
  let lastPicked: string | null = null;
  const pickFolders = async (event: IpcMainInvokeEvent, multiple: boolean): Promise<string[]> => {
    if (!trusted(event))
      throw new Error("Folder selection is only available in Bottleneck's window");
    const previous = lastPicked ?? projects.lastRepoPath();
    const result = await dialog.showOpenDialog(window, {
      defaultPath: previous ? dirname(previous) : homedir(),
      properties: [
        "openDirectory",
        "createDirectory",
        "promptToCreate",
        ...(multiple ? (["multiSelections"] as const) : []),
      ],
    });
    const paths = result.canceled ? [] : result.filePaths;
    // On Windows promptToCreate can return a directory that does not exist yet.
    await Promise.all(paths.map((path) => mkdir(path, { recursive: true })));
    lastPicked = paths[0] ?? lastPicked;
    // Saving a project resolves links too, and worktree setup goes by the folder's real name.
    return Promise.all(paths.map((path) => realpath(path)));
  };
  ipcMain.handle(
    PICK_FOLDER_CHANNEL,
    async (event): Promise<string | null> => (await pickFolders(event, false))[0] ?? null,
  );
  ipcMain.handle(PICK_FOLDERS_CHANNEL, (event) => pickFolders(event, true));
  ipcMain.handle(
    PROJECT_PATHS_CHANNEL,
    async (event, projectId: unknown): Promise<ProjectPaths | null> => {
      if (!trusted(event))
        throw new Error("Project paths are only available in Bottleneck's window");
      if (typeof projectId !== "string") throw new Error("Project ID must be a string");
      const paths = projects.localPaths(projectId);
      if (!paths) return null;
      const [git, worktreeDirectoryPaths] = await Promise.all([
        isRepository(paths.repoPath),
        // A folder that has been moved or deleted must not hide the project's settings.
        workspaces.worktreeDirectories(projectId).catch(() => []),
      ]);
      const defaultBranches = git
        ? await workspaces.defaultBranches(projectId, worktreeDirectoryPaths)
        : [];
      return { ...paths, git, worktreeDirectoryPaths, defaultBranches };
    },
  );
  ipcMain.handle(RESUME_CHANNEL, async (event, taskId: unknown, provider: unknown) => {
    if (!trusted(event))
      throw new Error("Resume estimates are only available in Bottleneck's window");
    if (provider !== "claude" && provider !== "codex")
      throw new Error("Unsupported resume provider");
    return resumeEstimate(uuidV7Schema.parse(taskId), provider);
  });
  ipcMain.handle(SWITCH_OPTIONS_CHANNEL, async (event, request: unknown) => {
    if (!trusted(event))
      throw new Error("Switch estimates are only available in Bottleneck's window");
    return switchOptions(switchOptionsRequest.parse(request));
  });
  ipcMain.handle(COMPACT_CONTEXT_CHANNEL, async (event, taskId: unknown) => {
    if (!trusted(event))
      throw new Error("Context compaction is only available in Bottleneck's window");
    await compactContext(uuidV7Schema.parse(taskId));
  });
  ipcMain.handle(DELEGATE_CHANNEL, async (event, request: unknown) => {
    if (!trusted(event))
      throw new Error("Delegating a task is only available in Bottleneck's window");
    await delegate(delegateRequest.parse(request));
  });
  ipcMain.handle(CREATE_BRANCH_CHANNEL, async (event, request: unknown) => {
    if (!trusted(event))
      throw new Error("Creating branches is only available in Bottleneck's window");
    const { id, branch, from, directory } = createBranchRequest.parse(request);
    return workspaces.createBranch(id, branch, from, directory);
  });
  ipcMain.handle(SET_EPIC_BRANCH_CHANNEL, async (event, request: unknown) => {
    if (!trusted(event))
      throw new Error("Changing an epic's branch is only available in Bottleneck's window");
    const { id, branch } = setEpicBranchRequest.parse(request);
    return workspaces.setEpicBranch(id, branch);
  });
  function filesBase(scope: FilesScope): string | null {
    if ("projectId" in scope) return projects.localPaths(scope.projectId)?.repoPath ?? null;
    const { projectId } = tasks.get(scope.taskId);
    return workspaces.folder(scope.taskId) ?? projects.localPaths(projectId)?.repoPath ?? null;
  }
  /** Where a task's links into its removed worktrees lead now. */
  const movedFolders = (scope: FilesScope) =>
    "taskId" in scope ? workspaces.removedFolders(scope.taskId) : [];
  ipcMain.handle(FILES_LIST_CHANNEL, (event, input: unknown) => {
    if (!trusted(event)) throw new Error("Files is only available in Bottleneck's window");
    const { scope, directory } = listFilesSchema.parse(input);
    return listFiles(filesBase(scope), directory);
  });
  ipcMain.handle(FILES_READ_CHANNEL, (event, input: unknown) => {
    if (!trusted(event)) throw new Error("Files is only available in Bottleneck's window");
    const { scope, selection } = readFilesSchema.parse(input);
    return readDocument(filesBase(scope), selection, movedFolders(scope));
  });
  ipcMain.handle(FILES_SAVE_CHANNEL, (event, input: unknown) => {
    if (!trusted(event)) throw new Error("Files is only available in Bottleneck's window");
    const { scope, selection, path, previous, text } = saveFilesSchema.parse(input);
    const moved = movedFolders(scope);
    return saveDocument(() => filesBase(scope), selection, path, previous, text, moved);
  });
  // Agents link files by path. Anything that would run code or launch an app is shown in
  // the file manager instead of opened.
  ipcMain.handle(
    OPEN_FILE_CHANNEL,
    async (event, taskId: unknown, href: unknown, where: unknown) => {
      if (!trusted(event))
        throw new Error("Opening files is only available in Bottleneck's window");
      if (typeof taskId !== "string" || typeof href !== "string")
        throw new Error("Task ID and link must be strings");
      if (where !== undefined && where !== "defaultApp" && where !== "folder")
        throw new Error("Files can only open in their default app or folder");
      const target = await resolveFileLink(
        href,
        filesBase({ taskId }),
        process.platform,
        movedFolders({ taskId }),
      );
      if (
        !where &&
        target?.action === "open" &&
        href.length <= 8192 &&
        ((isMarkdown(target.path) && (await stat(target.path).catch(() => null))?.isFile()) ||
          (await canPreviewFile(target.path)))
      )
        return true;
      let problem: string | null;
      if (!target) problem = "The file doesn't exist.";
      else if (where === "folder" || target.action === "reveal") {
        shell.showItemInFolder(target.path);
        problem = null;
      } else problem = (await shell.openPath(target.path)) || null;
      if (problem)
        void dialog
          .showMessageBox(window, {
            type: "warning",
            message: "Couldn't open link",
            detail: `${href}\n\n${problem}`,
          })
          .catch(console.error);
      return false;
    },
  );
  ipcMain.handle(MERGE_ANSWER_CHANNEL, (event, id: unknown, answer: unknown) => {
    if (!trusted(event)) throw new Error("Merges can only be approved in Bottleneck's window");
    merges.answer(id, answer);
  });
  // Without its page, an open question could never be answered and would block later merges.
  window.webContents.on("did-navigate", merges.cancel);
  window.webContents.on("render-process-gone", merges.cancel);
  window.on("closed", merges.cancel);
  ipcMain.handle(FEEDBACK_CHANNEL, (event, feedback: unknown): Promise<void> => {
    if (!trusted(event)) throw new Error("Feedback is only available in Bottleneck's window");
    return submitFeedback(feedback);
  });
  ipcMain.handle(ADD_NOTE_CHANNEL, async (event, text: unknown): Promise<void> => {
    if (!trusted(event)) throw new Error(journalUnavailable);
    await addNote(journalPath, text);
  });
  ipcMain.handle(READ_JOURNAL_CHANNEL, async (event): Promise<string> => {
    if (!trusted(event)) throw new Error(journalUnavailable);
    return readJournal(journalPath);
  });
  ipcMain.handle(SAVE_JOURNAL_CHANNEL, async (event, edit: unknown): Promise<JournalSave> => {
    if (!trusted(event)) throw new Error(journalUnavailable);
    return saveJournal(journalPath, edit);
  });
  ipcMain.handle(SEARCH_TASKS_CHANNEL, async (event, request: unknown): Promise<string[]> => {
    if (!trusted(event)) throw new Error("Agent search is only available in Bottleneck's window");
    return searchTasks(searchTasksRequest.parse(request));
  });
  ipcMain.handle(SIDE_CHAT_CHANNEL, (event, request: unknown): SideChat[] => {
    if (!trusted(event))
      throw new Error("Side questions are only available in Bottleneck's window");
    return sideChat(sideChatRequestSchema.parse(request));
  });
  ipcMain.handle(TERMINAL_TRACKING_CHANNEL, (event, enabled: unknown) => {
    if (!trusted(event))
      throw new Error("Terminal tracking is only available in Bottleneck's window");
    return terminalTracking(z.boolean().optional().parse(enabled));
  });
}
