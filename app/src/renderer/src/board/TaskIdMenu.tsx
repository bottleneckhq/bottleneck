import {
  createContext,
  useContext,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";

import { formatReference, type Reference } from "../../../shared/task-references";
import styles from "../App.module.css";
import { CopyIcon } from "./icons";
import { handleMenuKeys } from "./menu-focus";
import { errorMessage } from "./task-display";

type Point = { x: number; y: number };
type TriggerHandlers = Pick<ButtonHTMLAttributes<HTMLButtonElement>, "onContextMenu" | "onKeyDown">;

const TaskIdMenuContext = createContext<
  ((source: HTMLButtonElement, target: Reference, point?: Point) => void) | null
>(null);

/** Opens the menu from a part of a button that stands for something else, such as a card's epic. */
export function useNestedIdMenu() {
  const open = useContext(TaskIdMenuContext);
  return (event: MouseEvent<HTMLElement>, target: Reference) => {
    const button = event.currentTarget.closest("button");
    if (!open || !button) return;
    // The button's own menu stays closed for events already handled here.
    event.preventDefault();
    open(button, target, { x: event.clientX, y: event.clientY });
  };
}

/** Adds the context menu that copies a link or ID to a button that stands for a task or an epic. */
export function useTaskIdMenuProps(kind: Reference["kind"] = "task") {
  const open = useContext(TaskIdMenuContext);
  return (
    id: string,
    handlers?: TriggerHandlers,
  ): TriggerHandlers & { "aria-haspopup": "menu" } => ({
    "aria-haspopup": "menu",
    onContextMenu(event) {
      handlers?.onContextMenu?.(event);
      if (!open || event.defaultPrevented) return;
      event.preventDefault();
      const point = event.button === 0 ? undefined : { x: event.clientX, y: event.clientY };
      open(event.currentTarget, { kind, id }, point);
    },
    onKeyDown(event) {
      handlers?.onKeyDown?.(event);
      if (!open || event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      event.preventDefault();
      open(event.currentTarget, { kind, id });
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
  const trigger = useRef<{ button: HTMLButtonElement; target: Reference } | null>(null);
  const [kind, setKind] = useState<Reference["kind"]>("task");

  function open(source: HTMLButtonElement, target: Reference, point?: Point) {
    const panel = menu.current;
    if (!panel) return;
    panel.hidePopover();
    source.focus({ preventScroll: true });
    trigger.current = { button: source, target };
    setKind(target.kind);
    // The source associates the context menu with its parent status popover.
    panel.showPopover({ source });

    const anchor = source.getBoundingClientRect();
    const { x, y } = point ?? { x: anchor.left, y: anchor.bottom };
    const edge = 4;
    panel.style.left = `${Math.max(edge, Math.min(x, window.innerWidth - panel.offsetWidth - edge))}px`;
    panel.style.top = `${Math.max(edge, Math.min(y, window.innerHeight - panel.offsetHeight - edge))}px`;
    panel.querySelector("button")?.focus({ preventScroll: true });
  }

  function close() {
    menu.current?.hidePopover();
    // A hint nested in the status dropdown needs its focus restored explicitly.
    trigger.current?.button.focus({ preventScroll: true });
  }

  async function copy(format: (target: Reference) => string) {
    const target = trigger.current?.target;
    if (!target) return;
    close();
    try {
      await navigator.clipboard.writeText(format(target));
    } catch (reason) {
      onError(errorMessage(reason));
    }
  }

  return (
    <TaskIdMenuContext value={open}>
      {children}
      <div
        ref={menu}
        popover="hint"
        role="menu"
        aria-label={kind === "epic" ? "Epic actions" : "Task actions"}
        className={styles.contextMenu}
        onKeyDown={(event) => handleMenuKeys(event, close)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.hidePopover();
        }}
      >
        <button type="button" role="menuitem" onClick={() => void copy(formatReference)}>
          <CopyIcon /> Copy {kind} link
        </button>
        <button type="button" role="menuitem" onClick={() => void copy(({ id }) => id)}>
          <CopyIcon /> Copy {kind} ID
        </button>
      </div>
    </TaskIdMenuContext>
  );
}
