/** App setting: the folder terminals start in when a mod doesn't choose a project. */
export const terminalFolderKey = "terminal.folder";
export const defaultTerminalFolder = "~/";

/** Accepts absolute paths and paths under `~`. Main checks that the folder exists. */
export function validTerminalFolder(value: unknown): value is string {
  return typeof value === "string" && /^(~$|~[\\/]|\/|\\\\|[a-z]:[\\/])/i.test(value);
}

/** Settings values are JSON; a missing or invalid folder falls back to the home folder. */
export function readTerminalFolder(value: unknown): string {
  return validTerminalFolder(value) ? value : defaultTerminalFolder;
}
