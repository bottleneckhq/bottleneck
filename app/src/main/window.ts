import { BrowserWindow, shell } from "electron";

import { isAllowedExternalUrl } from "./security.js";

/**
 * Where macOS draws the window buttons so they stay centered in the navbar as the page zooms.
 * The buttons keep their native size: the navbar's center is 29px down at 100% zoom, and the
 * buttons' center is 8px below their position.
 */
export function windowButtonPosition(zoomFactor: number): { x: number; y: number } {
  return { x: Math.round(16 * zoomFactor), y: Math.max(0, Math.round(29 * zoomFactor - 8)) };
}

function syncWindowButtons(window: BrowserWindow): void {
  // Fullscreen hides the buttons; leaving it syncs them again.
  if (process.platform !== "darwin" || window.isFullScreen()) return;
  window.setWindowButtonPosition(windowButtonPosition(window.webContents.getZoomFactor()));
}

// Each zoom level is a factor of 1.2; these stay within Chromium's limits of 25% and 500%.
const MIN_ZOOM_LEVEL = -7.5;
const MAX_ZOOM_LEVEL = 8.5;

/** Zooms the page by `step` levels, or back to 100% for `null`, moving the window buttons with it. */
export function zoomWindow(window: BrowserWindow, step: number | null): void {
  const contents = window.webContents;
  const level = step === null ? 0 : contents.getZoomLevel() + step;
  contents.setZoomLevel(Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, level)));
  syncWindowButtons(window);
}

/** Shows the window behind every other app's, without taking the keyboard. */
export function showBehind(window: BrowserWindow): void {
  // showInactive puts the window on top, and blur then sends it to the back. Hide that moment.
  window.setOpacity(0);
  window.showInactive();
  window.blur();
  window.setOpacity(1);
}

export function createMainWindow(options: {
  preloadPath: string;
  icon: string;
  isTrustedUrl: (url: string) => boolean;
  /** Opens the window behind other apps, for a copy that an agent launched. */
  background: boolean;
}): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: "#0f1115",
    title: "Bottleneck",
    // Window and taskbar icon on Windows and Linux. macOS ignores it.
    icon: options.icon,
    // On macOS the navbar is the title bar: the native traffic lights sit inside it, centered
    // vertically, and the window-controls overlay lets the renderer reserve their space.
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hidden" as const,
          trafficLightPosition: windowButtonPosition(1),
          titleBarOverlay: true,
        }
      : {}),
    webPreferences: {
      preload: options.preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      // Agents test and capture their window while other windows cover it.
      backgroundThrottling: !options.background,
    },
  });

  // The window can't navigate away from the app, and new windows are never opened.
  // Allowed external links open in the user's browser instead.
  window.webContents.on("will-navigate", (event, url) => {
    if (!options.isTrustedUrl(url)) event.preventDefault();
  });
  window.webContents.on("will-redirect", (event, url) => {
    if (!options.isTrustedUrl(url)) event.preventDefault();
  });
  window.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && event.url !== "about:srcdoc") event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url).catch(console.error);
    return { action: "deny" };
  });
  // Chromium remembers the zoom level across reloads and launches.
  window.webContents.on("did-navigate", () => syncWindowButtons(window));
  window.on("leave-full-screen", () => syncWindowButtons(window));
  window.once("ready-to-show", () => (options.background ? showBehind(window) : window.show()));
  return window;
}
