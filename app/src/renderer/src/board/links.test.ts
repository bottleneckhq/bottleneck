import { afterEach, expect, test, vi } from "vitest";

import { linkKind, openTaskFileLink } from "./links";

afterEach(() => vi.unstubAllGlobals());

test.each([
  ["https://github.com/bottleneckhq/bottleneck", "web"],
  ["http://localhost:5173/", "web"],
  ["docs/app-v1/mods.md", "file"],
  ["../README.md", "file"],
  ["AGENTS.md", "file"],
  ["/Users/me/project/server/travel.go:38", "file"],
  ["travel.go:38", "file"],
  ["file:///Users/me/project/README.md", "file"],
  ["C:\\project\\README.md", "file"],
  ["C:/project/README.md", "file"],
  ["https://user:secret@github.com", null],
  ["mailto:someone@example.com", null],
  ["javascript:alert(1)", null],
  ["plugin://chrome@openai-bundled", null],
  ["#section", null],
  ["", null],
] as const)("%s opens as %s", (href, kind) => {
  expect(linkKind(href)).toBe(kind);
});

test.each([
  [
    "reports/My%20report.HTML#summary",
    "/worktree/reports/My report.HTML",
    "file:///worktree/reports/My%20report.HTML#summary",
  ],
  ["/tmp/report#draft.html", "/tmp/report#draft.html", "file:///tmp/report%23draft.html"],
  [
    "file:///repo/report.htm?print=1#results",
    "/real/report.htm",
    "file:///real/report.htm?print=1#results",
  ],
  [
    "reports\\summary.htm",
    "C:\\checkout\\reports\\summary.htm",
    "file:///C:/checkout/reports/summary.htm",
  ],
])("opens %s in Browser using the resolved local path", async (href, path, url) => {
  const readFileDocument = vi.fn().mockResolvedValue({ path });
  const openFile = vi.fn();
  vi.stubGlobal("window", { bottleneck: { readFileDocument, openFile } });

  await expect(openTaskFileLink("task", href)).resolves.toEqual({ kind: "browser", url });
  expect(readFileDocument).toHaveBeenCalledExactlyOnceWith({
    scope: { taskId: "task" },
    selection: { kind: "link", href },
  });
  expect(openFile).not.toHaveBeenCalled();
});

test("opens code in Files and hands off unavailable previews to the desktop", async () => {
  const readFileDocument = vi.fn().mockResolvedValueOnce({ path: "/worktree/main.ts" });
  readFileDocument.mockRejectedValue(new Error("File cannot be previewed"));
  const openFile = vi.fn().mockResolvedValue(false);
  vi.stubGlobal("window", { bottleneck: { readFileDocument, openFile } });

  await expect(openTaskFileLink("task", "main.ts:3")).resolves.toEqual({
    kind: "files",
    selection: { kind: "link", href: "main.ts:3" },
  });
  await expect(openTaskFileLink("task", "missing.html")).resolves.toBeNull();
  expect(openFile).toHaveBeenCalledExactlyOnceWith("task", "missing.html");
});
