import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";

const scrollEdge = 24;

/**
 * Drags a `[data-project-id]` row onto a `[data-group-id]` section of the same list. Uses pointer
 * events because the rows prevent mousedown, which keeps focus in the search field but also
 * stops native dragging.
 */
export function useProjectDrag(
  list: RefObject<HTMLElement | null>,
  enabled: boolean,
  onDrop: (projectId: string, groupId: string) => void,
) {
  const press = useRef<{
    row: HTMLElement;
    pointerId: number;
    projectId: string;
    startX: number;
    startY: number;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  /** The dragged project, the pointer's viewport position, and the group under it. */
  const [drag, setDrag] = useState<{
    projectId: string;
    x: number;
    y: number;
    groupId: string | null;
  } | null>(null);
  const dragging = drag !== null;

  const groupAt = useCallback(
    (x: number, y: number, row: HTMLElement) => {
      const group = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-group-id]");
      if (!group || !list.current?.contains(group) || group.contains(row)) return null;
      return group.dataset["groupId"] ?? null;
    },
    [list],
  );

  /** Ends the drag without dropping. Returns whether one was in progress. */
  const cancel = useCallback(() => {
    const current = press.current;
    if (!current) return false;
    press.current = null;
    setDrag(null);
    if (current.row.hasPointerCapture(current.pointerId))
      current.row.releasePointerCapture(current.pointerId);
    return current.moved;
  }, []);

  // Scrolls while the pointer rests near an edge, so groups out of view can be reached.
  useEffect(() => {
    if (!dragging) return;
    const timer = window.setInterval(() => {
      const current = press.current;
      const element = list.current;
      if (!current || !element) return;
      const { top, bottom } = element.getBoundingClientRect();
      const step = current.y < top + scrollEdge ? -6 : current.y > bottom - scrollEdge ? 6 : 0;
      const before = element.scrollTop;
      if (step) element.scrollTop += step;
      if (element.scrollTop === before) return;
      const { projectId, x, y, row } = current;
      setDrag({ projectId, x, y, groupId: groupAt(x, y, row) });
    }, 16);
    return () => window.clearInterval(timer);
  }, [dragging, groupAt, list]);

  return {
    drag,
    cancel,
    handlers: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (!event.isPrimary || event.button !== 0) return;
        cancel();
        suppressClick.current = false;
        if (!enabled || !(event.target instanceof Element)) return;
        const row = event.target.closest<HTMLElement>("[data-project-id]");
        const projectId = row?.dataset["projectId"];
        if (!row || !projectId) return;
        const { pointerId, clientX: x, clientY: y } = event;
        row.setPointerCapture(pointerId);
        press.current = { row, pointerId, projectId, startX: x, startY: y, x, y, moved: false };
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        const { clientX: x, clientY: y } = event;
        if (!current.moved) {
          if (Math.hypot(x - current.startX, y - current.startY) < 4) return;
          current.moved = true;
          suppressClick.current = true;
        }
        current.x = x;
        current.y = y;
        setDrag({ projectId: current.projectId, x, y, groupId: groupAt(x, y, current.row) });
      },
      onPointerUp(event: PointerEvent<HTMLElement>) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        const groupId = current.moved ? groupAt(event.clientX, event.clientY, current.row) : null;
        cancel();
        if (groupId) onDrop(current.projectId, groupId);
      },
      onPointerCancel: () => void cancel(),
      onLostPointerCapture: () => void cancel(),
      onClickCapture(event: MouseEvent<HTMLElement>) {
        if (!event.detail || !suppressClick.current) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
