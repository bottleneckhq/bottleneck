import { expect, test } from "vitest";

import { claudeArgs } from "./claude.js";
import type { SessionRequest } from "./types.js";

const input: SessionRequest = {
  cwd: "/repo",
  extraDirectories: ["/extra path"],
  model: "custom-model",
  effort: "high",
  sandbox: "workspace-write",
  prompt: "Build this",
};

test("native write modes keep a required sandbox and a held-open host protocol", () => {
  const args = claudeArgs(input);
  expect(args).toContain("--input-format");
  expect(args[args.indexOf("--permission-prompt-tool") + 1]).toBe("stdio");
  expect(args[args.indexOf("--permission-mode") + 1]).toBe("manual");
  // Unsandboxed retries reach the host hook, which asks the user in every mode.
  expect(JSON.parse(args[args.indexOf("--settings") + 1]!)).toMatchObject({
    sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: true },
  });
  expect(args).toContain("--add-dir");
  const bypass = claudeArgs({ ...input, permissionMode: "bypassPermissions" });
  expect(JSON.parse(bypass[bypass.indexOf("--settings") + 1]!)).toMatchObject({
    sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: true },
  });
  const readonly = claudeArgs({ ...input, sandbox: "read-only" });
  expect(readonly).toContain("plan");
  expect(readonly).not.toContain("bypassPermissions");
  expect(readonly).not.toContain("--add-dir");
  // Plan keeps native tools; the read-only sandbox still blocks Bash writes.
  expect(readonly).not.toContain("--tools");
  expect(JSON.parse(readonly[readonly.indexOf("--settings") + 1]!)).toMatchObject({
    sandbox: {
      allowUnsandboxedCommands: false,
      filesystem: { denyWrite: ["/repo", "/extra path"] },
    },
  });
});

test("launch instructions extend Claude's system prompt on new and resumed sessions", () => {
  expect(claudeArgs(input)).not.toContain("--append-system-prompt");
  for (const session of [{}, { resumeSessionId: "session" }]) {
    const args = claudeArgs({ ...input, ...session, instructions: "You are Bot" });
    expect(args[args.indexOf("--append-system-prompt") + 1]).toBe("You are Bot");
  }
});

test("a fork copies the session up to a message", () => {
  const session = { ...input, resumeSessionId: "session" };
  expect(claudeArgs(session)).not.toContain("--fork-session");
  const args = claudeArgs({ ...session, forkAt: "message" });
  expect(args[args.indexOf("--resume") + 1]).toBe("session");
  expect(args).toContain("--fork-session");
  expect(args[args.indexOf("--resume-session-at") + 1]).toBe("message");
});

test("a side question can read every task folder but starts outside Plan mode, sandboxed", () => {
  const args = claudeArgs({
    ...input,
    resumeSessionId: "session",
    sandbox: "read-only",
    extraDirectories: ["/extra"],
    aside: true,
    copySession: true,
  });
  expect(args[args.indexOf("--permission-mode") + 1]).toBe("manual");
  expect(args[args.indexOf("--add-dir") + 1]).toBe("/extra");
  expect(args).toContain("--fork-session");
  expect(args).not.toContain("--resume-session-at");
  expect(args).not.toContain("--allow-dangerously-skip-permissions");
  const { sandbox } = JSON.parse(args[args.indexOf("--settings") + 1]!);
  expect(sandbox).toMatchObject({ enabled: true, allowUnsandboxedCommands: false });
  expect(sandbox.filesystem.denyWrite).toContain("/extra");
});
