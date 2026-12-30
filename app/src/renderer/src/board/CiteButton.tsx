import { useEffect, useState, type RefObject } from "react";

import { selectedText } from "./citation-text";
import detail from "./TaskDetail.module.css";

const maxExcerpt = 20_000;

/** Offers to cite the text selected within one response in the feed. */
export function CiteButton({
  feed,
  onCite,
}: {
  feed: RefObject<HTMLDivElement | null>;
  onCite: (excerpt: string) => void;
}) {
  const [target, setTarget] = useState<{ excerpt: string; top: number; left: number } | null>(null);

  useEffect(() => {
    let dragging = false;
    function update() {
      const element = feed.current;
      const selection = window.getSelection();
      if (dragging || !element || !selection || selection.isCollapsed || !selection.rangeCount)
        return setTarget(null);
      const range = selection.getRangeAt(0);
      const responseOf = (node: Node) =>
        (node instanceof Element ? node : node.parentElement)?.closest("[data-citable]");
      const response = responseOf(range.startContainer);
      if (!response || response !== responseOf(range.endContainer) || !element.contains(response))
        return setTarget(null);
      const excerpt = selectedText(range, response).slice(0, maxExcerpt).trim();
      const selected = range.getBoundingClientRect();
      const view = element.getBoundingClientRect();
      if (!excerpt || selected.bottom < view.top || selected.top > view.bottom)
        return setTarget(null);
      // Above the selection, or below it when that would leave the feed.
      const above = selected.top - view.top - 32;
      setTarget({
        excerpt,
        top: above >= 0 ? above : Math.min(selected.bottom - view.top + 4, view.height - 28),
        left: Math.max(4, Math.min(selected.left - view.left, view.width - 60)),
      });
    }
    const press = () => {
      dragging = true;
    };
    const release = () => {
      dragging = false;
      update();
    };
    // Pressing the button must not count as a drag, which would hide it before its click.
    const element = feed.current;
    element?.addEventListener("pointerdown", press);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("resize", update);
    element?.addEventListener("scroll", update);
    document.addEventListener("selectionchange", update);
    return () => {
      element?.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("resize", update);
      element?.removeEventListener("scroll", update);
      document.removeEventListener("selectionchange", update);
    };
  }, [feed]);

  if (!target) return null;
  return (
    <button
      type="button"
      className={detail.cite}
      style={{ top: target.top, left: target.left }}
      // Keeps the selection while the button is pressed.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        onCite(target.excerpt);
        window.getSelection()?.removeAllRanges();
        setTarget(null);
      }}
    >
      Cite
    </button>
  );
}
