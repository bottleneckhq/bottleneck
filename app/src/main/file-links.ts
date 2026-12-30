import { realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface FileLinkTarget {
  path: string;
  action: "open" | "reveal";
}

/** A folder that no longer exists, and the one that has its files now. */
export interface MovedFolder {
  from: string;
  to: string;
}

// Opening these would run code or launch an app, so they are shown in the file manager instead.
const launchableExtensions = new Set([
  ".app",
  ".action",
  ".applescript",
  ".command",
  ".desktop",
  ".fileloc",
  ".inetloc",
  ".jar",
  ".mpkg",
  ".pkg",
  ".prefpane",
  ".scpt",
  ".scptd",
  ".terminal",
  ".tool",
  ".webloc",
  ".workflow",
  ".appimage",
  ".run",
]);
const windowsLaunchableExtensions = new Set([
  ".appref-ms",
  ".bat",
  ".cmd",
  ".com",
  ".cpl",
  ".exe",
  ".hta",
  ".js",
  ".jse",
  ".lnk",
  ".msc",
  ".msi",
  ".pif",
  ".ps1",
  ".reg",
  ".scr",
  ".url",
  ".vbe",
  ".vbs",
  ".wsf",
  ".wsh",
]);

/**
 * Resolves a file link from agent output, such as `docs/guide.md`, `/abs/main.go:38`, or
 * `file:///abs/main.go`, to an existing path, or null. Relative links resolve against the project
 * folder the agent runs in, so they need one. A trailing `:line[:column]` or `#fragment` is
 * ignored when the path with it doesn't exist. Symlinks are resolved first, so a link can't
 * disguise something launchable. A path inside a `moved` folder that no longer exists is looked
 * up where that folder's files are now.
 */
export async function resolveFileLink(
  href: string,
  base: string | null,
  platform: NodeJS.Platform = process.platform,
  moved: readonly MovedFolder[] = [],
): Promise<FileLinkTarget | null> {
  const linked = candidates(href);
  for (const candidate of [...linked, ...linked.flatMap((path) => relocated(path, moved))]) {
    if (base === null && !isAbsolute(candidate)) continue;
    const target = await realpath(base === null ? candidate : resolve(base, candidate)).catch(
      () => null,
    );
    if (target === null) continue;
    const stats = await stat(target);
    return { path: target, action: launchable(target, stats, platform) ? "reveal" : "open" };
  }
  return null;
}

function candidates(href: string): string[] {
  let path: string;
  if (/^file:/i.test(href)) {
    try {
      path = fileURLToPath(href);
    } catch {
      return [];
    }
  } else {
    path = decode(href);
  }
  const withoutFragment = path.replace(/#.*$/, "");
  const withoutLine = withoutFragment.replace(/:\d+(?::\d+)?$/, "");
  return [...new Set([path, withoutFragment, withoutLine])].filter((variant) => variant !== "");
}

function relocated(path: string, moved: readonly MovedFolder[]): string[] {
  if (!isAbsolute(path)) return [];
  return moved.flatMap(({ from, to }) => {
    const inside = relative(from, path);
    const outside = inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
    return outside ? [] : [resolve(to, inside)];
  });
}

function decode(href: string): string {
  try {
    return decodeURI(href);
  } catch {
    return href;
  }
}

function launchable(
  path: string,
  stats: { isDirectory(): boolean; mode: number },
  platform: NodeJS.Platform,
): boolean {
  const extension = extname(path).toLowerCase();
  if (launchableExtensions.has(extension)) return true;
  if (platform === "win32") return windowsLaunchableExtensions.has(extension);
  // macOS opens executable files in Terminal, which runs them.
  return !stats.isDirectory() && (stats.mode & 0o111) !== 0;
}
