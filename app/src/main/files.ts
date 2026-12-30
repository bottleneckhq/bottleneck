import { constants } from "node:fs";
import { open, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";

import {
  maxFileBytes,
  type FileDocument,
  type FileEntry,
  type FileSelection,
} from "../shared/files.js";
import { resolveFileLink, type MovedFolder } from "./file-links.js";

export function isMarkdown(path: string): boolean {
  return [".md", ".markdown"].includes(extname(path).toLowerCase());
}

function inWorkspace(root: string, path: string): boolean {
  const parts = relative(root, path).split(sep);
  return (
    !isAbsolute(relative(root, path)) &&
    parts[0] !== ".." &&
    !parts.some((part) => part.toLowerCase() === ".git")
  );
}

async function workspacePath(root: string, path: string): Promise<string> {
  if (
    path &&
    path
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part.toLowerCase() === ".git" ||
          part.includes("\\") ||
          (process.platform === "win32" && part.includes(":")),
      )
  )
    throw new Error("Invalid workspace path.");
  const target = await realpath(join(root, path));
  if (!inWorkspace(root, target)) throw new Error("This path is outside the workspace.");
  return target;
}

export async function listFiles(base: string | null, directory: string): Promise<FileEntry[]> {
  if (!base) throw new Error("This workspace has no local folder.");
  const path = await workspacePath(await realpath(base), directory);
  const entries = await readdir(path, { withFileTypes: true });
  return entries
    .filter(
      (entry) => entry.name.toLowerCase() !== ".git" && (entry.isDirectory() || entry.isFile()),
    )
    .map((entry): FileEntry => ({
      name: entry.name,
      kind: entry.isDirectory() ? "directory" : "file",
    }))
    .sort(
      (a, b) =>
        Number(b.kind === "directory") - Number(a.kind === "directory") ||
        a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
}

class UnsupportedFile extends Error {}

async function readText(path: string) {
  if (!(await stat(path)).isFile()) throw new UnsupportedFile("Choose a regular text file.");
  const flags =
    process.platform === "win32"
      ? constants.O_RDONLY
      : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const handle = await open(path, flags);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new UnsupportedFile("Choose a regular text file.");
    if (stats.size > maxFileBytes) throw new UnsupportedFile("Files can be up to 1 MiB.");
    const buffer = Buffer.alloc(Math.min(stats.size + 1, maxFileBytes + 1));
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > stats.size) throw new Error("The file grew while opening. Try again.");
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        buffer.subarray(0, length),
      );
    } catch {
      throw new UnsupportedFile("Only UTF-8 text files are supported.");
    }
    if (text.includes("\0")) throw new UnsupportedFile("This is a binary file.");
    return { text, stats };
  } finally {
    await handle.close();
  }
}

export async function canPreviewFile(path: string): Promise<boolean> {
  try {
    await readText(path);
    return true;
  } catch {
    return false;
  }
}

async function locate(
  base: string | null,
  selection: FileSelection,
  moved: readonly MovedFolder[],
) {
  const root = base && (await realpath(base).catch(() => null));
  if (selection.kind === "entry") {
    if (!root) throw new Error("This workspace has no local folder.");
    return { path: await workspacePath(root, selection.path), editable: true };
  }
  const target = await resolveFileLink(selection.href, base, process.platform, moved);
  if (!target) throw new Error("The file doesn't exist.");
  if (target.action === "reveal") throw new Error("This link points to a launchable file.");
  return { path: target.path, editable: root !== null && inWorkspace(root, target.path) };
}

export async function readDocument(
  base: string | null,
  selection: FileSelection,
  moved: readonly MovedFolder[] = [],
): Promise<FileDocument> {
  const { path, editable } = await locate(base, selection, moved);
  const { text } = await readText(path);
  return { path, name: basename(path), text, markdown: isMarkdown(path), editable };
}

/** Serialize saves from different panes and compare again just before replacing the file. */
let saves: Promise<unknown> = Promise.resolve();
export function saveDocument(
  getBase: () => string | null,
  selection: FileSelection,
  expectedPath: string,
  previous: string,
  text: string,
  moved: readonly MovedFolder[] = [],
): Promise<void> {
  const result = saves.then(async () => {
    if (Buffer.byteLength(text) > maxFileBytes || text.includes("\0"))
      throw new Error("Save UTF-8 text up to 1 MiB.");
    const { path, editable } = await locate(getBase(), selection, moved);
    if (!editable || path !== expectedPath)
      throw new Error("The file location changed or is read-only. Reopen it before saving.");
    const current = await readText(path);
    if (current.text !== previous)
      throw new Error("The file changed on disk. Copy your edits or reload before trying again.");
    const temporary = join(dirname(path), `.bottleneck-save-${randomUUID()}`);
    const handle = await open(temporary, "wx", current.stats.mode & 0o777);
    try {
      try {
        await handle.writeFile(text, "utf8");
        await handle.chmod(current.stats.mode & 0o777);
      } finally {
        await handle.close();
      }
      const target = await locate(getBase(), selection, moved);
      const latest = await readText(path);
      if (
        !target.editable ||
        target.path !== path ||
        latest.text !== previous ||
        latest.stats.ino !== current.stats.ino ||
        latest.stats.dev !== current.stats.dev ||
        latest.stats.mode !== current.stats.mode ||
        latest.stats.mtimeMs !== current.stats.mtimeMs
      )
        throw new Error("The file changed on disk. Copy your edits or reload before trying again.");
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  });
  saves = result.catch(() => {});
  return result;
}
