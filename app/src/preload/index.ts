import { contextBridge, ipcRenderer } from "electron";

import {
  ABOUT_REQUEST_CHANNEL,
  BROWSER_CHANNEL,
  BROWSER_EVENT_CHANNEL,
  RESUME_CHANNEL,
  SWITCH_OPTIONS_CHANNEL,
  CLOSE_REQUEST_CHANNEL,
  COMPACT_CONTEXT_CHANNEL,
  DELEGATE_CHANNEL,
  CREATE_BRANCH_CHANNEL,
  SET_EPIC_BRANCH_CHANNEL,
  DEV_REBUILD_CHANNEL,
  ADD_NOTE_CHANNEL,
  READ_JOURNAL_CHANNEL,
  SAVE_JOURNAL_CHANNEL,
  SEARCH_TASKS_CHANNEL,
  SIDE_CHAT_CHANNEL,
  FEEDBACK_CHANNEL,
  INVOKE_CHANNEL,
  MERGE_ANSWER_CHANNEL,
  MERGE_REQUEST_CHANNEL,
  OPEN_FILE_CHANNEL,
  FILES_LIST_CHANNEL,
  FILES_READ_CHANNEL,
  FILES_SAVE_CHANNEL,
  PICK_FOLDER_CHANNEL,
  PICK_FOLDERS_CHANNEL,
  TERMINAL_TRACKING_CHANNEL,
  PROJECT_PATHS_CHANNEL,
  MOD_LIST_CHANNEL,
  MOD_INVOKE_CHANNEL,
  MOD_CHANGED_CHANNEL,
  MOD_SAVE_CHANNEL,
  MOD_DELETE_CHANNEL,
  MOD_SETTINGS_CHANNEL,
  MOD_TERMINAL_CHANNEL,
  MOD_TERMINAL_RELEASE_CHANNEL,
  type MergeRequest,
  type BottleneckBridge,
} from "../shared/ipc.js";
import type { BrowserEvent } from "../shared/browser.js";

const bridge: BottleneckBridge = {
  listMods: () => ipcRenderer.invoke(MOD_LIST_CHANNEL),
  saveMod: (mod, replace) => ipcRenderer.invoke(MOD_SAVE_CHANNEL, mod, replace),
  deleteMod: (modId) => ipcRenderer.invoke(MOD_DELETE_CHANNEL, modId),
  configureMods: (request) => ipcRenderer.invoke(MOD_SETTINGS_CHANNEL, request),
  modTerminal: (modId, frame, request, paneId) =>
    ipcRenderer.invoke(MOD_TERMINAL_CHANNEL, modId, frame, request, paneId),
  releaseModTerminalFrame: (frame) => ipcRenderer.invoke(MOD_TERMINAL_RELEASE_CHANNEL, frame),
  invokeMod: (modId, request) => ipcRenderer.invoke(MOD_INVOKE_CHANNEL, modId, request),
  onModsChanged: (listener) => {
    const receive = () => listener();
    ipcRenderer.on(MOD_CHANGED_CHANNEL, receive);
    return () => {
      ipcRenderer.removeListener(MOD_CHANGED_CHANNEL, receive);
    };
  },
  invoke: (request) => ipcRenderer.invoke(INVOKE_CHANNEL, request),
  pickFolder: () => ipcRenderer.invoke(PICK_FOLDER_CHANNEL),
  pickFolders: () => ipcRenderer.invoke(PICK_FOLDERS_CHANNEL),
  terminalTracking: (enabled) => ipcRenderer.invoke(TERMINAL_TRACKING_CHANNEL, enabled),
  projectPaths: (projectId) => ipcRenderer.invoke(PROJECT_PATHS_CHANNEL, projectId),
  resumeEstimate: (taskId, provider) => ipcRenderer.invoke(RESUME_CHANNEL, taskId, provider),
  switchOptions: (request) => ipcRenderer.invoke(SWITCH_OPTIONS_CHANNEL, request),
  compactContext: (taskId) => ipcRenderer.invoke(COMPACT_CONTEXT_CHANNEL, taskId),
  delegate: (request) => ipcRenderer.invoke(DELEGATE_CHANNEL, request),
  createBranch: (request) => ipcRenderer.invoke(CREATE_BRANCH_CHANNEL, request),
  setEpicBranch: (request) => ipcRenderer.invoke(SET_EPIC_BRANCH_CHANNEL, request),
  openFile: (taskId, href, where) => ipcRenderer.invoke(OPEN_FILE_CHANNEL, taskId, href, where),
  listFiles: (request) => ipcRenderer.invoke(FILES_LIST_CHANNEL, request),
  readFileDocument: (request) => ipcRenderer.invoke(FILES_READ_CHANNEL, request),
  saveFileDocument: (request) => ipcRenderer.invoke(FILES_SAVE_CHANNEL, request),
  submitFeedback: (feedback) => ipcRenderer.invoke(FEEDBACK_CHANNEL, feedback),
  addNote: (text) => ipcRenderer.invoke(ADD_NOTE_CHANNEL, text),
  readJournal: () => ipcRenderer.invoke(READ_JOURNAL_CHANNEL),
  saveJournal: (edit) => ipcRenderer.invoke(SAVE_JOURNAL_CHANNEL, edit),
  searchTasks: (request) => ipcRenderer.invoke(SEARCH_TASKS_CHANNEL, request),
  sideChat: (request) => ipcRenderer.invoke(SIDE_CHAT_CHANNEL, request),
  browser: (request) => ipcRenderer.invoke(BROWSER_CHANNEL, request),
  onBrowserEvent: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, event: BrowserEvent) => listener(event);
    ipcRenderer.on(BROWSER_EVENT_CHANNEL, receive);
    return () => {
      ipcRenderer.removeListener(BROWSER_EVENT_CHANNEL, receive);
    };
  },
  answerMerge: (id, answer) => ipcRenderer.invoke(MERGE_ANSWER_CHANNEL, id, answer),
  onMergeRequest: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, request: MergeRequest) => listener(request);
    ipcRenderer.on(MERGE_REQUEST_CHANNEL, receive);
    return () => {
      ipcRenderer.removeListener(MERGE_REQUEST_CHANNEL, receive);
    };
  },
  onDevelopmentRebuild: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, building: unknown) => {
      if (typeof building === "boolean") listener(building);
    };
    ipcRenderer.on(DEV_REBUILD_CHANNEL, receive);
    return () => {
      ipcRenderer.removeListener(DEV_REBUILD_CHANNEL, receive);
    };
  },
  onCloseRequest: (listener) => {
    const receive = () => listener();
    ipcRenderer.on(CLOSE_REQUEST_CHANNEL, receive);
    return () => {
      ipcRenderer.removeListener(CLOSE_REQUEST_CHANNEL, receive);
    };
  },
  onAboutRequest: (listener) => {
    const receive = () => listener();
    ipcRenderer.on(ABOUT_REQUEST_CHANNEL, receive);
    return () => {
      ipcRenderer.removeListener(ABOUT_REQUEST_CHANNEL, receive);
    };
  },
};

contextBridge.exposeInMainWorld("bottleneck", bridge);
