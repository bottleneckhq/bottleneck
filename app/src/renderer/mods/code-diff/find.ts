import { element } from "./dom";

/** What Find needs from a file in the diff. */
export interface FindableFile {
  path: string;
  node: HTMLDetailsElement;
  /** Renders the file's lines, which are otherwise left out until it is first expanded. */
  render(): void;
}

interface Match {
  file: FindableFile;
  /** A file's name, or the code on one line. */
  element: Element;
  start: number;
  end: number;
}

const inName = ({ element }: Match) => element.matches(".file-name");

function rangeOf({ element, start, end }: Match) {
  const range = new Range();
  range.setStart(element.firstChild!, start);
  range.setEnd(element.firstChild!, end);
  return range;
}

function isBefore(match: Match, place: Pick<Match, "element" | "start">) {
  if (match.element === place.element) return match.start < place.start;
  return Boolean(
    match.element.compareDocumentPosition(place.element) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

/** The first match, in order, that `skip` is false for. `matches.length` if there is none. */
function firstIndex(matches: Match[], skip: (match: Match) => boolean) {
  let low = 0;
  let high = matches.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (skip(matches[middle]!)) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Searches file names and the lines in the diff. Lines it hides are left out until expanded. */
export function mountFind(files: HTMLElement, shownFiles: () => FindableFile[]) {
  const bar = element("div", "find");
  bar.setAttribute("role", "search");
  bar.hidden = true;
  const input = element("input", "find-input");
  input.type = "text";
  input.placeholder = "Find in diff";
  input.spellcheck = false;
  input.setAttribute("aria-label", "Find in diff");
  const count = element("span", "find-count");
  count.setAttribute("role", "status");
  const button = (text: string, label: string, onClick: () => void) => {
    const node = element("button", "icon-button", text);
    node.type = "button";
    node.title = label;
    node.setAttribute("aria-label", label.replace(/ \(.*/, ""));
    node.addEventListener("click", onClick);
    return node;
  };
  const previous = button("↑", "Previous match (⇧↵)", () => step(-1));
  const next = button("↓", "Next match (↵)", () => step(1));
  bar.append(input, count, previous, next, button("✕", "Close (Esc)", close));

  let matches: Match[] = [];
  let index = -1;
  /** The last match jumped to, or the text selected when Find opened. Searches go on from it. */
  let place: (Pick<Match, "element" | "start"> & { path: string; ordinal: number }) | null = null;

  function search(): Match[] {
    if (!input.value) return [];
    // Unlike comparing lowercase copies, this keeps offsets right for letters such as "İ".
    const pattern = new RegExp(input.value.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), "giu");
    return shownFiles().flatMap((file) => {
      file.render();
      return Array.from(file.node.querySelectorAll(".file-name, .code")).flatMap((element) =>
        Array.from(element.textContent.matchAll(pattern), (found) => ({
          file,
          element,
          start: found.index,
          end: found.index + found[0].length,
        })),
      );
    });
  }

  /** The match to go on from: the one at `place` or after it, else the first one in view. */
  function nearest() {
    if (!matches.length) return -1;
    let found: number | undefined;
    if (place?.element.isConnected) {
      const from = place;
      found = firstIndex(matches, (match) => isBefore(match, from));
    } else if (place) {
      // A refresh replaced the file.
      const { path, ordinal } = place;
      const inFile = matches.filter(({ file }) => file.path === path);
      if (inFile.length) found = matches.indexOf(inFile[Math.min(ordinal, inFile.length - 1)]!);
    }
    if (found === undefined) {
      const { top } = files.getBoundingClientRect();
      found = firstIndex(matches, (match) => {
        // A name sticks to the top while its file scrolls, so use the file's own position.
        const row = inName(match) || !match.file.node.open ? match.file.node : match.element;
        return row.getBoundingClientRect().top < top;
      });
    }
    return found % matches.length;
  }

  function select(to: number) {
    index = to;
    const match = matches[index];
    if (match) {
      const { file, element, start } = match;
      const first = matches.findIndex((other) => other.file === file);
      place = { element, start, path: file.path, ordinal: index - first };
      CSS.highlights.set("find-current", new Highlight(rangeOf(match)));
    } else CSS.highlights.delete("find-current");
    count.textContent = !input.value
      ? ""
      : match
        ? `${index + 1} of ${matches.length}`
        : "No results";
    previous.disabled = next.disabled = !match;
  }

  /** Searches again, without scrolling. */
  function refresh() {
    if (bar.hidden) return;
    matches = search();
    // Highlights leave the page alone, so comments and text selection keep working.
    const all = new Highlight();
    for (const { element, start, end } of matches) {
      const text = element.firstChild!;
      // Thousands of live ranges would slow down every later change to the page.
      all.add(
        new StaticRange({
          startContainer: text,
          startOffset: start,
          endContainer: text,
          endOffset: end,
        }),
      );
    }
    CSS.highlights.set("find", all);
    select(nearest());
  }

  function reveal() {
    const match = matches[index];
    if (!match) return;
    const { node } = match.file;
    if (!inName(match)) node.open = true;
    const view = files.getBoundingClientRect();
    const name = node.querySelector("summary")!.offsetHeight;
    if (inName(match)) {
      const { top } = node.getBoundingClientRect();
      if (top < view.top || top + name > view.bottom) files.scrollTop += top - view.top;
      return;
    }
    const range = rangeOf(match);
    const { top, bottom } = range.getBoundingClientRect();
    // The file's name covers its first lines while they scroll.
    if (top < view.top + name || bottom > view.bottom)
      files.scrollTop += (top + bottom - view.top - name - view.bottom) / 2;
    const patch = match.element.closest(".patch")!;
    const { left, right } = range.getBoundingClientRect();
    const across = patch.getBoundingClientRect();
    if (left < across.left || right > across.right)
      patch.scrollLeft += (left + right - across.left - across.right) / 2;
  }

  function step(by: -1 | 1) {
    if (!matches.length) return;
    select((index + by + matches.length) % matches.length);
    reveal();
  }

  function open() {
    let changed = bar.hidden;
    const selection = getSelection();
    const text = selection?.toString() ?? "";
    if (selection?.rangeCount && text.trim() && !text.includes("\n")) {
      const { startContainer, startOffset } = selection.getRangeAt(0);
      const code = startContainer.parentElement?.closest(".code");
      if (code && files.contains(code)) {
        input.value = text;
        place = { element: code, start: startOffset, path: "", ordinal: 0 };
        changed = true;
      }
    }
    bar.hidden = false;
    input.focus();
    input.select();
    if (!changed) return;
    refresh();
    reveal();
  }

  function close() {
    const target = matches[index]?.element.closest<HTMLElement>(".patch, summary");
    bar.hidden = true;
    matches = [];
    index = -1;
    place = null;
    CSS.highlights.delete("find");
    CSS.highlights.delete("find-current");
    target?.focus({ preventScroll: true });
  }

  input.addEventListener("input", () => {
    if (!input.value) place = null;
    refresh();
    reveal();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    step(event.shiftKey ? -1 : 1);
  });
  // Handled here rather than on the bar, so that they work from anywhere in the diff.
  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey) return;
    const command = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (command && key === "f" && !event.shiftKey) open();
    else if (command && key === "g") {
      if (bar.hidden) open();
      else step(event.shiftKey ? -1 : 1);
    } else if (key === "escape" && !command && !bar.hidden) close();
    else return;
    // Unhandled, Escape would close the task's workspace.
    event.preventDefault();
  });

  return { bar, refresh };
}
