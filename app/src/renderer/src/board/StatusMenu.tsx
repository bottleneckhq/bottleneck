import type { BoardLayout, TaskStatus } from "#schema";
import { useId, useRef, useState } from "react";

import styles from "../App.module.css";
import { StatusBadge } from "./StatusBadge";
import { statusLabels } from "./task-display";
import { useCloseOnFrameFocus } from "./use-close-on-frame-focus";

/** Where a task stands: its status, or the other column it was put in. Clicking it opens a menu of columns. */
export function StatusMenu({
  status,
  layout: { columns, landing },
  columnId,
  disabled,
  onMove,
}: {
  status: TaskStatus;
  layout: BoardLayout;
  /** The column the task is in. */
  columnId: string;
  /** Keeps the task where it is. The menu still opens. */
  disabled: boolean;
  onMove: (columnId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  // A task can be moved without its status changing, so the button names where it was put.
  const placed =
    landing[status] === columnId ? undefined : columns.find(({ id }) => id === columnId);
  const label = placed?.name ?? (status === "draft" ? "Draft" : statusLabels[status]);
  useCloseOnFrameFocus(menu, open);

  return (
    <div
      className={styles.statusPicker}
      onKeyDown={(event) => {
        if (!open || event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          // Only the menu closes, not the task under it.
          event.preventDefault();
          menu.current?.hidePopover();
          return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const items = [
          ...(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []),
        ];
        const current = items.findIndex((item) => item === document.activeElement);
        const next =
          event.key === "ArrowDown" ? current + 1 : current < 0 ? items.length - 1 : current - 1;
        items.at(next % items.length)?.focus();
      }}
    >
      <button
        type="button"
        className={styles.statusPickerButton}
        popoverTarget={menuId}
        aria-haspopup="menu"
        aria-label={`Status: ${label}. Move task`}
        title="Move task"
      >
        <StatusBadge status={placed?.tone ?? status} label={label} />
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="menu"
        aria-label="Move to"
        // Focusable so Escape still reaches this menu after a click on its background.
        tabIndex={-1}
        className={`${styles.agentMenu} ${styles.statusPickerMenu}`}
        onToggle={(event) => setOpen(event.newState === "open")}
      >
        {columns.map(({ id, name, tone }) => (
          <button
            key={id}
            type="button"
            role="menuitemradio"
            aria-checked={id === columnId}
            disabled={disabled && id !== columnId}
            onClick={() => {
              menu.current?.hidePopover();
              if (id !== columnId) onMove(id);
            }}
          >
            <StatusBadge status={tone} label={name} />
            {id === columnId && <span aria-hidden="true">✓</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
