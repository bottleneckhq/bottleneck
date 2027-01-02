import type { AgentProvider } from "#schema";
import type {
  FileDocument,
  FileEntry,
  ListFilesRequest,
  ReadFilesRequest,
  SaveFilesRequest,
} from "./files.js";
import type { ApiRequest, TaskChanges } from "#api";
import type { Epic } from "#schema";
import type { SearchAgent } from "./agent-search.js";
import type { DelegateRequest } from "./delegation.js";
import type { SwitchOptions, SwitchOptionsRequest } from "./agent-switch.js";
import type { BrowserEvent, BrowserRequest } from "./browser.js";
import type { SideChat, SideChatRequest } from "./side-chats.js";
import type { ModCatalog, ModSettingsRequest } from "../contract/mod/index.js";
import type { ModPackage } from "../contract/mod/package.js";
import type { TerminalRequest } from "../contract/mod/terminal.js";

/** Every data API operation goes through this channel. */
export const INVOKE_CHANNEL = "bottleneck:invoke";
/** Desktop-only native folder selection; no arbitrary filesystem access. */
export const PICK_FOLDER_CHANNEL = "bottleneck:pick-folder";
export const PICK_FOLDERS_CHANNEL = "bottleneck:pick-folders";
/** Desktop-only read of a project's device-local paths; the public API never returns paths. */
export const PROJECT_PATHS_CHANNEL = "bottleneck:project-paths";
/** Desktop-only estimate for resuming the task's local Claude session. */
export const RESUME_CHANNEL = "bottleneck:resume-estimate";
/** Desktop-only choices for carrying a started task's context to another model or agent. */
export const SWITCH_OPTIONS_CHANNEL = "bottleneck:switch-options";
/** Desktop-only native compaction of a task's recorded local session. */
export const COMPACT_CONTEXT_CHANNEL = "bottleneck:compact-context";
/** Desktop-only request for a task's agent to split its work into draft tasks. */
export const DELEGATE_CHANNEL = "bottleneck:delegate";
/** Desktop-only creation of a local merge target for a worktree task. */
export const CREATE_BRANCH_CHANNEL = "bottleneck:create-branch";
/** Desktop-only choice of the branch an epic's tasks share, which can create or rename it. */
export const SET_EPIC_BRANCH_CHANNEL = "bottleneck:set-epic-branch";
/** Desktop-only routing of a file link from a task’s output. */
export const OPEN_FILE_CHANNEL = "bottleneck:open-file";
/** Outside the app: the file's default app, or its folder in the file manager. */
export type OpenFileWhere = "defaultApp" | "folder";
/** Desktop-only browsing and editing through the Files pane. */
export const FILES_LIST_CHANNEL = "bottleneck:files-list";
export const FILES_READ_CHANNEL = "bottleneck:files-read";
export const FILES_SAVE_CHANNEL = "bottleneck:files-save";
/** Main-process notification for the manual development rebuild overlay. */
export const DEV_REBUILD_CHANNEL = "bottleneck:dev-rebuild";
/** Main-process notification that Cmd/Ctrl+W was pressed; see `registerAppMenu`. */
export const CLOSE_REQUEST_CHANNEL = "bottleneck:close-request";
/** Main-process notification that About or Check for Updates was chosen in the app menu. */
export const ABOUT_REQUEST_CHANNEL = "bottleneck:about-request";
/** Main-process request for the window to approve a merge and its commit message. */
export const MERGE_REQUEST_CHANNEL = "bottleneck:merge-request";
/** Desktop-only answer to a merge request; mods can't send it. */
export const MERGE_ANSWER_CHANNEL = "bottleneck:merge-answer";
/** Desktop-only feedback submission; the renderer's CSP blocks requests to other origins. */
export const FEEDBACK_CHANNEL = "bottleneck:feedback";
/** Desktop-only addition of a note to the journal file; see `addNote`. */
export const ADD_NOTE_CHANNEL = "bottleneck:add-note";
/** Desktop-only read of the journal file, for the shell to pass to a journal pane. */
export const READ_JOURNAL_CHANNEL = "bottleneck:read-journal";
/** Desktop-only save of the journal file as edited in a journal pane; see `saveJournal`. */
export const SAVE_JOURNAL_CHANNEL = "bottleneck:save-journal";
/** Desktop-only search of tasks by meaning, which runs the user's agent; see `searchTasksWithAgent`. */
export const SEARCH_TASKS_CHANNEL = "bottleneck:search-tasks";
/** Desktop-only questions beside a task's conversation; see `createSideChats`. */
export const SIDE_CHAT_CHANNEL = "bottleneck:side-chat";
/** Desktop-only switch for tracking sessions in a terminal; see `createTerminalTracking`. */
export const TERMINAL_TRACKING_CHANNEL = "bottleneck:terminal-tracking";
/** Desktop-only control of the Browser pane's pages; see `registerBrowser`. */
export const BROWSER_CHANNEL = "bottleneck:browser";
/** Main-process notification of a Browser page's state, focus, or a shell shortcut. */
export const BROWSER_EVENT_CHANNEL = "bottleneck:browser-event";
export const MOD_LIST_CHANNEL = "bottleneck:mods-list";
export const MOD_INVOKE_CHANNEL = "bottleneck:mods-invoke";
export const MOD_CHANGED_CHANNEL = "bottleneck:mods-changed";
export const MOD_SAVE_CHANNEL = "bottleneck:mods-save";
export const MOD_DELETE_CHANNEL = "bottleneck:mods-delete";
export const MOD_SETTINGS_CHANNEL = "bottleneck:mods-settings";
export const MOD_TERMINAL_CHANNEL = "bottleneck:mods-terminal";
export const MOD_TERMINAL_RELEASE_CHANNEL = "bottleneck:mods-terminal-release";

export type InvokeErrorCode =
  | "forbidden"
  | "invalid_request"
  | "unsupported_version"
  | "unknown_operation"
  | "not_implemented"
  | "invalid_input"
  | "invalid_output"
  | "not_found"
  | "internal";

export type InvokeResult =
  { ok: true; data: unknown } | { ok: false; error: { code: InvokeErrorCode; message: string } };

/** A project's folder and extra directories on this device. */
export interface ProjectPaths {
  repoPath: string;
  extraDirectoryPaths: string[];
  /** The folder is in a Git working tree, so its tasks can use worktrees. */
  git: boolean;
  /**
   * The extra directories that get their own worktree in a task that uses one: each that is in a
   * Git repository the project doesn't already have.
   */
  worktreeDirectoryPaths: string[];
  /** The project folder's default branch, then each of `worktreeDirectoryPaths`'. Empty outside Git. */
  defaultBranches: DirectoryDefaultBranch[];
}

export interface DirectoryDefaultBranch {
  path: string;
  /** The branch set in this project's settings, or null. */
  chosen: string | null;
  /** What applies when none is set, read from Git. Null when it can't be read. */
  detected: string | null;
}

export interface ClaudeCacheEstimate {
  contextTokens: number;
  recacheTokens: number;
  /** Estimated expiry in epoch milliseconds, when Claude reported a single cache lifetime. */
  expiresAt: number | null;
}

export type ResumeProvider = "claude" | "codex";
export interface CodexCacheEstimate {
  contextTokens: number;
  cachedTokens: number | null;
  observedAt: number;
  expiresAt: null;
}

export interface ResumeEstimate {
  retryResumes: boolean;
  cache: ClaudeCacheEstimate | CodexCacheEstimate;
  /** For the bot: when its next message starts a new session instead of resuming; null if never. */
  freshAt: number | null;
}

/** Files with uncommitted edits in a target's folder that a merge would also change. */
export interface LocalEdits {
  files: string[];
  /** The edits and the merge change the same lines, so Git can't combine them. */
  conflict: boolean;
}

/** One directory a merge would change. */
export interface MergeDirectory {
  /** The extra directory's folder name; null for the project folder. */
  directory: string | null;
  target: string;
  /** The original folder. */
  projectPath: string;
  /** Runs before anything lands; empty runs nothing. */
  checkCommand: string;
  /** Files a test merge says will conflict, or null when Git can't test one. */
  conflicts: string[] | null;
  /** Edits in the way in the original folder, or null when there are none or `conflicts` come first. */
  localEdits: LocalEdits | null;
}

/**
 * How the one turn that resolves a merge runs, when not as usual. It applies to that turn alone:
 * the task keeps its own model, effort, and session.
 */
export interface ResolveTurn {
  /** Starts a separate session with a short summary of the task, instead of resuming its own. */
  newSession: boolean;
  /** Null for the agent's own default. */
  model: string | null;
  effort: string | null;
}

/** The task's agent, offered when a merge can spend a turn resolving. */
export interface MergeAgent {
  provider: AgentProvider;
  model: string | null;
  effort: string | null;
  /** Whether the task has a session on this device to resume. */
  canResume: boolean;
  /** Preselected when that session is large and its prompt cache has probably expired. */
  suggestNewSession: boolean;
  /** The size of that session, or null when unknown. */
  contextTokens: number | null;
}

/** The user's approval of a merge. */
export interface MergeAnswer {
  /** The commit message. */
  message: string;
  /**
   * What to do with `localEdits`: `combine` leaves them uncommitted beside the merged changes,
   * unchecked; `agent` adds them to the task's branch for its agent to reconcile, then the merge
   * is approved again. Without a choice, such edits stop the merge.
   */
  edits?: "combine" | "agent";
  /** For the turn that resolves conflicts or edits; without it, the task's usual turn. */
  resolve?: ResolveTurn;
}

/** A merge waiting for the user's approval. */
export interface MergeRequest {
  id: number;
  /** The task's title. */
  title: string;
  target: string;
  projectPath: string;
  /** Runs before the merge lands; empty runs nothing. */
  checkCommand: string;
  /** The suggested commit message. */
  message: string;
  /**
   * Files a test merge says will conflict, or null when Git can't test one. Approving with any,
   * or untested, lets the task's agent resolve conflicts in a new turn.
   */
  conflicts: string[] | null;
  /** Every directory that would change, the project folder first. The fields above are the first one's. */
  directories: MergeDirectory[];
  /** Null when the turn can't be changed, such as for an agent that can't start over. */
  agent?: MergeAgent | null;
}

/** The journal as edited in a pane. */
export interface JournalEdit {
  text: string;
  /** The journal's text when the edit began. */
  previous: string;
}

export interface JournalSave {
  /** False when the file no longer held the edit's `previous` text, so nothing was written. */
  saved: boolean;
  /** The file's text now. */
  text: string;
}

/** A feedback message, with an email only when the user wants a reply. */
export interface Feedback {
  message: string;
  email: string | null;
}

export interface CreateBranchRequest {
  id: string;
  branch: string;
  from: string;
  directory?: string;
}

export interface SetEpicBranchRequest {
  id: string;
  /** Null leaves the branch in Git but stops using it for the epic. */
  branch: string | null;
}

export interface SearchTasksRequest {
  agent: SearchAgent;
  query: string;
  /** The tasks to search, such as those in the filtered project. */
  taskIds: string[];
}

/** What the preload exposes as `window.bottleneck`. */
/** Whether Claude Code and Codex sessions in the user's own terminal show on the board. */
export interface TerminalTracking {
  enabled: boolean;
  /** Why it can't be changed here, or null. */
  blocked: { reason: string; help?: { label: string; url: string } } | null;
}

export interface BottleneckBridge {
  /** Reads terminal tracking, after turning it on or off when `enabled` is given. */
  terminalTracking(enabled?: boolean): Promise<TerminalTracking>;
  invoke(request: ApiRequest): Promise<InvokeResult>;
  pickFolder(): Promise<string | null>;
  /** Lets the user select several folders. Empty when they cancel. */
  pickFolders(): Promise<string[]>;
  projectPaths(projectId: string): Promise<ProjectPaths | null>;
  resumeEstimate(taskId: string, provider: ResumeProvider): Promise<ResumeEstimate | null>;
  /** Null when the task has no turn to continue from. */
  switchOptions(request: SwitchOptionsRequest): Promise<SwitchOptions | null>;
  compactContext(taskId: string): Promise<void>;
  /** Sends the request as a reply. The drafts appear once the agent has answered it. */
  delegate(request: DelegateRequest): Promise<void>;
  createBranch(request: CreateBranchRequest): Promise<TaskChanges>;
  /** Renames the epic's branch if it has one. Otherwise uses the named branch, or creates it. */
  setEpicBranch(request: SetEpicBranchRequest): Promise<Epic>;
  /**
   * True when the shell should open the link in Files. With `where`, main always opens the
   * file outside the app and returns false.
   */
  openFile(taskId: string, href: string, where?: OpenFileWhere): Promise<boolean>;
  listFiles(request: ListFilesRequest): Promise<FileEntry[]>;
  readFileDocument(request: ReadFilesRequest): Promise<FileDocument>;
  saveFileDocument(request: SaveFilesRequest): Promise<void>;
  onDevelopmentRebuild(listener: (building: boolean) => void): () => void;
  onCloseRequest(listener: () => void): () => void;
  onAboutRequest(listener: () => void): () => void;
  onMergeRequest(listener: (request: MergeRequest) => void): () => void;
  /** Approves a merge, or cancels it with null. */
  answerMerge(id: number, answer: MergeAnswer | null): Promise<void>;
  submitFeedback(feedback: Feedback): Promise<void>;
  /** Adds a note to the top of the journal. */
  addNote(text: string): Promise<void>;
  /** The journal's text with the newest notes first, which is empty until the first note. */
  readJournal(): Promise<string>;
  saveJournal(edit: JournalEdit): Promise<JournalSave>;
  /** Asks the agent which tasks the query means. Returns their IDs, best first. */
  searchTasks(request: SearchTasksRequest): Promise<string[]>;
  /** Asks, stops, or lists a task's side questions. Returns all of them, oldest chat first. */
  sideChat(request: SideChatRequest): Promise<SideChat[]>;
  /** Controls a Browser pane's page. Results depend on the action; see `registerBrowser`. */
  browser(request: BrowserRequest): Promise<unknown>;
  onBrowserEvent(listener: (event: BrowserEvent) => void): () => void;
  listMods(): Promise<ModCatalog>;
  invokeMod(modId: string, request: unknown): Promise<InvokeResult>;
  saveMod(mod: ModPackage, replace: boolean): Promise<void>;
  deleteMod(modId: string): Promise<void>;
  configureMods(request: ModSettingsRequest): Promise<void>;
  /** `paneId` names the Workspace pane whose last folder the bundled Terminal reopens in. */
  modTerminal(
    modId: string,
    frame: string,
    request: TerminalRequest,
    paneId?: string,
  ): Promise<InvokeResult>;
  releaseModTerminalFrame(frame: string): Promise<void>;
  onModsChanged(listener: () => void): () => void;
}
