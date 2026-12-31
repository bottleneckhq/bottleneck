import {
  ipcMain,
  net,
  session,
  shell,
  WebContentsView,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron";

import {
  browserPartition,
  browserRequestSchema,
  forwardedShortcut,
  isBrowsableUrl,
  isLocalFileUrl,
  isModDocsUrl,
  modDocsUrl,
  type BrowserEvent,
  type BrowserState,
} from "../shared/browser.js";
import { BROWSER_CHANNEL, BROWSER_EVENT_CHANNEL } from "../shared/ipc.js";
import { isDevelopmentRebuildShortcut } from "./development-rebuild.js";
import { resolveFileLink } from "./file-links.js";
import { modDocumentationHtml } from "./mod-documentation.js";
import { isAllowedExternalUrl, isTrustedAppSender } from "./security.js";

/** Chromium's code for a navigation the page or user replaced; it isn't a failure. */
const abortedLoad = -3;
const maxSnapshotEdge = 1400;

/**
 * Electron lets a `file:` page read any other file through fetch, frames, workers, and JSON
 * imports, and it could then send what it read anywhere. This policy leaves those to the web.
 * Workers and blank frames inherit it. Styles, scripts, images, and media still load from disk.
 */
const webSources = "http: https: ws: wss: data: blob:";
const localFilePolicy = [
  `connect-src ${webSources}`,
  `frame-src ${webSources}`,
  `object-src ${webSources}`,
  "worker-src data: blob:",
].join("; ");

async function serveLocalFile(request: Request): Promise<Response> {
  if (!isLocalFileUrl(request.url)) return Response.error();
  try {
    const file = await net.fetch(request, { bypassCustomProtocolHandlers: true });
    const headers = new Headers(file.headers);
    headers.set("Content-Security-Policy", localFilePolicy);
    return new Response(file.body, { status: file.status, headers });
  } catch {
    return Response.error();
  }
}

/**
 * The Browser pane's pages. Each is a `WebContentsView` that main places over its pane's page
 * area in the app window, because Electron recommends it over `<webview>` and it can later be
 * driven through the debugger. The shell reports where the pane is and hides the page while
 * its own menus or dialogs would be behind it. Pages share one persistent session, separate
 * from the app's, with no preload, Node, or permissions beyond writing the clipboard.
 */
export function registerBrowser(
  window: BrowserWindow,
  isTrustedUrl: (url: string) => boolean,
  appVersion: string,
  /** An agent launched this copy, so it must not take the keyboard from another app. */
  background: boolean,
  onDevelopmentRebuild?: () => void,
) {
  const views = new Map<string, WebContentsView>();
  const errors = new Map<string, string>();
  let docsDocumentUrl: string | undefined;
  // Counts show and hide requests, so a hide that finishes after a later show leaves it shown.
  const placements = new Map<string, number>();
  const pages = session.fromPartition(browserPartition);
  pages.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permission === "clipboard-sanitized-write"),
  );
  pages.setPermissionCheckHandler(
    (_contents, permission) => permission === "clipboard-sanitized-write",
  );

  pages.protocol.handle("file", serveLocalFile);

  const send = (event: BrowserEvent) => {
    if (!window.isDestroyed()) window.webContents.send(BROWSER_EVENT_CHANNEL, event);
  };

  /** On macOS, focusing a page also brings the whole app to the front. */
  function focus(contents: WebContents) {
    if (!background || window.isFocused()) contents.focus();
  }

  function state(id: string, contents: WebContents): BrowserState {
    const history = contents.navigationHistory;
    const url = contents.getURL();
    const address =
      docsDocumentUrl && (url === docsDocumentUrl || url.startsWith(`${docsDocumentUrl}#`))
        ? modDocsUrl + url.slice(docsDocumentUrl.length)
        : url;
    return {
      url: address,
      title: contents.getTitle(),
      canGoBack: history.canGoBack(),
      canGoForward: history.canGoForward(),
      loading: contents.isLoading(),
      error: errors.get(id) ?? null,
    };
  }

  function load(id: string, contents: WebContents, url: string) {
    if (!isBrowsableUrl(url)) throw new Error("Only web pages and local files can be opened.");
    if (isModDocsUrl(url)) {
      // Only main can substitute the built-in document. Its saved address has no file path
      // or per-launch port, and ordinary page navigation cannot load arbitrary data URLs.
      docsDocumentUrl ??= `data:text/html;charset=utf-8;base64,${Buffer.from(modDocumentationHtml(appVersion)).toString("base64")}`;
      url = docsDocumentUrl + url.slice(modDocsUrl.length);
    }
    errors.delete(id);
    // Failures arrive through did-fail-load, which explains them on the page.
    contents.loadURL(url).catch(() => {});
  }

  function create(id: string): WebContentsView {
    const view = new WebContentsView({
      webPreferences: {
        partition: browserPartition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        // A page that opens, reloads, or redirects must not take the keyboard from another pane.
        focusOnNavigation: false,
      },
    });
    view.setVisible(false);
    view.setBackgroundColor("#ffffff");
    const contents = view.webContents;
    const report = () => {
      if (!contents.isDestroyed()) send({ id, type: "state", state: state(id, contents) });
    };
    contents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) errors.delete(id);
    });
    contents.on("did-start-loading", report);
    contents.on("did-stop-loading", report);
    contents.on("did-navigate", report);
    contents.on("did-navigate-in-page", report);
    contents.on("page-title-updated", report);
    contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === abortedLoad) return;
      errors.set(
        id,
        isLocalFileUrl(url)
          ? "The file doesn't exist or can't be read."
          : description.replace(/^net::/, ""),
      );
      report();
    });
    contents.on("render-process-gone", () => {
      errors.set(id, "The page stopped responding. Reload to open it again.");
      report();
    });
    // Web pages stay on the web; only a local file can link to another. Links that open a window open here instead, since the pane has
    // no tabs; popups that need their opener, such as some sign-in flows, won't work.
    const canFollow = (url: string) =>
      isAllowedExternalUrl(url) || (isLocalFileUrl(url) && isLocalFileUrl(contents.getURL()));
    contents.on("will-navigate", (event) => {
      if (isModDocsUrl(event.url)) {
        event.preventDefault();
        // Chromium blocks links to data documents. Main can follow links between built-in
        // sections using the same stable address that the pane shows and saves.
        if (isModDocsUrl(state(id, contents).url)) load(id, contents, event.url);
      } else if (!canFollow(event.url)) event.preventDefault();
    });
    contents.on("will-redirect", (event) => {
      if (!isAllowedExternalUrl(event.url) || isModDocsUrl(event.url)) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (canFollow(url) && !isModDocsUrl(url)) load(id, contents, url);
      return { action: "deny" };
    });
    contents.on("focus", () => send({ id, type: "focus" }));
    contents.on("before-input-event", (event, input) => {
      if (onDevelopmentRebuild && isDevelopmentRebuildShortcut(input)) {
        event.preventDefault();
        onDevelopmentRebuild();
        return;
      }
      const command = process.platform === "darwin" ? input.meta : input.control;
      if (input.type !== "keyDown" || !command) return;
      if (input.alt) {
        if (input.code === "KeyI") {
          event.preventDefault();
          contents.toggleDevTools();
        }
        return;
      }
      // The app menu's Reload would reload Bottleneck rather than the page.
      if (input.code === "KeyR") {
        event.preventDefault();
        if (input.shift) contents.reloadIgnoringCache();
        else contents.reload();
        return;
      }
      const shortcut = forwardedShortcut(input);
      if (!shortcut) return;
      event.preventDefault();
      if (input.isAutoRepeat && ["b", "d", "j", "t"].includes(shortcut.key.toLowerCase())) return;
      // The shell can move focus only within its own page, so take the keyboard back for it.
      focus(window.webContents);
      send({ id, type: "shortcut", shortcut });
    });
    window.contentView.addChildView(view);
    views.set(id, view);
    return view;
  }

  function close(id: string) {
    const view = views.get(id);
    if (!view) return;
    views.delete(id);
    errors.delete(id);
    placements.delete(id);
    const contents = view.webContents;
    const focused = !contents.isDestroyed() && contents.isFocused();
    if (!window.isDestroyed()) {
      window.contentView.removeChildView(view);
      // Otherwise nothing in the window has the keyboard, and every key only beeps.
      if (focused) focus(window.webContents);
    }
    if (!contents.isDestroyed()) contents.close();
  }

  const closeAll = () => [...views.keys()].forEach(close);

  ipcMain.handle(BROWSER_CHANNEL, async (event: IpcMainInvokeEvent, input: unknown) => {
    if (
      !isTrustedAppSender(event.sender.id, event.senderFrame, window.webContents.id, isTrustedUrl)
    )
      throw new Error("The browser is only available in Bottleneck's window");
    const request = browserRequestSchema.parse(input);
    const { id } = request;
    if (request.action === "open") {
      const view = views.get(id) ?? create(id);
      if (request.url && !view.webContents.getURL()) load(id, view.webContents, request.url);
      return state(id, view.webContents);
    }
    if (request.action === "close") {
      close(id);
      return null;
    }
    const view = views.get(id);
    if (!view) throw new Error("This page is closed.");
    const contents = view.webContents;
    const history = contents.navigationHistory;
    const placement = (placements.get(id) ?? 0) + 1;
    if (request.action === "show" || request.action === "hide") placements.set(id, placement);
    switch (request.action) {
      case "navigate":
        load(id, contents, request.url);
        focus(contents);
        break;
      case "back":
        if (history.canGoBack()) history.goBack();
        break;
      case "forward":
        if (history.canGoForward()) history.goForward();
        break;
      case "reload":
        errors.delete(id);
        contents.reload();
        break;
      case "stop":
        contents.stop();
        break;
      case "focus":
        focus(contents);
        break;
      case "external": {
        const url = contents.getURL();
        if (isAllowedExternalUrl(url)) await shell.openExternal(url);
        else if (isLocalFileUrl(url)) {
          const target = await resolveFileLink(url, null);
          if (!target) throw new Error("The file doesn't exist.");
          if (target.action === "reveal") shell.showItemInFolder(target.path);
          else {
            const problem = await shell.openPath(target.path);
            if (problem) throw new Error(problem);
          }
        }
        break;
      }
      case "show": {
        // The page's CSS pixels are scaled by the window's zoom.
        const zoom = window.webContents.getZoomFactor();
        const { x, y, width, height } = request.bounds;
        view.setBounds({
          x: Math.round(x * zoom),
          y: Math.round(y * zoom),
          width: Math.round(width * zoom),
          height: Math.round(height * zoom),
        });
        view.setVisible(true);
        break;
      }
      case "hide": {
        let snapshot: string | null = null;
        if (request.snapshot && view.getVisible()) {
          try {
            const image = await contents.capturePage();
            if (!image.isEmpty()) {
              const { width, height } = image.getSize();
              const scale = maxSnapshotEdge / Math.max(width, height);
              const placeholder =
                scale < 1
                  ? image.resize({
                      width: Math.max(1, Math.round(width * scale)),
                      height: Math.max(1, Math.round(height * scale)),
                      quality: "good",
                    })
                  : image;
              snapshot = placeholder.toDataURL();
            }
          } catch {
            // Hiding matters more than the picture.
          }
        }
        // The page may have closed or been shown again while it was captured.
        if (views.get(id) === view && placements.get(id) === placement) {
          // Without a snapshot the page has left the screen, and mustn't keep the keyboard
          // there. A page covered for a moment keeps it, so typing carries on afterwards.
          if (!request.snapshot && contents.isFocused()) focus(window.webContents);
          view.setVisible(false);
        }
        return snapshot;
      }
    }
    return state(id, contents);
  });

  // Without the shell, nothing would place, hide, or close the pages.
  window.webContents.on("did-navigate", closeAll);
  window.webContents.on("render-process-gone", closeAll);
  window.on("closed", closeAll);
}
