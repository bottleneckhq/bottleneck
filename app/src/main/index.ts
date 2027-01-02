import { mkdirSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { app, BrowserWindow, dialog } from "electron";

import type { Task } from "#schema";

import { openDatabase, type Database } from "./db/connection.js";
import { copyDataFolder, databaseFile } from "./db/data-folder.js";
import { migrate } from "./db/migrate.js";
import { migrations } from "./db/migrations/index.js";
import { createHandlers } from "./handlers.js";
import { createSystemMetrics } from "./system/metrics.js";
import { createUsageHistory } from "./usage/history.js";
import { createModelPrices } from "./usage/prices.js";
import { createUsageReports, sessionTasks } from "./usage/report.js";
import { registerIpc } from "./ipc/register.js";
import { getOrCreateDeviceId } from "./repositories/meta.js";
import { createEventsRepository } from "./repositories/events.js";
import { createProjectsService } from "./services/projects.js";
import { createSettingsService } from "./services/settings.js";
import { createTasksService } from "./services/tasks.js";
import { createBoardService } from "./services/board.js";
import { createTaskRepliesService } from "./services/task-replies.js";
import { createAttachmentsService } from "./services/attachments.js";
import { prepareImage } from "./attachment-images.js";
import { isTrustedAppUrl } from "./security.js";
import { systemNotificationsSetting } from "../shared/notifications.js";
import { registerPermissions } from "./permissions.js";
import { registerBrowser } from "./browser.js";
import { createMergeConfirmation } from "./merge-confirmation.js";
import { isBackgroundLaunch } from "./background-launch.js";
import { createTerminalTracking } from "./terminal-tracking.js";
import { createMainWindow } from "./window.js";
import { registerAppMenu } from "./app-menu.js";
import { searchTasksWithAgent } from "./agents/agent-search.js";
import { discoverClaude, modelDiscovery, type DiscoverableProvider } from "./agents/catalog.js";
import { codexSessionAdapter } from "./agents/codex-session.js";
import { claudeAdapter } from "./agents/claude.js";
import { mergeAgent } from "./execution/merge-agent.js";
import { freshStartAt, savedCache } from "./execution/resume-cache.js";
import { readCodexCacheEstimate } from "./agents/codex-resume.js";
import { readClaudeCacheEstimate, readClaudeModel } from "./agents/claude-resume.js";
import { openCodeAdapter } from "./agents/opencode.js";
import { antigravityAdapter } from "./agents/antigravity.js";
import { grokAdapter } from "./agents/grok.js";
import { pinClaudeAliases } from "./execution/claude-aliases.js";
import { createSideChats, type SideChats } from "./execution/side-chats.js";
import { createDispatcher, type Dispatcher } from "./execution/dispatcher.js";
import { createExecutionStore } from "./execution/store.js";
import { createSwitchOptions } from "./execution/switch-options.js";
import { taskTurnState } from "./execution/task-turn.js";
import { createExecutionPermissions } from "./execution/permissions.js";
import { createConversationsService } from "./services/conversations.js";
import { createDelegationRequests } from "./services/delegation.js";
import { createEpicsService } from "./services/epics.js";
import { createWorkspaces } from "./execution/workspaces.js";
import {
  buildDevelopmentApp,
  createDevelopmentRebuild,
  isDevelopmentRebuildShortcut,
} from "./development-rebuild.js";
import { DEV_REBUILD_CHANNEL, MERGE_REQUEST_CHANNEL, type ResumeProvider } from "../shared/ipc.js";
import { terminalFolderKey } from "../shared/terminal.js";
import { createModRegistry } from "./mods/registry.js";
import { registerMods } from "./mods/register.js";
import { createPaneFolders } from "./mods/pane-folders.js";
import { createModTerminals, terminalFolder } from "./mods/terminal.js";
import { projectDirectoryPath } from "./project-directories.js";
import { prepareBotFolder } from "./bot.js";
import { ensureGeneralProject, moveGeneralFolder, writeGeneralInstructions } from "./general.js";
import { journalFile } from "./journal.js";
import { createBrowserReviewImport } from "./browser-review/import.js";
import { runBrowserReviewHost } from "./browser-review/host.js";
import { browserHostFlag, browserReviewRegistration } from "./browser-review/registration.js";
import { startBrowserReviewServer } from "./browser-review/server.js";
import icon from "../../resources/icon.png?asset";

const browserHostIndex = process.argv.indexOf(browserHostFlag);
// BOTTLENECK_USER_DATA points the app at a separate data folder, e.g. for development or tests.
const userData = process.env["BOTTLENECK_USER_DATA"] ?? join(app.getPath("appData"), "Bottleneck");
if (browserHostIndex === -1) {
  app.setName("Bottleneck");
  mkdirSync(userData, { recursive: true });
  app.setPath("userData", userData);
}

const here = fileURLToPath(new URL(".", import.meta.url));
const rendererFile = join(here, "../renderer/index.html");
// electron-vite sets this in development. A packaged app ignores it, so the environment
// can never point the window (and its API access) at another page.
const devServerUrl = app.isPackaged ? undefined : process.env["ELECTRON_RENDERER_URL"];
const isTrustedUrl = (url: string) =>
  isTrustedAppUrl(url, devServerUrl, pathToFileURL(rendererFile).href);

let database: Database | undefined;
let dispatcher: Dispatcher | undefined;
let sideChats: SideChats | undefined;
let shutdown: Promise<void> | undefined;
let stopped = false;
const browserBackground = process.argv.includes("--browser-review-background");
// Read before start() sets BOTTLENECK_HOOKS for the agents this app runs.
const backgroundLaunch = isBackgroundLaunch(process.env, app.isPackaged);
let wantsWindow = !browserBackground;
let revealWindow: (() => Promise<void>) | undefined;
let openingWindow: Promise<void> | undefined;
let stopBrowserReview: (() => void) | undefined;

async function start(): Promise<void> {
  // The app tracks the agents it runs, so the CLI's hooks ignore them.
  process.env["BOTTLENECK_HOOKS"] = "off";
  // Shared with the CLI, and outside the app's own folder, which uninstallers can delete.
  const dataFolder =
    process.env["BOTTLENECK_USER_DATA"] ?? join(app.getPath("home"), ".bottleneck", "data");
  if (dataFolder !== userData) copyDataFolder(userData, dataFolder);
  const db = openDatabase(join(dataFolder, databaseFile));
  database = db;
  migrate(db, migrations);
  const deviceId = getOrCreateDeviceId(db);
  const attachments = createAttachmentsService(
    db,
    deviceId,
    join(dataFolder, "attachments"),
    prepareImage,
  );
  try {
    attachments.prune();
  } catch (error) {
    console.error("Could not remove old unused images", error);
  }
  const tasks = createTasksService(db, deviceId, Date.now, attachments);
  const settings = createSettingsService(db, deviceId);
  const bottleneckRoot = join(app.getPath("home"), ".bottleneck");
  // Worktrees are beside General's folder, so their agents don't load its CLAUDE.md.
  const generalRoot = join(bottleneckRoot, "app");
  const userRoot = process.env["BOTTLENECK_MODS_DIR"] ?? join(generalRoot, "mods");
  const instructionPaths = {
    journal: join(generalRoot, journalFile),
    mods: userRoot,
    modGuide: join(generalRoot, "mod-authoring.md"),
  };
  // General is a convenience; a folder or file error is logged rather than blocking startup.
  try {
    await moveGeneralFolder(bottleneckRoot, generalRoot);
    await ensureGeneralProject(db, deviceId, { root: generalRoot, mods: userRoot });
    await writeGeneralInstructions(generalRoot, instructionPaths);
  } catch (error) {
    console.error("Could not prepare the General project", error);
  }
  // Without its folder, the bot runs in General's.
  const botFolder = await prepareBotFolder(
    join(bottleneckRoot, "bots", "bot"),
    instructionPaths,
  ).catch((error: unknown) => {
    console.error("Could not prepare the bot's folder", error);
    return null;
  });
  const executablePath = (provider: string) => {
    const path = db
      .prepare(
        "SELECT executable_path FROM cli_executable_device_local WHERE device_id = ? AND provider = ?",
      )
      .get(deviceId, provider)?.["executable_path"];
    return typeof path === "string" ? path : undefined;
  };
  // Before the window loads, so it never holds or saves back an old alias.
  try {
    await pinClaudeAliases(db, tasks, settings, () =>
      discoverClaude(executablePath("claude"), undefined, 5_000),
    );
  } catch (error) {
    console.error("Could not replace saved Claude aliases with exact versions", error);
  }
  const replies = createTaskRepliesService(db, deviceId, tasks, Date.now, attachments);
  const board = createBoardService(db, deviceId, settings, tasks, replies);
  const execution = createExecutionStore(
    db,
    deviceId,
    tasks,
    settings,
    Date.now,
    attachments,
    botFolder,
    board.agentFinished,
  );
  const permissions = createExecutionPermissions(db, tasks, settings, execution);
  const workspaces = createWorkspaces({
    db,
    deviceId,
    tasks,
    settings,
    replies,
    root: process.env["BOTTLENECK_WORKTREES_DIR"] ?? join(bottleneckRoot, "worktrees"),
    onChange: () => dispatchQueued(),
  });
  const adapters = {
    codex: codexSessionAdapter,
    claude: claudeAdapter,
    grok: grokAdapter,
    antigravity: antigravityAdapter,
    opencode: openCodeAdapter,
  };
  const taskDispatcher = createDispatcher(
    execution,
    adapters,
    console.error,
    permissions,
    workspaces,
  );
  dispatcher = taskDispatcher;
  const sideQuestions = createSideChats({
    db,
    deviceId,
    store: execution,
    adapters,
    folders(taskId) {
      const extra = workspaces.extraFolders(taskId)?.directories;
      return { folder: workspaces.folder(taskId), ...(extra && { extra }) };
    },
  });
  sideChats = sideQuestions;

  // Work queued during startup waits for dispatcher.start(), which recovers old runs first.
  let dispatching = false;
  const dispatchQueued = () => {
    if (dispatching) dispatcher?.tick();
  };

  const projects = createProjectsService(db, deviceId);
  const merges = createMergeConfirmation();
  const modelPrices = createModelPrices(join(userData, "model-prices.json"));
  const usageReports = createUsageReports(
    modelPrices,
    () =>
      sessionTasks(
        [...execution.runs.list(), ...sideQuestions.sessions()],
        tasks.list({}).filter((task) => !task.conversation),
      ),
    createUsageHistory(db, deviceId),
  );
  const discoverModels = (provider: DiscoverableProvider) =>
    modelDiscovery[provider](executablePath(provider));
  const requestDelegation = createDelegationRequests(
    tasks,
    settings,
    permissions,
    replies,
    discoverModels,
  );
  const handlers = createHandlers({
    appVersion: app.getVersion(),
    discoverModels,
    projects,
    tasks,
    settings,
    events: createEventsRepository(db),
    runs: execution.runs,
    permissions,
    replies,
    attachments,
    workspaces,
    board,
    epics: createEpicsService(db, deviceId, tasks),
    conversations: createConversationsService(db, deviceId, tasks, replies),
    usageReports,
    systemMetrics: createSystemMetrics({ agentProcesses: taskDispatcher.agentProcesses }),
    async confirmMerge(details) {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window || window.isDestroyed() || !window.isVisible()) return null;
      // Without it the merge can still be approved, only with the task's usual turn.
      const agent = await readMergeAgent(details.taskId).catch((error: unknown) => {
        console.error("Could not read the task's agent for a merge", error);
        return null;
      });
      return merges.ask({ ...details, agent }, (request) =>
        window.webContents.send(MERGE_REQUEST_CHANNEL, request),
      );
    },
    onTasksChanged: dispatchQueued,
  });
  const browserReview = browserReviewRegistration({
    appData: app.getPath("appData"),
    userData,
    appPath: app.getAppPath(),
    electron: process.execPath,
    packaged: app.isPackaged,
  });
  const importReview = createBrowserReviewImport({
    db,
    projects,
    tasks,
    attachments,
    onQueued: dispatchQueued,
  });
  if (process.platform === "darwin") {
    try {
      if (browserReview.restore())
        stopBrowserReview = await startBrowserReviewServer(userData, importReview);
    } catch (error) {
      console.error("Could not start the browser review connection", error);
    }
  }
  let managingBrowserReview = false;
  async function manageBrowserExtension(window: BrowserWindow) {
    if (managingBrowserReview) return;
    managingBrowserReview = true;
    try {
      if (browserReview.connected() && stopBrowserReview) {
        const { response } = await dialog.showMessageBox(window, {
          message: "The browser extension is connected",
          detail:
            "Use Review → Create & Queue in Bottleneck Page Review to send a task from Chrome or Brave.",
          buttons: ["Done", "Disconnect", "Reconnect"],
          cancelId: 0,
        });
        if (response === 0) return;
        if (response === 1) {
          browserReview.disconnect();
          stopBrowserReview();
          stopBrowserReview = undefined;
          return;
        }
      } else {
        const { response } = await dialog.showMessageBox(window, {
          message: "Connect Bottleneck Page Review?",
          detail:
            "The Chrome or Brave extension can send page reviews to a project on this Mac and queue them with your saved defaults.",
          buttons: ["Connect", "Cancel"],
          cancelId: 1,
        });
        if (response !== 0) return;
      }
      browserReview.pair();
      stopBrowserReview ??= await startBrowserReviewServer(userData, importReview);
      await dialog.showMessageBox(window, {
        message: "Browser extension connected",
        detail: "Open Bottleneck Page Review in Chrome or Brave to create and queue a task.",
      });
    } catch (error) {
      console.error("Could not connect the browser extension", error);
      if (!window.isDestroyed())
        await dialog.showMessageBox(window, {
          type: "error",
          message: "Could not connect the browser extension",
          detail:
            error instanceof Error ? error.message : "Try again from the Bottleneck app menu.",
        });
    } finally {
      managingBrowserReview = false;
    }
  }
  /** What a session's last request cached, from the database or else the agent's own log. */
  async function readCache(task: Task, provider: ResumeProvider, sessionId: string) {
    let cache = savedCache(db, task.id, deviceId, provider, sessionId);
    if (provider === "codex" && cache === undefined)
      cache = await readCodexCacheEstimate(sessionId);
    if (
      provider === "claude" &&
      (cache === undefined ||
        (cache && "recacheTokens" in cache && cache.recacheTokens && cache.expiresAt === null))
    ) {
      const cwd =
        workspaces.folder(task.id) ?? projects.localPaths(task.projectId)?.repoPath ?? null;
      const fallback = await readClaudeCacheEstimate(sessionId, cwd);
      if (
        !cache ||
        (fallback?.contextTokens === cache.contextTokens && fallback.expiresAt !== null)
      )
        cache = fallback;
    }
    return cache ?? null;
  }
  function readMergeAgent(taskId: string) {
    return mergeAgent(db, deviceId, tasks.get(taskId), readCache, Date.now());
  }
  // A test copy may change the CLI and agent settings only in a home folder of its own.
  const testCopy = backgroundLaunch || Boolean(process.env["BOTTLENECK_USER_DATA"]);
  const terminalTracking = createTerminalTracking({
    checkout: app.isPackaged ? null : join(app.getAppPath(), ".."),
    allowed: !testCopy || homedir() !== userInfo().homedir,
  });
  revealWindow = async () => {
    // A packaged macOS app takes its Dock icon from the bundle; until then, set it here.
    if (process.platform === "darwin" && !app.isPackaged) app.dock?.setIcon(icon);
    const window = createMainWindow({
      preloadPath: join(here, "../preload/index.cjs"),
      icon,
      isTrustedUrl,
      background: backgroundLaunch,
    });
    registerPermissions(
      window,
      isTrustedUrl,
      () => settings.get(systemNotificationsSetting)?.value === true,
    );
    registerAppMenu(
      window,
      process.platform === "darwin" ? () => void manageBrowserExtension(window) : undefined,
    );
    let onDevelopmentRebuild: (() => void) | undefined;
    if (!app.isPackaged) {
      const rebuild = createDevelopmentRebuild({
        isIdle: () => dispatcher?.isIdle() === true && sideQuestions.isIdle(),
        build: () => buildDevelopmentApp(app.getAppPath()),
        restart: () => {
          // electron-vite exits with its original child. Relaunch against the
          // freshly built renderer rather than the departing development server.
          delete process.env["ELECTRON_RENDERER_URL"];
          // This app set it for its agents. Kept, it would reopen the user's copy in the background.
          if (!backgroundLaunch) delete process.env["BOTTLENECK_HOOKS"];
          app.relaunch({
            execPath: process.execPath,
            args: [
              app.getAppPath(),
              ...process.argv.slice(2).filter((arg) => arg !== "--browser-review-background"),
            ],
          });
          app.quit();
        },
        setBuilding: (building) => {
          if (window.isDestroyed()) return;
          window.setProgressBar(building ? 2 : -1);
          window.webContents.send(DEV_REBUILD_CHANNEL, building);
        },
      });
      const rebuildFromShortcut = () => {
        void rebuild().catch((error: unknown) => {
          if (!window.isDestroyed())
            void dialog.showMessageBox(window, {
              type: "error",
              title: "Could not rebuild Bottleneck",
              message: error instanceof Error ? error.message : "The development rebuild failed.",
            });
        });
      };
      onDevelopmentRebuild = rebuildFromShortcut;
      window.webContents.on("before-input-event", (event, input) => {
        if (!isDevelopmentRebuildShortcut(input)) return;
        event.preventDefault();
        rebuildFromShortcut();
      });
    }
    registerBrowser(window, isTrustedUrl, app.getVersion(), backgroundLaunch, onDevelopmentRebuild);
    let agentSearch: AbortController | null = null;
    registerIpc(
      handlers,
      window,
      isTrustedUrl,
      projects,
      tasks,
      workspaces,
      merges,
      async (id, provider) => {
        const task = tasks.get(id);
        if (
          task.deletedAt !== null ||
          task.status === "queued" ||
          task.status === "working" ||
          execution.runs.list({ taskId: id, activeOnly: true }).length > 0
        )
          return null;
        const turn = taskTurnState(db, id, deviceId, provider);
        if (!turn.sessionId) return null;
        const cache = await readCache(task, provider, turn.sessionId);
        if (!cache) return null;
        const freshAt = task.conversation
          ? freshStartAt(db, id, deviceId, provider, turn.sessionId)
          : null;
        return { retryResumes: turn.continuation, cache, freshAt };
      },
      createSwitchOptions(db, deviceId, tasks, settings, modelPrices, readCache),
      taskDispatcher.compact,
      async (request) => {
        await requestDelegation(request);
        dispatchQueued();
      },
      instructionPaths.journal,
      ({ agent, query, taskIds }) => {
        // Only the newest search has anyone waiting for it.
        agentSearch?.abort();
        agentSearch = new AbortController();
        const wanted = new Set(taskIds);
        return searchTasksWithAgent(
          agent,
          query,
          tasks.list().filter((task) => wanted.has(task.id)),
          { executable: executablePath(agent.provider), signal: agentSearch.signal },
        );
      },
      sideQuestions.handle,
      (enabled) =>
        enabled === undefined ? terminalTracking.status() : terminalTracking.set(enabled),
    );
    const bundledRoot = join(here, "../mods");
    await registerMods({
      registry: createModRegistry({
        bundledRoot,
        userRoot,
        handlers,
        deleteModData: settings.deleteModData,
        settings,
        deviceId,
        terminals: createModTerminals(
          (id, directory) => {
            const paths = projects.get(id)?.deletedAt === null ? projects.localPaths(id) : null;
            return paths ? projectDirectoryPath(paths, directory) : undefined;
          },
          () =>
            terminalFolder(
              settings.get({ scope: "app", projectId: null, key: terminalFolderKey })?.value,
            ),
          createPaneFolders(settings, deviceId),
        ),
      }),
      window,
      isTrustedUrl,
      roots: app.isPackaged ? [userRoot] : [bundledRoot, userRoot],
    });
    if (devServerUrl) await window.loadURL(devServerUrl);
    else await window.loadFile(rendererFile);
  };
  if (wantsWindow) await (openingWindow ??= revealWindow());
  else app.dock?.hide();
  // An app run from source keeps the installed CLI up to date.
  void terminalTracking.keepCurrent().then(
    (update) => {
      if (update?.result === "updated") console.log("Updated the Bottleneck CLI");
      if (update?.result === "kept")
        console.warn(`Did not update the Bottleneck CLI: ${update.reason}`);
    },
    (error: unknown) => console.error("Could not update the Bottleneck CLI", error),
  );
  // Before any agent starts, so a task from an older version resumes on the model it last used.
  try {
    for (const entry of execution.unrecordedClaudeModels()) {
      const { task, run, sessionId } = entry;
      const cwd = workspaces.folder(task.id) ?? projects.localPaths(task.projectId)?.repoPath;
      const model = entry.model ?? (sessionId && (await readClaudeModel(sessionId, cwd ?? null)));
      if (model) execution.recordClaudeModel(run, model);
    }
  } catch (error) {
    console.error("Could not record the models older Claude tasks used", error);
  }
  // A failed window load exits the app, so agents must not be running before this point.
  dispatching = true;
  taskDispatcher.start();
  const saveUsage = () => {
    // Quitting closes the database.
    if (database)
      usageReports.save().catch((error) => console.error("Could not save usage", error));
  };
  // Not while the app is still starting. Claude Code deletes logs after 30 days by default.
  setTimeout(saveUsage, 30_000);
  setInterval(saveUsage, 6 * 60 * 60 * 1000);
}

// One process owns this device's database and dispatcher.
if (browserHostIndex !== -1) {
  void app
    .whenReady()
    .then(async () => {
      app.dock?.hide();
      await runBrowserReviewHost(
        process.argv[browserHostIndex + 1] ?? "",
        process.argv[browserHostIndex + 2],
      );
      app.exit(0);
    })
    .catch((error: unknown) => {
      console.error("Browser review host failed", error);
      app.exit(1);
    });
} else if (!app.requestSingleInstanceLock({ background: backgroundLaunch })) {
  app.quit();
} else {
  void app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      console.error("Bottleneck could not start", error);
      database?.close();
      database = undefined;
      if (!browserBackground && !backgroundLaunch)
        dialog.showErrorBox("Bottleneck could not start", "Check the app logs for details.");
      app.exit(1);
    });
}

function focusMainWindow(): void {
  wantsWindow = true;
  if (!revealWindow) return;
  void (openingWindow ??= revealWindow()).then(() => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) return;
    if (browserBackground) void app.dock?.show().catch(console.error);
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }, console.error);
}

app.on("second-instance", (_event, args, _folder, data) => {
  // An agent's copy that shares this data folder must not bring the user's window forward.
  if ((data as { background?: boolean } | null)?.background) return;
  if (!args.includes("--browser-review-background")) focusMainWindow();
});

app.on("will-quit", () => {
  stopBrowserReview?.();
  database?.close();
  database = undefined;
});

app.on("before-quit", (event) => {
  if (stopped || !dispatcher) return;
  stopBrowserReview?.();
  stopBrowserReview = undefined;
  event.preventDefault();
  shutdown ??= Promise.all([dispatcher.stop(), sideChats?.stop()])
    .then(() => {
      stopped = true;
      app.quit();
    })
    .catch((error: unknown) => {
      console.error("Could not finish stopping Codex", error);
      shutdown = undefined;
      if (!backgroundLaunch && (!browserBackground || BrowserWindow.getAllWindows().length)) {
        dialog.showErrorBox(
          "Could not finish stopping Codex",
          "Check the app logs, then quit again.",
        );
      }
    });
});
// electron-vite terminates the main process when rebuilding it.
process.once("SIGTERM", () => app.quit());

app.on("window-all-closed", () => app.quit());
