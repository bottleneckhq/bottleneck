import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { inside } from "./boundary.js";
import { scopedCodexRequest } from "./codex-session.js";

test("new files through an outside symlink cannot pass the write-root check", () => {
  const root = mkdtempSync(join(tmpdir(), "bottleneck-boundary-"));
  try {
    mkdirSync(join(root, "project"));
    mkdirSync(join(root, "outside"));
    symlinkSync(join(root, "outside"), join(root, "project/link"));
    symlinkSync(join(root, "not-created"), join(root, "project/broken"));
    expect(inside(join(root, "project/new"), join(root, "project"))).toBe(true);
    expect(inside(join(root, "project/link/new"), join(root, "project"))).toBe(false);
    expect(inside(join(root, "project/broken/new"), join(root, "project"))).toBe(false);
    expect(inside(join(root, "project-sibling/file"), join(root, "project"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("an additional-permission request must describe a known bounded overlay", () => {
  const request = {
    cwd: "/project",
    extraDirectories: [],
    model: null,
    effort: null,
    sandbox: "workspace-write" as const,
    prompt: "",
  };
  expect(scopedCodexRequest({ fileSystem: { write: ["/project/a"] } }, request)).toBe(true);
  expect(scopedCodexRequest({ network: { enabled: true } }, request)).toBe(true);
  expect(scopedCodexRequest({ fileSystem: { write: ["/outside/a"] } }, request)).toBe(false);
  expect(scopedCodexRequest({ type: "dangerFullAccess" }, request)).toBe(false);
  expect(scopedCodexRequest({}, request)).toBe(false);
});
