/** The reply box's height in pixels after dragging its top edge, never under one line. */
export function draggedHeight(startHeight: number, pointerDelta: number, line: number): number {
  return Math.max(Math.round(line), Math.round(startHeight - pointerDelta));
}

/** The height after a key press on the edge: null is automatic, undefined ignores the key. */
export function heightAfterKey(
  key: string,
  height: number,
  line: number,
): number | null | undefined {
  if (key === "ArrowUp") return draggedHeight(height, -line, line);
  if (key === "ArrowDown") return draggedHeight(height, line, line);
  if (key === "Enter") return null;
  return undefined;
}
