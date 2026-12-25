import type { BrowserWindow, WebContents } from "electron";

/** Copy actions belong to the trusted shell; mod frames get no clipboard access. */
export function registerPermissions(
  window: BrowserWindow,
  isTrustedUrl: (url: string) => boolean,
): void {
  const canWriteClipboard = (
    contents: WebContents | null,
    permission: string,
    details: { isMainFrame: boolean; requestingUrl?: string },
  ) =>
    permission === "clipboard-sanitized-write" &&
    contents === window.webContents &&
    details.isMainFrame === true &&
    typeof details.requestingUrl === "string" &&
    isTrustedUrl(details.requestingUrl);

  // Keep every other permission denied, including clipboard reads.
  const { session } = window.webContents;
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(canWriteClipboard(contents, permission, details));
  });
  session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    canWriteClipboard(contents, permission, details),
  );
}
