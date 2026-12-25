export interface NoteView {
  text(): string;
  setText(text: string): void;
  /** A conflict asks the user which version to keep. Null clears what was shown. */
  showProblem(problem: { conflict: boolean; message: string } | null): void;
}

/** A textarea turns every line ending into `\n`. */
const lines = (text: string) => text.replace(/\r\n?/g, "\n");

/**
 * Saves the journal or a task's note as the user edits it, and shows changes made elsewhere.
 * Neither side is overwritten without asking when both changed.
 */
export function createNoteSync(
  save: (edit: { text: string; previous: string }) => Promise<void>,
  view: NoteView,
) {
  /** The saved text the editor last matched; null until the first read. */
  let saved: string | null = null;
  /** The newest known saved text. */
  let latest = "";
  let saving = false;
  let conflict = false;

  const edited = () => saved !== null && view.text() !== lines(saved);

  function accept(text: string) {
    saved = text;
    conflict = false;
    view.showProblem(null);
  }

  function showLatest() {
    if (latest === saved) return;
    const same = view.text() === lines(latest);
    if (edited() && !same) {
      conflict = true;
      view.showProblem({
        conflict,
        message: "This text changed somewhere else before your last edits were saved.",
      });
      return;
    }
    accept(latest);
    if (!same) view.setText(latest);
  }

  /** Saves what the editor holds, one save at a time. Call it after edits. */
  async function change(): Promise<void> {
    if (saved === null || saving || conflict || !edited()) return;
    saving = true;
    const text = view.text();
    try {
      await save({ text, previous: saved });
      latest = text;
      accept(text);
    } catch (reason) {
      view.showProblem({
        conflict: false,
        message: `Could not save your edits: ${reason instanceof Error ? reason.message : String(reason)}`,
      });
      // The next edit tries again, unless the new text already explains the failure.
      showLatest();
      return;
    } finally {
      saving = false;
    }
    // The user may have typed more during the save.
    await change();
  }

  return {
    change,
    receive(text: string) {
      latest = text;
      // Saved text can arrive just before the save that wrote it finishes.
      if (!saving) showLatest();
    },
    keepMine() {
      accept(latest);
      return change();
    },
    useLatest() {
      accept(latest);
      view.setText(latest);
    },
  };
}
