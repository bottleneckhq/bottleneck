import { mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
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

/** A dated note's first line. The time compares as text. */
const noteStart = /^[-*+] (?:\[[^\]]\] )?(\d{4}-\d\d-\d\d \d\d:\d\d)(?!\d)/;
/** An unindented line that starts something new, rather than continuing the note above it. */
const blockStart = /^(?:[-*+] |\d+[.)] |#|>|```|~~~|[-*_]{3})/;

/**
 * Sorts neighboring dated notes from newest to oldest. Headings, undated items, and other
 * text stay where they are, and notes don't move past them.
 */
function newestFirst(text: string): string {
  let result = "";
  let notes: { time: string; body: string; gap: string }[] = [];
  function flush() {
    const sorted = [...notes].sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
    // The space between notes stays in place, so sections and the end of the file keep theirs.
    result += notes.map(({ gap }, index) => sorted[index]!.body + gap).join("");
    notes = [];
  }
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const content = line.trimEnd();
    const ending = line.slice(content.length);
    const time = noteStart.exec(line)?.[1];
    const note = notes.at(-1);
    if (time) notes.push({ time, body: content, gap: ending });
    else if (note && !content) note.gap += line;
    else if (
      note &&
      (/^[ \t]/.test(line) || (!/\n\s*\n/.test(note.gap) && !blockStart.test(line)))
    ) {
      note.body += note.gap + content;
      note.gap = ending;
    } else {
      flush();
      result += line;
    }
  }
  flush();
  return result;
}

/** The journal's text with the newest notes first, which is empty until the first note. */
export function readJournal(path: string): Promise<string> {
  return inTurn(async () => newestFirst(await read(path)));
}

async function write(path: string, text: string): Promise<void> {
  // The journal can be a link to a file elsewhere, which stays a link.
  const file = (await realpath(path).catch(missing)) ?? path;
  const mode = (await stat(file).catch(missing))?.mode;
  await mkdir(dirname(file), { recursive: true });
  // Write beside the file, then rename, so a failed write can't truncate the journal.
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, text, { encoding: "utf8", ...(mode !== undefined && { mode }) });
  await rename(temporary, file);
}

/**
 * Replaces the journal with edited text, unless it no longer holds the text the edit began
 * from: General's agents, another pane, or an editor may have changed it since.
 */
export function saveJournal(path: string, input: unknown): Promise<JournalSave> {
  return inTurn(async () => {
    const { text, previous } = editSchema.parse(input);
    const current = await read(path);
    const sorted = newestFirst(current);
    // An edit begins from the sorted text, or from an earlier edit exactly as it was saved.
    if (previous !== current && previous !== sorted) return { saved: false, text: sorted };
    await write(path, text);
    return { saved: true, text };
  });
}

/** Local date and time, such as `2026-12-23 14:05`, so the file reads naturally. */
function timestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Adds a note to the top of the journal as an open list item. */
export function addNote(path: string, input: unknown, now = new Date()): Promise<void> {
  return inTurn(async () => {
    const parsed = noteSchema.safeParse(input);
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid note");
    // Indented lines stay part of the same list item.
    const text = parsed.data.replace(/\n(?=[^\n])/g, "\n  ");
    const note = `- [ ] ${timestamp(now)} ${text}\n`;
    await write(path, newestFirst(insertNote(await read(path), note)));
  });
}

/** Puts a note above the first dated one, or below the title when there are none. */
function insertNote(journal: string, note: string): string {
  if (!journal.trim()) return `# Journal\n\n${note}`;
  const first = new RegExp(noteStart, "m").exec(journal)?.index;
  if (first !== undefined) return journal.slice(0, first) + note + journal.slice(first);
  const title = /^\s*# .*/.exec(journal)?.[0] ?? "";
  const rest = journal.slice(title.length).replace(/^\s*\n/, "");
  return `${title && `${title.trimEnd()}\n\n`}${note}${rest && `\n${rest}`}`;
}
