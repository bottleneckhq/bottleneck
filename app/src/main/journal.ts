import { mkdir, open, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { z } from "zod";

import type { JournalSave } from "../shared/ipc.js";

/** The journal's name in General's folder, where General's agents can read and edit it. */
export const journalFile = "journal.md";

const noteSchema = z
  .string()
  .transform((text) => text.replace(/\r\n?/g, "\n").trim())
  .pipe(
    z.string().min(1, "Write a note first").max(20_000, "Notes can be up to 20,000 characters"),
  );

const editSchema = z.object({ text: z.string(), previous: z.string() });

let last: Promise<unknown> = Promise.resolve();
/** Runs one read or write at a time, so a save can't drop a note added while it runs. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const result = last.then(run);
  last = result.catch(() => {});
  return result;
}

function missing(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null;
  throw error;
}

async function read(path: string): Promise<string> {
  return (await readFile(path, "utf8").catch(missing)) ?? "";
}

/** The journal's text, which is empty until the first note. */
export function readJournal(path: string): Promise<string> {
  return inTurn(() => read(path));
}

/**
 * Replaces the journal with edited text, unless it no longer holds the text the edit began
 * from: General's agents, another pane, or an editor may have changed it since.
 */
export function saveJournal(path: string, input: unknown): Promise<JournalSave> {
  return inTurn(async () => {
    const { text, previous } = editSchema.parse(input);
    const current = await read(path);
    if (current !== previous) return { saved: false, text: current };
    // The journal can be a link to a file elsewhere, which stays a link.
    const file = (await realpath(path).catch(missing)) ?? path;
    const mode = (await stat(file).catch(missing))?.mode;
    await mkdir(dirname(file), { recursive: true });
    // Write beside the file, then rename, so a failed write can't truncate the journal.
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, text, { encoding: "utf8", ...(mode !== undefined && { mode }) });
    await rename(temporary, file);
    return { saved: true, text };
  });
}

/** Local date and time, such as `2026-12-23 14:05`, so the file reads naturally. */
function timestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Adds a note to the end of the journal as an open list item. Only ever appends, because
 * the user and their agents edit the same file.
 */
export function addNote(path: string, input: unknown, now = new Date()): Promise<void> {
  return inTurn(() => append(path, input, now));
}

async function append(path: string, input: unknown, now: Date): Promise<void> {
  const parsed = noteSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid note");
  // Indented lines stay part of the same list item.
  const text = parsed.data.replace(/\n(?=[^\n])/g, "\n  ");
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, "a+");
  try {
    const { size } = await file.stat();
    let before = "# Journal\n\n";
    if (size > 0) {
      const last = await file.read(Buffer.alloc(1), 0, 1, size - 1);
      before = last.buffer.toString() === "\n" ? "" : "\n";
    }
    await file.appendFile(`${before}- [ ] ${timestamp(now)} ${text}\n`, "utf8");
  } finally {
    await file.close();
  }
}
