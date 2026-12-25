import { useRef } from "react";

import styles from "../App.module.css";
import { draggedHeight, heightAfterKey } from "./reply-size";

/** The reply box beside the handle, measured as shown because CSS limits its height. */
function measure(handle: HTMLElement) {
  const input = handle.parentElement!.querySelector("textarea")!;
  return { height: input.offsetHeight, line: parseFloat(getComputedStyle(input).lineHeight) };
}

/** Drags the top edge of the reply box. A null height is automatic. */
export function ReplyResizer({
  height,
  onChange,
}: {
  height: number | null;
  onChange: (height: number | null) => void;
}) {
  const drag = useRef<{ y: number; height: number; line: number } | null>(null);
  const end = () => {
    drag.current = null;
  };
  return (
    <div
      className={styles.replyResizer}
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize reply box"
      aria-valuenow={height ?? 0}
      aria-valuetext={height === null ? "Automatic" : `${height} pixels`}
      title="Drag to resize · Double-click to reset"
      tabIndex={0}
      // Keep the cursor in the reply while dragging.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { y: event.clientY, ...measure(event.currentTarget) };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || event.clientY === start.y) return;
        onChange(draggedHeight(start.height, event.clientY - start.y, start.line));
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => onChange(null)}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        const current = measure(event.currentTarget);
        const next = heightAfterKey(event.key, current.height, current.line);
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        onChange(next);
      }}
    />
  );
}
