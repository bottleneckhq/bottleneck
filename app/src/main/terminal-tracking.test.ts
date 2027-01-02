import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createTerminalTracking } from "./terminal-tracking.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function temporaryHome() {
  const home = mkdtempSync(join(tmpdir(), "bottleneck-tracking-"));
  roots.push(home);
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env["CLAUDE_CONFIG_DIR"];
  delete env["CODEX_HOME"];
  return { home, env, installed: join(home, ".local/bin/bottleneck") };
}

const claudeSettings = (home: string) => join(home, ".claude/settings.json");

/** A stand-in CLI that writes the hooks the way the real one does, and logs its calls. */
function fakeCli(home: string, path: string) {
  const quoted = `'${path.replaceAll("'", `'\\''`)}'`;
  const command = `[ ! -x ${quoted} ] || ${quoted} hook claude`;
  const settings = JSON.stringify({ hooks: { Stop: [{ hooks: [{ command }] }] } });
  writeFileSync(join(home, "hooked.json"), settings);
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(
    path,
    `#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$1" in
  version) echo "bottleneck dev" ;;
  install) cp "$HOME/hooked.json" "$HOME/.claude/settings.json" ;;
  uninstall) echo '{}' > "$HOME/.claude/settings.json" ;;
esac
`,
  );
  chmodSync(path, 0o755);
}

const calls = (home: string) => readFileSync(join(home, "calls"), "utf8").trim().split("\n");

test("turns tracking on and off with the installed CLI", async () => {
  const { home, env, installed } = temporaryHome();
  fakeCli(home, installed);
  const tracking = createTerminalTracking({ checkout: null, allowed: true, env });
  expect(await tracking.status()).toEqual({ enabled: false, blocked: null });
  expect(await tracking.set(true)).toEqual({ enabled: true, blocked: null });
  expect(await tracking.set(false)).toEqual({ enabled: false, blocked: null });
  expect(calls(home).filter((call) => call !== "version")).toEqual(["install", "uninstall"]);
});

test("sees hooks added by hand, for a CLI installed elsewhere", async () => {
  const { home, env } = temporaryHome();
  const elsewhere = join(home, "it's here");
  mkdirSync(elsewhere);
  const cli = join(elsewhere, "bottleneck");
  fakeCli(home, cli);
  writeFileSync(claudeSettings(home), readFileSync(join(home, "hooked.json")));
  const tracking = createTerminalTracking({ checkout: null, allowed: true, env });
  expect(await tracking.status()).toEqual({ enabled: true, blocked: null });
  await tracking.set(false);
  expect(calls(home)).toEqual(["uninstall"]);

  // Hooks left behind by a removed CLI do nothing.
  writeFileSync(claudeSettings(home), readFileSync(join(home, "hooked.json")));
  rmSync(cli);
  expect((await tracking.status()).enabled).toBe(false);
});

test("changes nothing from a test copy", async () => {
  const { home, env, installed } = temporaryHome();
  fakeCli(home, installed);
  const tracking = createTerminalTracking({ checkout: null, allowed: false, env });
  await expect(tracking.set(true)).rejects.toThrow("test copy");
  expect(await tracking.keepCurrent()).toBeNull();
  expect(existsSync(claudeSettings(home))).toBe(false);
});

test("won't run another program with the CLI's name", async () => {
  const { env, installed } = temporaryHome();
  writeFileSync(installed, "#!/bin/sh\necho something else\n");
  chmodSync(installed, 0o755);
  const tracking = createTerminalTracking({ checkout: null, allowed: true, env });
  expect((await tracking.status()).blocked?.reason).toContain("isn't Bottleneck's");
  await expect(tracking.set(true)).rejects.toThrow("isn't Bottleneck's");
});

test("can't install from a build without the CLI's source", async () => {
  const { env } = temporaryHome();
  const tracking = createTerminalTracking({ checkout: null, allowed: true, env });
  expect((await tracking.status()).blocked?.reason).toContain("doesn't include");
});

test("without a working Go, says why it can't install and where to get Go", async () => {
  const { home, env, installed } = temporaryHome();
  const tools = join(home, "tools");
  mkdirSync(tools);
  writeFileSync(join(tools, "go"), "#!/bin/sh\nexit 127\n");
  chmodSync(join(tools, "go"), 0o755);
  const tracking = createTerminalTracking({
    checkout: home,
    allowed: true,
    env: { ...env, PATH: `${tools}:${env["PATH"]}` },
  });
  expect((await tracking.status()).blocked).toEqual({
    reason: "Needs Go to build the command-line tool.",
    help: { label: "Install Go", url: "https://go.dev/dl/" },
  });
  await expect(tracking.set(true)).rejects.toThrow("Needs Go");
  expect(existsSync(installed)).toBe(false);
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"].concat(
      ["-c", "core.hooksPath=/dev/null"],
      args,
    ),
    { cwd },
  );

const hasGo = spawnSync("go", ["version"]).status === 0;
const goCache = hasGo ? execFileSync("go", ["env", "GOCACHE"], { encoding: "utf8" }).trim() : "";

/** The CLI's folder, `../cli`. The app doesn't need it to build or test. */
const cliRepo = process.env["BOTTLENECK_CLI_REPO"];

describe.skipIf(!hasGo)("building from source", { timeout: 60_000 }, () => {
  test("installs a missing CLI, and its shortcut, when turned on", async () => {
    const { home, env, installed } = temporaryHome();
    const repo = join(home, "repo");
    mkdirSync(join(repo, "cli"), { recursive: true });
    writeFileSync(join(repo, "cli/go.mod"), "module github.com/bottleneckhq/bottleneck/cli\n");
    writeFileSync(
      join(repo, "cli/main.go"),
      `package main

import (
	"fmt"
	"os"
)

func main() {
	if os.Args[1] == "version" {
		fmt.Println("bottleneck dev")
	}
}
`,
    );
    git(repo, "init", "-q");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "cli");

    const tracking = createTerminalTracking({
      checkout: repo,
      allowed: true,
      env: { ...env, GOCACHE: goCache },
    });
    expect(await tracking.status()).toEqual({ enabled: false, blocked: null });
    await tracking.set(true);
    expect(execFileSync(installed, ["version"], { encoding: "utf8" })).toBe("bottleneck dev\n");
    expect(existsSync(join(home, ".local/bin/bn"))).toBe(true);
  });

  test("adds the hooks again after updating a tracked CLI", async () => {
    const { home, env, installed } = temporaryHome();
    const repo = join(home, "repo");
    mkdirSync(join(repo, "cli"), { recursive: true });
    writeFileSync(join(repo, "cli/go.mod"), "module github.com/bottleneckhq/bottleneck/cli\n");
    const commit = (version: string) => {
      writeFileSync(
        join(repo, "cli/main.go"),
        `package main

import (
	"os"
	"strings"
)

func main() {
	line := "${version} " + strings.Join(os.Args[1:], " ") + "\\n"
	f, _ := os.OpenFile(os.Getenv("HOME")+"/calls", os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	f.WriteString(line)
}
`,
      );
      git(repo, "add", "-A");
      git(repo, "commit", "-qm", version);
    };
    git(repo, "init", "-q");
    commit("v1");
    execFileSync("go", ["build", "-buildvcs=true", "-o", installed, "."], {
      cwd: join(repo, "cli"),
      env: { ...env, GOCACHE: goCache },
    });
    commit("v2");

    const command = `[ ! -x '${installed}' ] || '${installed}' hook claude`;
    mkdirSync(join(home, ".claude"));
    writeFileSync(
      claudeSettings(home),
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ command }] }] } }),
    );
    const tracking = createTerminalTracking({
      checkout: repo,
      allowed: true,
      env: { ...env, GOCACHE: goCache },
    });
    expect(await tracking.keepCurrent()).toEqual({ result: "updated" });
    // Only for the agent that had hooks.
    expect(calls(home)).toEqual(["v2 install claude"]);
  });

  test.skipIf(!cliRepo)("agrees with the real CLI about its hooks", async () => {
    const { env, installed } = temporaryHome();
    execFileSync("go", ["build", "-o", installed, "."], { cwd: cliRepo! });
    const tracking = createTerminalTracking({ checkout: null, allowed: true, env });
    expect(await tracking.set(true)).toEqual({ enabled: true, blocked: null });
    expect(await tracking.set(false)).toEqual({ enabled: false, blocked: null });
  });
});
