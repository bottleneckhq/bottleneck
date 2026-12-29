/** Marks a rendered reference link with the reference it stands for. */
export const referenceAttribute = "data-reference";
/** Marks a reference link that shows its author's text instead of the generated label. */
export const customLabelAttribute = "data-reference-label";

/**
 * Copies the references behind selected links, because the generated label identifies nothing
 * once pasted. Selections without reference links keep the browser's own copy.
 */
export function copyReferences(event: ClipboardEvent) {
  if (event.defaultPrevented || !event.clipboardData) return;
  const selection = document.getSelection();
  const text = selection && selectedTextWithReferences(selection);
  if (!text) return;
  event.preventDefault();
  event.clipboardData.setData("text/plain", text);
}

/** The selected text with each reference link written out, or null when it has none. */
function selectedTextWithReferences(selection: Selection): string | null {
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const { commonAncestorContainer: ancestor } = range;
  const scope = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  const around = scope?.closest(`[${referenceAttribute}]`);
  // Selecting part of an author's own link text copies just that text.
  if (around?.hasAttribute(customLabelAttribute)) return null;
  const links = around
    ? [around]
    : [...(scope?.querySelectorAll(`[${referenceAttribute}]`) ?? [])].filter((link) =>
        selectsText(range, link),
      );
  if (links.length === 0) return null;

  // Write the references into the page while reading the selection, so the browser still decides
  // line breaks and which text is selectable. This all happens before the next paint.
  const expanded = range.cloneRange();
  const first = links[0]!;
  const last = links.at(-1)!;
  if (first.contains(range.startContainer)) expanded.setStartBefore(first);
  if (last.contains(range.endContainer)) expanded.setEndAfter(last);
  const restore: (() => void)[] = [];
  try {
    for (const link of links) restore.push(writeOut(link));
    selection.removeAllRanges();
    selection.addRange(expanded);
    return selection.toString();
  } finally {
    for (const undo of restore) undo();
    selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  }
}

/** Whether the range covers any of the link's text, not just its edge. */
function selectsText(range: Range, link: Element): boolean {
  if (!range.intersectsNode(link)) return false;
  const part = document.createRange();
  part.selectNodeContents(link);
  if (link.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
  if (link.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
  return part.toString() !== "";
}

/** Shows a link's reference, as Markdown when it has its own text. Returns how to undo it. */
function writeOut(link: Element): () => void {
  const reference = link.getAttribute(referenceAttribute)!;
  if (link.hasAttribute(customLabelAttribute)) {
    const open = document.createTextNode("[");
    const close = document.createTextNode(`](${reference})`);
    link.prepend(open);
    link.append(close);
    return () => {
      open.remove();
      close.remove();
    };
  }
  // Change the text in place: React keeps hold of this node.
  const label = link.firstChild as Text;
  const { data } = label;
  label.data = reference;
  return () => {
    label.data = data;
  };
}
