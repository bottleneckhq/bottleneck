import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";

import { dropEdge, type DropEdge } from "./layout";

type Drop = { paneId: string; edge: DropEdge };

function targetAt(event: PointerEvent<HTMLDivElement>, sourceId: string): Drop | null {
  const target = document
    .elementsFromPoint(event.clientX, event.clientY)
    .map((element) => element.closest<HTMLElement>("[data-workspace-pane]"))
    .find((pane) => pane && event.currentTarget.contains(pane));
  const paneId = target?.dataset["workspacePane"];
  if (!target || !paneId || paneId === sourceId) return null;
  const { left, top, width, height } = target.getBoundingClientRect();
  return { paneId, edge: dropEdge(event.clientX - left, event.clientY - top, width, height) };
}

export function usePaneDrag(
  active: boolean,
  canMove: boolean,
  onMove: (paneId: string, targetId: string, edge: DropEdge) => void,
) {
  const press = useRef<{
    handle: HTMLButtonElement;
    pointerId: number;
    paneId: string;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const [preview, setPreview] = useState<{
    paneId: string;
    moved: boolean;
    drop: Drop | null;
  } | null>(null);

  const clear = useCallback(() => {
    const current = press.current;
    if (!current) return;
    press.current = null;
    setPreview(null);
    if (current.handle.hasPointerCapture(current.pointerId))
      current.handle.releasePointerCapture(current.pointerId);
  }, []);

  useEffect(() => {
    if (!active || !canMove) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !press.current) return;
      event.preventDefault();
      event.stopPropagation();
      suppressClick.current = true;
      clear();
    };
    window.addEventListener("keydown", cancel, true);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      window.removeEventListener("blur", clear);
      clear();
    };
  }, [active, canMove, clear]);

  return {
    preview,
    handlers: {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (!event.isPrimary || event.button !== 0) return;
        clear();
        suppressClick.current = false;
        if (!active || !canMove || !(event.target instanceof Element)) return;
        const handle = event.target.closest<HTMLButtonElement>("[data-pane-handle]");
        const paneId =
          handle?.closest<HTMLElement>("[data-workspace-pane]")?.dataset["workspacePane"];
        if (!handle || !paneId) return;
        const { pointerId, clientX: x, clientY: y } = event;
        handle.setPointerCapture(pointerId);
        press.current = { handle, pointerId, paneId, x, y, moved: false };
        setPreview({ paneId, moved: false, drop: null });
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        if (!event.buttons) {
          clear();
          return;
        }
        // Crossing a frame can release capture even while the pointer is still down.
        if (!current.handle.hasPointerCapture(event.pointerId))
          current.handle.setPointerCapture(event.pointerId);
        if (!current.moved) {
          if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 4) return;
          current.moved = true;
          suppressClick.current = true;
          const menu = current.handle.popoverTargetElement;
          if (menu instanceof HTMLElement && menu.matches(":popover-open")) menu.hidePopover();
        }
        setPreview({ paneId: current.paneId, moved: true, drop: targetAt(event, current.paneId) });
      },
      onPointerUp(event: PointerEvent<HTMLDivElement>) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        const drop = current.moved ? targetAt(event, current.paneId) : null;
        clear();
        if (drop) onMove(current.paneId, drop.paneId, drop.edge);
      },
      onPointerCancel(event: PointerEvent<HTMLDivElement>) {
        if (press.current?.pointerId === event.pointerId) clear();
      },
      onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
        if (press.current?.pointerId === event.pointerId && !event.buttons) clear();
      },
      onClickCapture(event: MouseEvent<HTMLDivElement>) {
        if (!event.detail || !suppressClick.current) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
