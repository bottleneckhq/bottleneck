import { constants } from "node:fs";
import { access, lstat, readFile, realpath, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { TerminalTracking } from "../shared/ipc.js";
import {
  buildCli,
  hasUncommittedCli,
  installedCli,
  isLinkedWorktree,
  oneAtATime,
  tool,
  updateCli,
  type CliUpdate,
} from "./cli-update.js";

const providers = ["claude", "codex"] as const;
type Provider = (typeof providers)[number];

/** The user-level file each agent reads hooks from. Matches the CLI's `SettingsPath`. */
function settingsPath(provider: Provider, home: string, env: NodeJS.ProcessEnv) {
  return provider === "claude"
    ? join(env["CLAUDE_CONFIG_DIR"] || join(home, ".claude"), "settings.json")
    : join(env["CODEX_HOME"] || join(home, ".codex"), "hooks.json");
}

/** The CLI one of our hook commands calls. Matches the CLI's `command`. */
function hookedCli(command: unknown, provider: Provider): string | null {
  if (typeof command !== "string") return null;
  const match = /^\[ ! -x ('.*') \] \|\| \1 hook (\w+)$/.exec(command);
  if (match?.[2] !== provider) return null;
  return match[1]!.slice(1, -1).replaceAll(`'\\''`, "'");
}

function findCli(settings: unknown, provider: Provider): string | null {
  const events = (settings as { hooks?: Record<string, unknown> } | null)?.hooks;
  for (const groups of Object.values(events ?? {}))
    for (const group of Array.isArray(groups) ? groups : [])
      for (const hook of (group as { hooks?: { command?: unknown }[] } | null)?.hooks ?? []) {
        const cli = hookedCli(hook.command, provider);
        if (cli) return cli;
      }
  return null;
}

const runnable = (path: string) =>
  access(path, constants.X_OK).then(
    () => true,
    () => false,
  );

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** What a failed program said, which is more use than the command line it ran. */
const saying = (error: unknown): never => {
  const said = (error as { stderr?: string }).stderr?.trim();
  throw said ? new Error(said) : error;
};

export interface TerminalTrackingOptions {
  /** The repository the app runs from, or null in a packaged app, which has no CLI source. */
  checkout: string | null;
  /** False for a test copy, which must not change the user's agents or command-line tools. */
  allowed: boolean;
  env?: NodeJS.ProcessEnv;
}

/**
 * Tracks Claude Code and Codex sessions in the user's own terminal, through the CLI's
 * hooks. The agents' settings files say whether it's on, so running `bottleneck install`
 * by hand shows up here too.
 */
export function createTerminalTracking({
  checkout,
  allowed,
  env = process.env,
}: TerminalTrackingOptions) {
  const home = env["HOME"] || homedir();
  const installed = installedCli(home);

  /** The CLI each agent's hooks call, for the agents that have them. */
  async function hooks(): Promise<Map<Provider, string>> {
    const found = new Map<Provider, string>();
    for (const provider of providers) {
      try {
        const settings: unknown = JSON.parse(
          await readFile(settingsPath(provider, home, env), "utf8"),
        );
        const cli = findCli(settings, provider);
        if (cli) found.set(provider, cli);
      } catch {
        // No file, or one the CLI can't read either and will report when installing.
      }
    }
    return found;
  }

  /** A CLI that hooks call and that still runs. Hooks for a removed one do nothing. */
  async function activeCli(): Promise<string | null> {
    for (const cli of (await hooks()).values()) if (await runnable(cli)) return cli;
    return null;
  }

  /** Why tracking can't be turned on here. */
  async function blocker(): Promise<TerminalTracking["blocked"]> {
    if (process.platform === "win32") return { reason: "Not available on Windows yet." };
    if (await exists(installed)) {
      const version = await tool(installed, ["version"], env).catch(() => "");
      return version.startsWith("bottleneck ")
        ? null
        : { reason: `${installed} isn't Bottleneck's command-line tool.` };
    }
    if (!checkout) return { reason: "This build doesn't include the command-line tool." };
    try {
      await tool("go", ["version"], env);
    } catch {
      return {
        reason: "Needs Go to build the command-line tool.",
        help: { label: "Install Go", url: "https://go.dev/dl/" },
      };
    }
    try {
      if (await isLinkedWorktree(checkout, env))
        return { reason: "Can't install from a linked Git worktree." };
      if (await hasUncommittedCli(checkout, env))
        return { reason: "Can't install while cli/ has uncommitted changes." };
    } catch {
      return { reason: "Installing needs Bottleneck's source to be a Git checkout." };
    }
    return null;
  }

  async function status(): Promise<TerminalTracking> {
    const enabled = (await activeCli()) !== null;
    if (!allowed) return { enabled, blocked: { reason: "Not available in a test copy." } };
    return { enabled, blocked: enabled ? null : await blocker() };
  }

  async function change(enabled: boolean): Promise<TerminalTracking> {
    const before = await status();
    if (before.enabled === enabled) return before;
    if (before.blocked) throw new Error(before.blocked.reason);
    if (enabled) {
      if (!(await exists(installed))) {
        await buildCli(checkout!, installed, env).catch(saying);
        // The shortcut `make install` adds, unless something else has the name.
        await symlink("bottleneck", join(dirname(installed), "bn")).catch(() => {});
      }
      await tool(installed, ["install"], env).catch(saying);
    } else {
      await tool((await activeCli())!, ["uninstall"], env).catch(saying);
    }
    return status();
  }

  /** Updates the installed CLI, then adds its hooks again in case it has new ones. */
  async function keepCurrent(): Promise<CliUpdate | null> {
    if (!allowed || !checkout) return null;
    const update = await updateCli(checkout, installed, env);
    if (update.result !== "updated") return update;
    const path = await realpath(installed);
    const tracked: Provider[] = [];
    for (const [provider, cli] of await hooks())
      if ((await realpath(cli).catch(() => null)) === path) tracked.push(provider);
    if (tracked.length) await tool(installed, ["install", ...tracked], env).catch(saying);
    return update;
  }

  return {
    status,
    set: (enabled: boolean) => oneAtATime(() => change(enabled)),
    keepCurrent: () => oneAtATime(keepCurrent),
  };
}
