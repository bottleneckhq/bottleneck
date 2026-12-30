import type { BrowserWindow, WebContents } from "electron";

/** Only the trusted shell can copy or send opted-in desktop alerts. */
export function registerPermissions(
  window: BrowserWindow,
  isTrustedUrl: (url: string) => boolean,
  notificationsEnabled: () => boolean = () => false,
): void {
  const allowed = (
    contents: WebContents | null,
    permission: string,
    details: { isMainFrame: boolean; requestingUrl?: string },
  ) =>
    contents === window.webContents &&
    details.isMainFrame === true &&
    typeof details.requestingUrl === "string" &&
    isTrustedUrl(details.requestingUrl) &&
    (permission === "clipboard-sanitized-write" ||
      (permission === "notifications" && notificationsEnabled()));

  // Keep every other permission denied, including clipboard reads.
  const { session } = window.webContents;
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(allowed(contents, permission, details));
  });
  session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    allowed(contents, permission, details),
  );
}
