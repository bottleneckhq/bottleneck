import type { ModClient } from "../sdk";
import { taskNoteKey } from "./manifest";
import { createNoteSync, type NoteView } from "./note-sync";

const saveDelayMs = 500;

/**
 * One task's note, in this mod's storage. Every write stays in the change log, so edits save
 * after a pause in typing. Call `flush` when the pane may be about to close.
 */
export function createTaskNote(
  storage: Pick<ModClient["storage"], "get" | "set">,
  taskId: string,
  view: NoteView,
) {
  const key = taskNoteKey(taskId);
  const sync = createNoteSync(({ text }) => storage.set(key, text), view);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function flush() {
    clearTimeout(timer);
    return sync.change();
  }

  return {
    keepMine: sync.keepMine,
    useLatest: sync.useLatest,
    /** Reads the saved note, including changes from another pane on this task. */
    async load() {
      const saved = await storage.get(key);
      sync.receive(typeof saved === "string" ? saved : "");
    },
    edited() {
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), saveDelayMs);
    },
    flush,
  };
}
