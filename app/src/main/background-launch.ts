/**
 * Whether a coding agent launched this development copy, so it must not interrupt the user.
 * Bottleneck gives `BOTTLENECK_HOOKS=off` to the agents it runs, and Claude Code sets
 * `CLAUDECODE` for its commands. Read this before the app sets `BOTTLENECK_HOOKS` for itself.
 */
export function isBackgroundLaunch(env: NodeJS.ProcessEnv, packaged: boolean): boolean {
  return !packaged && (env["BOTTLENECK_HOOKS"] === "off" || Boolean(env["CLAUDECODE"]));
}
