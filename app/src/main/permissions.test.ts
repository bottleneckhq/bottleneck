import type { BrowserWindow, Session, WebContents } from "electron";
import { expect, test, vi } from "vitest";

import { registerPermissions } from "./permissions.js";
import { isTrustedAppUrl } from "./security.js";

const file = "file:///Applications/Bottleneck.app/out/renderer/index.html";
const dev = "http://localhost:5173";

test.each([undefined, dev])("clipboard writes are limited to the app shell (dev: %s)", (devUrl) => {
  const setRequest = vi.fn<Session["setPermissionRequestHandler"]>();
  const setCheck = vi.fn<Session["setPermissionCheckHandler"]>();
  const contents = {
    session: { setPermissionRequestHandler: setRequest, setPermissionCheckHandler: setCheck },
  } as unknown as WebContents;
  const window = { webContents: contents } as BrowserWindow;
  let enabled = false;
  registerPermissions(
    window,
    (url) => isTrustedAppUrl(url, devUrl, file),
    () => enabled,
  );
  const request = setRequest.mock.calls[0]?.[0];
  const check = setCheck.mock.calls[0]?.[0];
  if (!request || !check) throw new Error("Both permission handlers must be registered");

  const details = { requestingUrl: devUrl ? `${devUrl}/` : file, isMainFrame: true };
  const cases = [
    { contents, details, granted: true },
    {
      contents,
      details: { ...details, requestingUrl: `${details.requestingUrl}#/settings` },
      granted: true,
    },
    // Even a same-origin subframe must not inherit the shell's clipboard permission.
    { contents, details: { ...details, isMainFrame: false }, granted: false },
    { contents, details: { requestingUrl: "about:srcdoc", isMainFrame: false }, granted: false },
    { contents, details: { ...details, requestingUrl: "https://example.test/" }, granted: false },
    { contents, details: { ...details, requestingUrl: "file:///tmp/other.html" }, granted: false },
    { contents, details: { isMainFrame: true }, granted: false },
    { contents: {} as WebContents, details, granted: false },
    { contents: null, details, granted: false },
  ];
  enabled = true;
  for (const candidate of cases) {
    expect(check(candidate.contents, "clipboard-sanitized-write", "", candidate.details)).toBe(
      candidate.granted,
    );
    expect(check(candidate.contents, "notifications", "", candidate.details)).toBe(
      candidate.granted,
    );
    // Requests always carry a URL and a WebContents; missing context is checked above.
    if (candidate.contents && "requestingUrl" in candidate.details) {
      const callback = vi.fn();
      request(
        candidate.contents,
        "clipboard-sanitized-write",
        callback,
        candidate.details as Electron.PermissionRequest,
      );
      expect(callback).toHaveBeenCalledExactlyOnceWith(candidate.granted);
    }
  }

  enabled = false;
  for (const permission of ["clipboard-read", "media", "notifications", "unknown"] as const) {
    const callback = vi.fn();
    expect(check(contents, permission, "", details)).toBe(false);
    request(contents, permission, callback, details);
    expect(callback).toHaveBeenCalledExactlyOnceWith(false);
  }
});
