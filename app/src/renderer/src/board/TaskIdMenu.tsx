import {
  createContext,
  useContext,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

import { formatReference, type Reference } from "../../../shared/task-references";
import styles from "../App.module.css";
import { CopyIcon, OpenIcon, OpenInNewIcon, SplitIcon } from "./icons";
import { handleMenuKeys } from "./menu-focus";
import { OpenReferenceInPane, ReferenceTab, type OpenReference } from "./open-reference";
import { errorMessage } from "./task-display";

type Point = { x: number; y: number };
type TriggerHandlers = Pick<ButtonHTMLAttributes<HTMLButtonElement>, "onContextMenu" | "onKeyDown">;

type Trigger = {
  button: HTMLButtonElement;
  /** What a click opens the task or epic from: the button, or a part of it. */
  link: HTMLElement;
  target: Reference;
  openInPane: OpenReference | undefined;
  openInTab: OpenReference | undefined;
};

const TaskIdMenuContext = createContext<((trigger: Trigger, point?: Point) => void) | null>(null);

function useOpeners() {
  return { openInPane: useContext(OpenReferenceInPane), openInTab: useContext(ReferenceTab) };
}

/** Opens the menu from a part of a button that stands for something else, such as a card's epic. */
export function useNestedIdMenu() {
  const open = useContext(TaskIdMenuContext);
  const openers = useOpeners();
  return (event: MouseEvent<HTMLElement>, target: Reference) => {
    const link = event.currentTarget;
    const button = event.currentTarget.closest("button");
    if (!open || !button) return;
    // The button's own menu stays closed for events already handled here.
    event.preventDefault();
    open({ button, link, target, ...openers }, { x: event.clientX, y: event.clientY });
  };
}

/** Adds the context menu that opens or copies to a button that stands for a task or an epic. */
export function useTaskIdMenuProps(kind: Reference["kind"] = "task") {
  const open = useContext(TaskIdMenuContext);
  const openers = useOpeners();
  const trigger = (button: HTMLButtonElement, id: string): Trigger => ({
    button,
    link: button,
    target: { kind, id },
    ...openers,
  });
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
      open(trigger(event.currentTarget, id), point);
    },
    onKeyDown(event) {
      handlers?.onKeyDown?.(event);
      if (!open || event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      event.preventDefault();
      open(trigger(event.currentTarget, id));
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
  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const kind = trigger?.target.kind ?? "task";

  function open(next: Trigger, point?: Point) {
    const panel = menu.current;
    if (!panel) return;
    const source = next.button;
    panel.hidePopover();
    source.focus({ preventScroll: true });
    // Rendered now, so the menu is measured and focused with its own items.
    flushSync(() => setTrigger(next));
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
    trigger?.button.focus({ preventScroll: true });
  }

  function openElsewhere(openIn: OpenReference) {
    if (!trigger) return;
    close();
    // A status dropdown would otherwise stay open over where this opens.
    trigger.button.closest<HTMLElement>('[popover="auto"]')?.hidePopover();
    openIn(trigger.target);
  }

  async function copy(format: (target: Reference) => string) {
    const target = trigger?.target;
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
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            close();
            // The link's own click, so it does what it does where it is.
            trigger?.link.click();
          }}
        >
          <OpenIcon /> Open
        </button>
        {trigger?.openInPane && (
          <button type="button" role="menuitem" onClick={() => openElsewhere(trigger.openInPane!)}>
            <SplitIcon /> Open in split pane
          </button>
        )}
        {trigger?.openInTab && (
          <button type="button" role="menuitem" onClick={() => openElsewhere(trigger.openInTab!)}>
            <OpenInNewIcon /> Open in new tab
          </button>
        )}
        <hr />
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
