import { realpathSync, lstatSync, readlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { homedir } from "node:os";

/** Resolve existing ancestors too, so a new file through a symlink is checked. */
export function canonical(path: string, depth = 0): string {
  if (depth > 32) throw new Error("Could not resolve the task's filesystem boundary.");
  let current = resolve(path);
  const missing: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(current), ...missing.reverse());
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      try {
        if (lstatSync(current).isSymbolicLink())
          return join(
            canonical(resolve(dirname(current), readlinkSync(current)), depth + 1),
            ...missing.reverse(),
          );
      } catch (linkError) {
        if (!["ENOENT", "ENOTDIR"].includes((linkError as NodeJS.ErrnoException).code ?? ""))
          throw linkError;
      }
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      missing.push(relative(parent, current));
      current = parent;
    }
  }
}
export function inside(path: string, root: string): boolean {
  const part = relative(canonical(root), canonical(path));
  return (
    part === "" ||
    (!part.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) &&
      part !== ".." &&
      !isAbsolute(part))
  );
}
export const credentialPaths = () =>
  [".ssh", ".aws", ".azure", ".config/gcloud"].map((path) => join(homedir(), path));

/** Sandboxed modes drop unrelated credentials; Full Access keeps the user's environment. */
export function modeEnvironment(env: NodeJS.ProcessEnv, fullAccess: boolean): NodeJS.ProcessEnv {
  return fullAccess ? env : commandEnvironment(env);
}

export function commandEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !/^(AWS_|AZURE_|GOOGLE_APPLICATION_CREDENTIALS$|GOOGLE_CLOUD_|GH_TOKEN$|GITHUB_TOKEN$|SSH_AUTH_SOCK$)/i.test(
          key,
        ),
    ),
  );
}
