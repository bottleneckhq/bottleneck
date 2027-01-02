import { execFile } from "node:child_process";
import { chmod, copyFile, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The CLI's Go module, which tells it apart from another program of the same name. */
const cliModule = "github.com/bottleneckhq/bottleneck/cli";

export type CliUpdate =
  | { result: "absent" | "current" | "updated" }
  /** An installed CLI that may be out of date, and why it was left alone. */
  | { result: "kept"; reason: string };

/** Where `make install` puts the CLI. */
export const installedCli = (home = homedir()) => join(home, ".local/bin/bottleneck");

/** Runs a program and returns what it printed. */
export async function tool(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd?: string,
): Promise<string> {
  // A GUI launch can have a shorter PATH than the user's shell.
  const path = [env["PATH"], "/opt/homebrew/bin", "/usr/local/go/bin", "/usr/local/bin"];
  const options = {
    cwd,
    env: { ...env, PATH: path.filter(Boolean).join(delimiter) },
    timeout: 300_000,
  };
  return (await run(command, args, options)).stdout.trim();
}

/** Whether the checkout is a task's worktree, whose unmerged work mustn't become the CLI. */
export async function isLinkedWorktree(checkout: string, env?: NodeJS.ProcessEnv) {
  const args = ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"];
  const [gitDir, commonDir] = (await tool("git", args, env, checkout)).split("\n");
  return gitDir !== commonDir;
}

export async function hasUncommittedCli(checkout: string, env?: NodeJS.ProcessEnv) {
  return Boolean(await tool("git", ["status", "--porcelain", "--", "cli"], env, checkout));
}

/** Builds the checkout's CLI and puts it at `installed`, replacing what is there. */
export async function buildCli(checkout: string, installed: string, env?: NodeJS.ProcessEnv) {
  await mkdir(dirname(installed), { recursive: true });
  const build = await mkdtemp(join(tmpdir(), "bottleneck-cli-"));
  // Beside the installed file, so the rename replaces it in one step. A board that is
  // open keeps running the old one.
  const staged = join(dirname(installed), `.bottleneck-update-${process.pid}`);
  try {
    const built = join(build, "bottleneck");
    await tool(
      "go",
      ["build", "-trimpath", "-buildvcs=true", "-ldflags", "-s -w", "-o", built, "."],
      env,
      join(checkout, "cli"),
    );
    await copyFile(built, staged);
    await chmod(staged, 0o755);
    await rename(staged, installed);
  } finally {
    await rm(staged, { force: true });
    await rm(build, { recursive: true, force: true });
  }
}

let queue: Promise<unknown> = Promise.resolve();
/** Runs changes to the CLI one at a time, so the startup update and Settings don't collide. */
export function oneAtATime<T>(change: () => Promise<T>): Promise<T> {
  const next = queue.then(change);
  queue = next.catch(() => {});
  return next;
}

/**
 * Rebuilds the installed CLI when this checkout has newer CLI commits than the one it
 * was built from, so the CLI keeps up with an app run from source. It never installs
 * a CLI that isn't there, or replaces one with an older or unrelated build.
 */
export async function updateCli(
  checkout: string,
  installed = installedCli(),
  env?: NodeJS.ProcessEnv,
): Promise<CliUpdate> {
  const file = await lstat(installed).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!file) return { result: "absent" };
  const kept = (reason: string): CliUpdate => ({ result: "kept", reason });
  // `make install` writes a file. A link is the user's own arrangement.
  if (!file.isFile()) return kept(`${installed} is not a regular file`);

  /** For git commands that answer with their exit code. */
  const succeeds = (args: string[]) =>
    tool("git", args, env, checkout).then(
      () => true,
      (error: { code?: unknown }) => {
        if (typeof error.code === "number") return false;
        throw error;
      },
    );

  if (await isLinkedWorktree(checkout, env))
    return kept("the app is running from a linked Git worktree");

  const info = (await tool("go", ["version", "-m", installed], env, checkout)).split("\n");
  if (!info.some((line) => line.trim() === `path\t${cliModule}`))
    return kept(`${installed} is not Bottleneck's CLI`);
  const revision = info.map((line) => /\svcs\.revision=([0-9a-f]+)$/.exec(line)?.[1]).find(Boolean);
  if (!revision) return kept("it doesn't record which commit it was built from");

  // Only move forward. Anything else could drop changes the installed CLI has.
  if (!(await succeeds(["merge-base", "--is-ancestor", revision, "HEAD"])))
    return kept(
      `it was built from commit ${revision.slice(0, 7)}, which isn't in this checkout's history. ` +
        "Run `make install` in cli/ to replace it",
    );
  if (await succeeds(["diff", "--quiet", revision, "HEAD", "--", "cli"]))
    return { result: "current" };
  if (await hasUncommittedCli(checkout, env)) return kept("cli/ has uncommitted changes");

  await buildCli(checkout, installed, env);
  return { result: "updated" };
}
