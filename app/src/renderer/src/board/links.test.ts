import { afterEach, expect, test, vi } from "vitest";

import { linkActions, linkKind, openTaskFileLink } from "./links";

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

test("a web link offers a split pane first where there are panes, and otherwise the browser", () => {
  const openInPane = vi.fn();
  const labels = (options: Parameters<typeof linkActions>[1]) =>
    linkActions("https://example.com", options).map(({ label }) => label);
  expect(labels({})).toEqual(["Open in your browser", "Copy link"]);
  expect(labels({ openInPane })).toEqual([
    "Open in split pane",
    "Open in your browser",
    "Copy link",
  ]);
  void linkActions("https://example.com", { openInPane })[0]!.run();
  expect(openInPane).toHaveBeenCalledExactlyOnceWith("https://example.com/");
});

test("a web address too long for a Browser pane opens in the browser", () => {
  const href = `https://example.com/${"a".repeat(9000)}`;
  expect(linkActions(href, { openInPane: vi.fn() })[0]!.label).toBe("Open in your browser");
});

test("a file link offers its source only when a click would render it", () => {
  vi.stubGlobal("navigator", { userAgent: "Macintosh" });
  const openFile = vi.fn();
  const openInPane = vi.fn();
  expect(linkActions("src/main.ts:3", { openFile, openInPane }).map(({ label }) => label)).toEqual([
    "Open in split pane",
    "Open in default app",
    "Show in Finder",
    "Copy path",
  ]);
  const html = linkActions("report.html#top", { openFile });
  expect(html.map(({ label }) => label)).toEqual([
    "Open in split pane",
    "Open source in Files",
    "Open in default app",
    "Show in Finder",
    "Copy path",
  ]);
  void html[1]!.run();
  expect(openFile).toHaveBeenCalledExactlyOnceWith("report.html#top", "source");
  void html[2]!.run();
  expect(openFile).toHaveBeenLastCalledWith("report.html#top", "defaultApp");
  void html[3]!.run();
  expect(openFile).toHaveBeenLastCalledWith("report.html#top", "folder");
});

test("the preferred way to open a link comes first", () => {
  vi.stubGlobal("navigator", { userAgent: "Macintosh" });
  const openFile = vi.fn();
  const openInPane = vi.fn();
  const preferences = { web: "browser", file: "defaultApp" } as const;
  const labels = (href: string, options: Parameters<typeof linkActions>[1]) =>
    linkActions(href, { ...options, preferences }).map(({ label }) => label);
  expect(labels("https://example.com", { openInPane })).toEqual([
    "Open in your browser",
    "Open in split pane",
    "Copy link",
  ]);
  expect(labels("src/main.ts:3", { openFile })).toEqual([
    "Open in default app",
    "Open in split pane",
    "Show in Finder",
    "Copy path",
  ]);
  expect(labels("report.html", { openFile }).slice(0, 3)).toEqual([
    "Open in default app",
    "Open in split pane",
    "Open source in Files",
  ]);
});

test.each([
  ["docs/My%20plan.md", "docs/My plan.md"],
  ["file:///Users/me/a%23b.md", "/Users/me/a#b.md"],
  ["file:///C:/repo/a.md", "C:/repo/a.md"],
  ["docs/100%.md", "docs/100%.md"],
])("copies %s as a path", async (href, path) => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await linkActions(href, {}).at(-1)!.run();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(path);
});
