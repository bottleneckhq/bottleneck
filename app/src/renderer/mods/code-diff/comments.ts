import type { DiffComparison } from "#api";

import type { ReplyComment } from "../../../contract/mod/comments";
import type { ModClient } from "../sdk/index";
import { element, textButton } from "./dom";
import { excerptLine, findExcerpt, lineNumber, type PatchLine } from "./patch";

/** A line on screen. */
export interface LineRow {
  element: HTMLElement;
  line: PatchLine;
}

/** What comments need from a file in the diff. */
export interface CommentableFile {
  path: string;
  /** False for a file without a text diff. */
  hasText: boolean;
  /** Its lines on screen, with null where others are hidden. Null until it is first expanded. */
  rows(): (LineRow | null)[] | null;
  /** Every line, including hidden ones. Undefined while they load, and null if they can't. */
  allLines(): PatchLine[] | null | undefined;
  /** The row that stands in for a hidden line. */
  gapAt(line: number): HTMLElement | null;
}

type Store = Pick<ModClient["comments"], "add" | "update" | "remove">;

interface Entry {
  /** As saved in the reply, or with no text until it is first added. */
  comment: ReplyComment;
  saved: boolean;
  /** The text being edited; null while the comment is only shown. */
  draft: string | null;
  number: number;
  busy: boolean;
  error: string;
  outdated: boolean;
  node: HTMLElement;
  paint(): void;
  focus(): void;
}

interface Place {
  /** The comment goes under this row. */
  anchor: HTMLElement;
  first: PatchLine;
  last: PatchLine;
  rows: HTMLElement[];
}

const maxExcerpt = 20_000;
const maxText = 10_000;

function lineRange({ start, end }: ReplyComment): string {
  const from = `${start.side === "old" ? "old " : ""}line ${start.line}`;
  if (start.side !== end.side) return `${from} to ${end.side} line ${end.line}`;
  if (start.line === end.line) return from;
  return `${start.side === "old" ? "old " : ""}lines ${start.line}–${end.line}`;
}

/** The lines from one row to another, stopping where the diff hides some. */
function rowsBetween(from: HTMLElement, to: HTMLElement): HTMLElement[] {
  const down = Boolean(from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING);
  const rows = [from];
  let node: Element | null = from;
  while (node !== to) {
    node = down ? node.nextElementSibling : node.previousElementSibling;
    if (!(node instanceof HTMLElement) || node.matches(".gap, .hunk")) break;
    if (node.matches(".line")) rows.push(node);
  }
  return down ? rows : rows.reverse();
}

/**
 * Comments on lines of the diff. They are kept in the task's unsent reply, except for ones still
 * being written, which stay here through refreshes and changes of comparison.
 */
export function mountComments(
  files: HTMLElement,
  store: Store,
  fileOf: (row: HTMLElement) => CommentableFile | undefined,
  onError: (message: string) => void,
) {
  const entries = new Map<string, Entry>();
  let available = false;
  let shown: {
    /** The extra directory the files are in, or null for the project folder. */
    directory: string | null;
    compare: DiffComparison;
    files: Map<string, CommentableFile>;
  } | null = null;

  const outdated = element("section", "outdated");
  outdated.setAttribute("aria-label", "Outdated comments");
  outdated.hidden = true;

  function createEntry(comment: ReplyComment, saved: boolean): Entry {
    const node = element("div", "comment");
    const card = element("div", "comment-card");
    node.append(card);
    const place = element("span", "comment-place");
    const badge = element("span", "comment-outdated", "Outdated");
    badge.title = "These lines are no longer in the diff. The comment can still be sent.";
    const edit = textButton("Edit", () => {
      entry.draft = entry.comment.text;
      entry.paint();
      entry.focus();
    });
    const remove = textButton("Remove", () => void run(() => store.remove(entry.comment.id)));
    const header = element("div", "comment-header");
    header.append(place, badge, edit, remove);
    const excerpt = element("pre", "comment-excerpt");
    const text = element("p", "comment-text");
    const input = element("textarea", "comment-input");
    input.rows = 2;
    input.maxLength = maxText;
    input.placeholder = "Ask about this code or request a change…";
    const error = element("p", "comment-error");
    error.setAttribute("role", "alert");
    const hint = element("span", "comment-hint", "⌘↵ to add to your reply");
    const cancel = textButton("Cancel", close);
    const submit = textButton("", () => void save(), "primary");
    const actions = element("div", "comment-actions");
    actions.append(hint, cancel, submit);
    card.append(header, excerpt, text, input, error, actions);

    async function run(action: () => Promise<void>) {
      if (entry.busy) return false;
      entry.busy = true;
      entry.error = "";
      entry.paint();
      try {
        await action();
        return true;
      } catch (reason) {
        entry.error = reason instanceof Error ? reason.message : "Could not save the comment.";
        return false;
      } finally {
        entry.busy = false;
        entry.paint();
      }
    }

    function close() {
      const patch = node.closest<HTMLElement>(".patch");
      entry.draft = null;
      if (entry.saved) entry.paint();
      else discard(entry);
      layout();
      patch?.focus({ preventScroll: true });
    }

    async function save() {
      const next = (entry.draft ?? "").trim();
      if (!next) return;
      const comment = { ...entry.comment, text: next };
      const editing = entry.saved;
      if (!(await run(() => (editing ? store.update(comment) : store.add(comment))))) return;
      // A new comment closes when the reply reports it. This one can have been sent meanwhile.
      if (!editing || !entry.saved) return;
      entry.comment = { ...entry.comment, text: next };
      close();
    }

    input.addEventListener("input", () => {
      entry.draft = input.value;
      submit.disabled = !input.value.trim();
    });
    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void save();
      } else if (event.key === "Escape") {
        // Unhandled, it would close the task's workspace.
        event.preventDefault();
        if (!entry.busy && input.value.trim() === entry.comment.text) close();
      }
    });

    const entry: Entry = {
      comment,
      saved,
      draft: saved ? null : "",
      number: 0,
      busy: false,
      error: "",
      outdated: false,
      node,
      paint() {
        const { comment, draft, busy } = entry;
        const editing = draft !== null;
        const where = `${entry.outdated ? `${comment.path}, ` : ""}${lineRange(comment)}`;
        place.textContent = entry.saved
          ? `Comment ${entry.number} · ${where}`
          : `Comment on ${where}`;
        input.setAttribute("aria-label", place.textContent);
        badge.hidden = excerpt.hidden = !entry.outdated;
        excerpt.textContent = comment.excerpt;
        edit.hidden = remove.hidden = text.hidden = editing;
        input.hidden = actions.hidden = !editing;
        text.textContent = comment.text;
        if (editing && input.value !== draft) input.value = draft;
        input.readOnly = busy;
        edit.disabled = remove.disabled = cancel.disabled = busy;
        submit.disabled = busy || !draft?.trim();
        submit.textContent = entry.saved ? "Save" : "Add comment";
        error.textContent = entry.error;
        error.hidden = !entry.error;
      },
      focus() {
        input.focus({ preventScroll: true });
        node.scrollIntoView({ block: "nearest" });
      },
    };
    entries.set(comment.id, entry);
    entry.paint();
    return entry;
  }

  function discard(entry: Entry) {
    entries.delete(entry.comment.id);
    entry.node.remove();
  }

  /** Null hides a comment that isn't about this comparison. Undefined is not known yet. */
  function locate({ comment }: Entry): Place | "outdated" | null | undefined {
    if (!shown || (comment.directory ?? null) !== shown.directory) return null;
    const same = JSON.stringify(comment.compare) === JSON.stringify(shown.compare);
    const lost = same ? "outdated" : null;
    const file = shown.files.get(comment.path);
    if (!file?.hasText) return lost;
    const rows = file.rows();
    if (!rows) return null;
    const visible = findExcerpt(
      rows.map((row) => row?.line ?? null),
      comment,
    );
    if (visible) {
      const quoted = rows.slice(visible.first, visible.last + 1).map((row) => row!);
      const last = quoted.at(-1)!;
      return {
        anchor: last.element,
        first: quoted[0]!.line,
        last: last.line,
        rows: quoted.map((row) => row.element),
      };
    }
    if (!same) return null;
    // A refresh hides unchanged lines that were expanded, so they may still be there.
    const all = file.allLines();
    if (all === undefined) return undefined;
    const hidden = all && findExcerpt(all, comment);
    if (!hidden) return lost;
    const last = all[hidden.last]!;
    const anchor =
      rows.find((row) => row?.line.before === last.before && row?.line.after === last.after)
        ?.element ?? file.gapAt(Number(last.after));
    return anchor ? { anchor, first: all[hidden.first]!, last, rows: [] } : lost;
  }

  /** Moves without taking focus from a comment being written. */
  function keepFocus(change: () => void) {
    const active = document.activeElement;
    change();
    if (active instanceof HTMLElement && active.isConnected && active !== document.activeElement)
      active.focus({ preventScroll: true });
  }

  /**
   * Puts each comment under its lines. `moved` saves their new line numbers, only after reading
   * the diff: another pane may show an older one, and the two would keep correcting each other.
   */
  function layout(moved = false) {
    if (!shown) return;
    for (const row of files.querySelectorAll(".line.commented")) row.classList.remove("commented");
    const ends = new Map<HTMLElement, HTMLElement>();
    const lost: HTMLElement[] = [];
    keepFocus(() => {
      for (const entry of entries.values()) {
        const place = locate(entry);
        if (place === undefined) continue;
        entry.outdated = place === "outdated";
        if (place === null) entry.node.remove();
        else if (place === "outdated") lost.push(entry.node);
        else {
          if (moved) follow(entry, place);
          if (entry.draft !== null) for (const row of place.rows) row.classList.add("commented");
          const previous = ends.get(place.anchor) ?? place.anchor;
          if (previous.nextElementSibling !== entry.node) previous.after(entry.node);
          ends.set(place.anchor, entry.node);
        }
        entry.paint();
      }
      if (
        lost.length !== outdated.children.length ||
        lost.some((node, i) => node !== outdated.children[i])
      )
        outdated.replaceChildren(...lost);
      outdated.hidden = lost.length === 0;
    });
  }

  function follow(entry: Entry, { first, last }: Place) {
    const { comment } = entry;
    if (JSON.stringify(comment.compare) !== JSON.stringify(shown?.compare)) return;
    const start = lineNumber(first);
    const end = lineNumber(last);
    if (start.line === comment.start.line && end.line === comment.end.line) return;
    entry.comment = { ...comment, start, end };
    // The excerpt still identifies the lines if this fails, and the next refresh retries.
    if (entry.saved) store.update(entry.comment).catch(() => {});
  }

  function begin(file: CommentableFile, lines: PatchLine[]) {
    if (!shown) return;
    const excerpt = lines.map(excerptLine).join("\n");
    if (excerpt.length > maxExcerpt) {
      onError("Select fewer lines to comment on.");
      return;
    }
    for (const entry of entries.values())
      if (!entry.saved && !entry.busy && !entry.draft?.trim()) discard(entry);
    const entry = createEntry(
      {
        // `crypto.randomUUID` isn't available in every mod frame.
        id: Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) =>
          part.toString(16).padStart(8, "0"),
        ).join(""),
        path: file.path,
        ...(shown.directory !== null && { directory: shown.directory }),
        compare: shown.compare,
        start: lineNumber(lines[0]!),
        end: lineNumber(lines.at(-1)!),
        excerpt,
        text: "",
      },
      false,
    );
    layout();
    entry.focus();
  }

  // One button follows the pointer, rather than one on every line of a large diff.
  const add = element("button", "add-comment", "+");
  add.type = "button";
  add.title = "Comment on this line, or drag to select more";
  add.setAttribute("aria-label", "Comment on this line");
  let drag: { from: HTMLElement; rows: HTMLElement[] } | null = null;

  function select(rows: HTMLElement[]) {
    for (const row of drag?.rows ?? []) row.classList.remove("selecting");
    if (!drag) return;
    drag.rows = rows;
    for (const row of rows) row.classList.add("selecting");
  }
  function endDrag() {
    select([]);
    drag = null;
  }

  files.addEventListener("pointerover", (event) => {
    if (!available || drag || !(event.target instanceof Element)) return;
    const sign = event.target.closest(".line")?.querySelector(".sign");
    if (sign && add.parentElement !== sign) sign.append(add);
  });
  files.addEventListener("pointerleave", () => {
    if (!drag) add.remove();
  });
  files.addEventListener("pointerdown", (event) => {
    if (!available || event.button !== 0 || !(event.target instanceof Element)) return;
    const row = event.target.closest(".number, .add-comment")?.closest<HTMLElement>(".line");
    if (!row) return;
    // Don't select text while dragging over the lines.
    event.preventDefault();
    files.setPointerCapture(event.pointerId);
    drag = { from: row, rows: [] };
    select([row]);
  });
  files.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const row = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>(".line");
    if (row && row.parentElement === drag.from.parentElement) select(rowsBetween(drag.from, row));
  });
  files.addEventListener("pointerup", () => {
    if (!drag) return;
    const { from, rows } = drag;
    endDrag();
    // A refresh can replace the file during a drag.
    const file = from.isConnected ? fileOf(from) : undefined;
    const elements = new Set(rows);
    const lines = (file?.rows() ?? []).flatMap((row) =>
      row && elements.has(row.element) ? [row.line] : [],
    );
    if (file && lines.length > 0) begin(file, lines);
  });
  files.addEventListener("lostpointercapture", () => {
    if (drag) endDrag();
  });

  return {
    outdated,
    keepFocus,
    layout,
    /** The comments in the reply changed, or it can't take any. */
    setComments(comments: ReplyComment[] | null) {
      available = comments !== null;
      files.classList.toggle("can-comment", available);
      if (!available) add.remove();
      const ids = new Set(comments?.map(({ id }) => id));
      for (const entry of entries.values()) {
        if (!entry.saved || ids.has(entry.comment.id)) continue;
        // Sent or removed while it was being edited: keep the new text as another comment.
        if (entry.draft !== null && entry.draft.trim() !== entry.comment.text) entry.saved = false;
        else discard(entry);
      }
      comments?.forEach((comment, index) => {
        const entry = entries.get(comment.id) ?? createEntry(comment, true);
        if (!entry.saved) {
          entry.draft = null;
          if (entry.node.contains(document.activeElement))
            entry.node.closest<HTMLElement>(".patch")?.focus({ preventScroll: true });
        }
        entry.saved = true;
        entry.comment = comment;
        entry.number = index + 1;
      });
      layout();
    },
    /** Call after the files of a comparison are on screen. */
    setDiff(directory: string | null, compare: DiffComparison, next: Map<string, CommentableFile>) {
      shown = { directory, compare, files: next };
      layout(true);
    },
    clearDiff() {
      shown = null;
    },
  };
}
