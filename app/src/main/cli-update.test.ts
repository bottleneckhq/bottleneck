import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { updateCli } from "./cli-update.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );

function commit(repo: string, file: string, contents: string) {
  writeFileSync(join(repo, file), contents);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", file);
}

const program = (output: string) =>
  `package main\n\nimport "fmt"\n\nfunc main() { fmt.Print("${output}") }\n`;

/** A checkout with a tiny CLI, installed from its first commit. */
function setUp() {
  const root = mkdtempSync(join(tmpdir(), "bottleneck-cli-update-"));
  roots.push(root);
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(join(repo, "cli"), { recursive: true });
  mkdirSync(bin);
  git(repo, "init", "-q");
  writeFileSync(join(repo, "cli/go.mod"), "module github.com/bottleneckhq/bottleneck/cli\n");
  commit(repo, "cli/main.go", program("v1"));
  const installed = join(bin, "bottleneck");
  const install = () =>
    execFileSync("go", ["build", "-buildvcs=true", "-o", installed, "."], {
      cwd: join(repo, "cli"),
    });
  install();
  const version = () => execFileSync(installed, { encoding: "utf8" });
  return { root, repo, bin, installed, install, version };
}

const hasGo = spawnSync("go", ["version"]).status === 0;

describe.skipIf(!hasGo)("updating the installed CLI", { timeout: 60_000 }, () => {
  test("rebuilds it when the checkout has newer CLI commits", async () => {
    const { repo, bin, installed, version } = setUp();
    commit(repo, "cli/main.go", program("v2"));
    expect(await updateCli(repo, installed)).toEqual({ result: "updated" });
    expect(version()).toBe("v2");
    expect(readdirSync(bin)).toEqual(["bottleneck"]);
    expect(await updateCli(repo, installed)).toEqual({ result: "current" });
  });

  test("leaves it when newer commits don't touch the CLI", async () => {
    const { repo, installed } = setUp();
    commit(repo, "README.md", "Docs");
    expect(await updateCli(repo, installed)).toEqual({ result: "current" });
  });

  test("installs nothing when there is no CLI", async () => {
    const { repo, bin } = setUp();
    expect(await updateCli(repo, join(bin, "missing"))).toEqual({ result: "absent" });
    expect(readdirSync(bin)).toEqual(["bottleneck"]);
  });

  test("never replaces a build from a commit outside its history", async () => {
    const { repo, installed, install, version } = setUp();
    const start = git(repo, "branch", "--show-current").trim();
    git(repo, "switch", "-qc", "newer");
    commit(repo, "cli/main.go", program("v2"));
    install();
    git(repo, "switch", "-q", start);
    commit(repo, "cli/main.go", program("v3"));
    expect(await updateCli(repo, installed)).toMatchObject({
      result: "kept",
      reason: expect.stringContaining("isn't in this checkout's history"),
    });
    expect(version()).toBe("v2");
  });

  test("never builds uncommitted CLI changes", async () => {
    const { repo, installed, version } = setUp();
    commit(repo, "cli/main.go", program("v2"));
    writeFileSync(join(repo, "cli/main.go"), program("half done"));
    expect(await updateCli(repo, installed)).toMatchObject({ result: "kept" });
    expect(version()).toBe("v1");
  });

  test("never builds from a linked worktree", async () => {
    const { root, repo, installed, version } = setUp();
    const worktree = join(root, "worktree");
    git(repo, "worktree", "add", "-q", "-b", "task", worktree);
    commit(worktree, "cli/main.go", program("v2"));
    expect(await updateCli(worktree, installed)).toMatchObject({ result: "kept" });
    expect(version()).toBe("v1");
  });

  test("leaves a link and another program alone", async () => {
    const { repo, bin, installed, version } = setUp();
    commit(repo, "cli/main.go", program("v2"));
    const link = join(bin, "link");
    symlinkSync(installed, link);
    expect(await updateCli(repo, link)).toMatchObject({ result: "kept" });

    writeFileSync(join(repo, "cli/go.mod"), "module example.com/other\n");
    execFileSync("go", ["build", "-o", installed, "."], { cwd: join(repo, "cli") });
    git(repo, "checkout", "-q", "--", "cli/go.mod");
    expect(await updateCli(repo, installed)).toMatchObject({ result: "kept" });

    writeFileSync(installed, "#!/bin/sh\n");
    chmodSync(installed, 0o755);
    await expect(updateCli(repo, installed)).rejects.toThrow();
    expect(version()).toBe("");
  });

  test("keeps the old CLI when the build fails", async () => {
    const { repo, bin, installed, version } = setUp();
    commit(repo, "cli/main.go", "package main\n\nfunc main() { broken }\n");
    await expect(updateCli(repo, installed)).rejects.toThrow("broken");
    expect(version()).toBe("v1");
    expect(readdirSync(bin)).toEqual(["bottleneck"]);
  });
});
