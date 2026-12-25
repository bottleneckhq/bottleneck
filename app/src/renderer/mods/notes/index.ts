import { renderMarkdown } from "./markdown";
import { createNoteSync, type NoteView } from "./note-sync";
import { createTaskNote } from "./task-note";
import "./style.css";

const sdk = window.bottleneckMod;
const root = document.getElementById("root")!;

const toolbar = document.createElement("header");
const write = modeButton("Write", false);
const preview = modeButton("Preview", true);
const unsaved = document.createElement("span");
unsaved.className = "unsaved";
unsaved.textContent = "Unsaved";
unsaved.title =
  "This note is discarded when its pane closes. Notes in a task's workspace are saved with the task.";
unsaved.hidden = true;
toolbar.append(write, preview, unsaved);

const editor = document.createElement("textarea");
editor.setAttribute("aria-label", "Notes");
editor.placeholder = "Write notes in Markdown…";

const rendered = document.createElement("article");
rendered.setAttribute("aria-label", "Notes preview");
rendered.tabIndex = 0;

const notice = document.createElement("div");
notice.className = "notice";
notice.setAttribute("role", "alert");
notice.hidden = true;

root.append(toolbar, notice, editor, rendered);

let previewing = false;
let empty = "Nothing to preview.";
/** The user's journal, when the shell opened this pane to show it instead of a note. */
let journal: ReturnType<typeof createNoteSync> | null = null;
/** The note saved for the task this pane was opened on. Without one, the note is not saved. */
let taskNote: ReturnType<typeof createTaskNote> | null = null;

function modeButton(label: string, showPreview: boolean) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.title = `${label} (⌘E)`;
  button.addEventListener("click", () => setPreview(showPreview));
  return button;
}

function setPreview(value: boolean) {
  previewing = value;
  write.setAttribute("aria-pressed", String(!previewing));
  preview.setAttribute("aria-pressed", String(previewing));
  render();
  editor.hidden = previewing;
  rendered.hidden = !previewing;
  focusContent();
}

function render() {
  if (!previewing) return;
  if (editor.value.trim()) rendered.innerHTML = renderMarkdown(editor.value);
  else rendered.textContent = empty;
}

/** Shows saved text in the editor, and asks the user when it conflicts with their edits. */
function noteView(sync: () => Pick<ReturnType<typeof createNoteSync>, "keepMine" | "useLatest">) {
  return {
    text: () => editor.value,
    setText(text) {
      const { selectionStart, selectionEnd, scrollTop } = editor;
      editor.value = text;
      editor.setSelectionRange(selectionStart, selectionEnd);
      editor.scrollTop = scrollTop;
      render();
    },
    showProblem(problem) {
      if (!problem) showNotice(null);
      else if (!problem.conflict) showNotice(problem.message);
      else
        showNotice(
          problem.message,
          noticeButton("Keep mine", () => void sync().keepMine()),
          noticeButton("Use the other version", () => sync().useLatest()),
        );
    },
  } satisfies NoteView;
}

function showNotice(message: string | null, ...buttons: HTMLButtonElement[]) {
  notice.hidden = message === null;
  notice.replaceChildren(message ?? "", ...buttons);
}

function openJournal() {
  const sync = createNoteSync(
    (edit) => sdk.savePaneData(edit),
    noteView(() => sync),
  );
  editor.setAttribute("aria-label", "Journal");
  rendered.setAttribute("aria-label", "Journal preview");
  editor.addEventListener("input", () => void sync.change());
  setPreview(true);
  return sync;
}

function openTaskNote(taskId: string) {
  const note = createTaskNote(
    sdk.storage,
    taskId,
    noteView(() => note),
  );
  editor.setAttribute("aria-label", "Task notes");
  rendered.setAttribute("aria-label", "Task notes preview");
  editor.placeholder = "Write notes for this task in Markdown…";
  editor.readOnly = true;
  editor.addEventListener("input", () => note.edited());
  // Closing the pane unloads this frame without warning, so save as soon as the user stops
  // typing here or presses the modifier of a shortcut such as Cmd/Ctrl+W.
  editor.addEventListener("blur", () => void note.flush());
  window.addEventListener("keydown", (event) => {
    if (event.key === "Meta" || event.key === "Control") void note.flush();
  });
  // Another pane may have changed the note since this one was last used.
  window.addEventListener("focus", () => void loadTaskNote());
  return note;
}

async function loadTaskNote() {
  if (!taskNote) return;
  try {
    await taskNote.load();
    if (!editor.readOnly) return;
    editor.readOnly = false;
    showNotice(null);
  } catch (reason) {
    // Once the note is open, a failed save reports the problem instead.
    if (!editor.readOnly) return;
    showNotice(
      `Could not open this task's notes: ${reason instanceof Error ? reason.message : String(reason)}`,
      noticeButton("Retry", () => void loadTaskNote()),
    );
  }
}

function noticeButton(label: string, run: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", () => {
    run();
    focusContent();
  });
  return button;
}

function focusContent() {
  (previewing ? rendered : editor).focus({ preventScroll: true });
}

window.addEventListener("keydown", (event) => {
  if (event.isComposing || event.altKey || event.shiftKey) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "e") {
    event.preventDefault();
    if (!event.repeat) setPreview(!previewing);
  } else if (
    event.key === "Escape" &&
    document.activeElement === editor &&
    (!journal || !notice.hidden)
  ) {
    // Escape can unload this pane and any unsaved text, so the first one only stops typing.
    // The journal is already saved, unless a notice says otherwise.
    event.preventDefault();
    editor.blur();
  }
});

setPreview(false);
sdk.onPaneData((data) => {
  if (!data || typeof data !== "object" || Array.isArray(data) || !("journal" in data)) return;
  const { journal: text, error } = data;
  journal ??= openJournal();
  editor.readOnly = typeof text !== "string";
  if (typeof text === "string") {
    empty = "Your journal is empty.";
    journal.receive(text);
  } else {
    empty =
      typeof error === "string" ? `Could not read the journal: ${error}` : "Opening your journal…";
  }
  render();
});
sdk.onVisibilityChange((visible) => {
  if (!visible) {
    void taskNote?.flush();
    return;
  }
  const taskId = sdk.getTaskId();
  unsaved.hidden = Boolean(taskId || journal);
  if (taskId && !journal) {
    taskNote ??= openTaskNote(taskId);
    void loadTaskNote();
  }
  focusContent();
});
