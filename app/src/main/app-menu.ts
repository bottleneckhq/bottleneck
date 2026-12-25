import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";

import { ABOUT_REQUEST_CHANNEL, CLOSE_REQUEST_CHANNEL } from "../shared/ipc.js";
import { zoomWindow } from "./window.js";

/**
 * Electron's default menu binds Cmd/Ctrl+W to Close Window, which quits Bottleneck, and the
 * menu sees the key before the page can cancel it. This menu keeps the default roles but
 * gives Cmd/Ctrl+W to `onClose`, so the renderer closes task detail or a mod's pane.
 * About and Check for Updates call `onAbout`, which opens Settings → About in the renderer.
 * The zoom items call `onZoom` with a zoom level step, or null for 100%, because Electron's zoom
 * roles emit no event and the macOS window buttons have to move with the page.
 */
export function appMenuTemplate(
  platform: NodeJS.Platform,
  onClose: () => void,
  onAbout: () => void,
  onZoom: (step: number | null) => void,
  onBrowserReview?: () => void,
): MenuItemConstructorOptions[] {
  const mac = platform === "darwin";
  const close: MenuItemConstructorOptions = {
    label: "Close",
    accelerator: "CmdOrCtrl+W",
    click: onClose,
  };
  const about: MenuItemConstructorOptions[] = [
    { label: "About Bottleneck", click: onAbout },
    { label: "Check for Updates…", click: onAbout },
  ];
  const appMenu: MenuItemConstructorOptions = {
    label: "Bottleneck",
    submenu: [
      ...about,
      ...(onBrowserReview ? [{ label: "Connect Browser Extension…", click: onBrowserReview }] : []),
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { role: "hide" },
      { role: "hideOthers" },
      { role: "unhide" },
      { type: "separator" },
      { role: "quit" },
    ],
  };
  return [
    ...(mac ? [appMenu] : []),
    { label: "File", submenu: mac ? [close] : [close, { type: "separator" }, { role: "quit" }] },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { label: "Actual Size", accelerator: "CmdOrCtrl+0", click: () => onZoom(null) },
        { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: () => onZoom(0.5) },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: () => onZoom(-0.5) },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: mac
        ? [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }]
        : [{ role: "minimize" }],
    },
    ...(mac ? [] : [{ label: "Help", submenu: about }]),
  ];
}

export function registerAppMenu(window: BrowserWindow, onBrowserReview?: () => void): void {
  const send = (channel: string) => () => {
    if (!window.isDestroyed()) window.webContents.send(channel);
  };
  const template = appMenuTemplate(
    process.platform,
    send(CLOSE_REQUEST_CHANNEL),
    send(ABOUT_REQUEST_CHANNEL),
    (step) => {
      if (!window.isDestroyed()) zoomWindow(window, step);
    },
    onBrowserReview,
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
