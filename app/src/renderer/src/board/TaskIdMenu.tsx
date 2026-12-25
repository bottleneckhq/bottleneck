import {
  createContext,
  useContext,
  useRef,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";

import styles from "../App.module.css";
import { CopyIcon } from "./icons";
import { errorMessage } from "./task-display";

type Point = { x: number; y: number };
type TriggerHandlers = Pick<ButtonHTMLAttributes<HTMLButtonElement>, "onContextMenu" | "onKeyDown">;

const TaskIdMenuContext = createContext<
  ((source: HTMLButtonElement, taskId: string, point?: Point) => void) | null
>(null);

export function useTaskIdMenuProps() {
  const open = useContext(TaskIdMenuContext);
  return (
    taskId: string,
    handlers?: TriggerHandlers,
  ): TriggerHandlers & { "aria-haspopup": "menu" } => ({
    "aria-haspopup": "menu",
    onContextMenu(event) {
      handlers?.onContextMenu?.(event);
      if (!open || event.defaultPrevented) return;
      event.preventDefault();
      const point = event.button === 0 ? undefined : { x: event.clientX, y: event.clientY };
      open(event.currentTarget, taskId, point);
    },
    onKeyDown(event) {
      handlers?.onKeyDown?.(event);
      if (!open || event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      event.preventDefault();
      open(event.currentTarget, taskId);
    },
  });
}

export function TaskIdMenu({
  children,
  onError,
}: {
  children: ReactNode;
  onError: (message: string) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const copy = useRef<HTMLButtonElement>(null);
  const trigger = useRef<{ button: HTMLButtonElement; taskId: string } | null>(null);

  function open(source: HTMLButtonElement, taskId: string, point?: Point) {
    const panel = menu.current;
    if (!panel) return;
    panel.hidePopover();
    source.focus({ preventScroll: true });
    trigger.current = { button: source, taskId };
    // The source associates the context menu with its parent status popover.
    panel.showPopover({ source });

    const anchor = source.getBoundingClientRect();
    const { x, y } = point ?? { x: anchor.left, y: anchor.bottom };
    const edge = 4;
    panel.style.left = `${Math.max(edge, Math.min(x, window.innerWidth - panel.offsetWidth - edge))}px`;
    panel.style.top = `${Math.max(edge, Math.min(y, window.innerHeight - panel.offsetHeight - edge))}px`;
    copy.current?.focus({ preventScroll: true });
  }

  function close() {
    menu.current?.hidePopover();
    // A hint nested in the status dropdown needs its focus restored explicitly.
    trigger.current?.button.focus({ preventScroll: true });
  }

  return (
    <TaskIdMenuContext value={open}>
      {children}
      <div
        ref={menu}
        popover="hint"
        role="menu"
        aria-label="Task actions"
        className={styles.taskIdMenu}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          close();
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.hidePopover();
        }}
      >
        <button
          ref={copy}
          type="button"
          role="menuitem"
          onClick={async () => {
            const task = trigger.current;
            if (!task) return;
            close();
            try {
              await navigator.clipboard.writeText(task.taskId);
            } catch (reason) {
              onError(errorMessage(reason));
            }
          }}
        >
          <CopyIcon /> Copy task ID
        </button>
      </div>
    </TaskIdMenuContext>
  );
}
