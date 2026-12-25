export interface ShortcutAnchor {
  left: number;
  top: number;
  bottom: number;
}

/** Mirror the textarea's text layout, including wrapping, padding, and scrolling. */
export function shortcutAnchor(
  input: HTMLTextAreaElement,
  start: number,
  end: number,
): ShortcutAnchor {
  const document = input.ownerDocument;
  const view = document.defaultView!;
  const computed = view.getComputedStyle(input);
  const mirror = document.createElement("div");
  for (const property of [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "font-variant",
    "line-height",
    "letter-spacing",
    "word-spacing",
    "text-indent",
    "text-transform",
    "text-align",
    "direction",
    "tab-size",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
    "word-break",
    "overflow-wrap",
  ])
    mirror.style.setProperty(property, computed.getPropertyValue(property));
  const borderWidth = parseFloat(computed.borderLeftWidth) + parseFloat(computed.borderRightWidth);
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    pointerEvents: "none",
    left: "0",
    top: "0",
    margin: "0",
    boxSizing: "border-box",
    borderStyle: "solid",
    height: "auto",
    width: `${input.clientWidth + borderWidth}px`,
    whiteSpace: input.wrap === "off" ? "pre" : "pre-wrap",
    overflowWrap: "break-word",
  });
  mirror.setAttribute("aria-hidden", "true");
  mirror.append(document.createTextNode(input.value.slice(0, start)));
  const trigger = document.createElement("span");
  trigger.textContent = input.value.slice(start, end);
  const caret = document.createElement("span");
  caret.textContent = input.value.slice(end) || "\u200b";
  mirror.append(trigger, caret);
  document.body.append(mirror);
  try {
    const triggerRect = trigger.getClientRects()[0] ?? trigger.getBoundingClientRect();
    const caretRect = caret.getClientRects()[0] ?? caret.getBoundingClientRect();
    const mirrorRect = mirror.getBoundingClientRect();
    const inputRect = input.getBoundingClientRect();
    const lineHeight = parseFloat(computed.lineHeight) || parseFloat(computed.fontSize) * 1.2;
    const top = inputRect.top + caretRect.top - mirrorRect.top - input.scrollTop;
    // When a long shortcut wraps, keep the menu on the caret's current line.
    const left =
      Math.abs(triggerRect.top - caretRect.top) < lineHeight / 2
        ? triggerRect.left
        : caretRect.left;
    return {
      left: inputRect.left + left - mirrorRect.left - input.scrollLeft,
      top,
      bottom: top + lineHeight,
    };
  } finally {
    mirror.remove();
  }
}

/** Stay beside the typed shortcut, flipping above its line only when space requires it. */
export function suggestionPlacement(
  anchor: ShortcutAnchor,
  viewport: { width: number; height: number },
  menu: { width: number; height: number },
) {
  const margin = 8;
  const gap = 4;
  const width = Math.max(0, Math.min(menu.width, viewport.width - margin * 2));
  const below = Math.max(0, viewport.height - margin - anchor.bottom - gap);
  const above = Math.max(0, anchor.top - gap - margin);
  const height = Math.min(230, menu.height);
  const side = below >= Math.min(height, 120) || below >= above ? "below" : "above";
  const maxHeight = Math.min(230, side === "below" ? below : above);
  return {
    left: Math.max(margin, Math.min(anchor.left, viewport.width - margin - width)),
    top:
      side === "below"
        ? anchor.bottom + gap
        : Math.max(margin, anchor.top - gap - Math.min(height, maxHeight)),
    width,
    maxHeight,
    side,
  };
}
