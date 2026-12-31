import { useId, useRef, useState, type KeyboardEvent } from "react";

import type { ModPage } from "../../../contract/mod/index";
import { CloseIcon } from "../board/icons";
import type { PaneContent, SplitDirection } from "./layout";
import { PaneIcon } from "./PaneIcon";
import { paneOptions } from "./pane-options";
import styles from "./Workspace.module.css";

/**
 * The handle on a pane's top border and the menu it opens. It floats over the content so
 * the pane keeps its full height, and stays hidden until the pointer nears the pane's top.
 * The menu is a popover, so the pane can't clip it.
 */
export function PaneMenu({
  content,
  taskTitle,
  epicTitle,
  assignedTask = false,
  onlyPane = false,
  pages,
  onChoose,
  onPickTask,
  onSplit,
  onClose,
}: {
  content: PaneContent | null;
  taskTitle?: string | undefined;
  epicTitle?: string | undefined;
  assignedTask?: boolean;
  /** Closing the workspace's only pane closes the workspace. */
  onlyPane?: boolean;
  pages: readonly ModPage[];
  onChoose: (content: PaneContent | null) => void;
  onPickTask: () => void;
  onSplit: (direction: SplitDirection) => void;
  onClose: () => void;
}) {
  const menuId = useId();
  const handle = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [nearTop, setNearTop] = useState(false);
  const modId = content?.kind === "mod" ? content.id : null;
  const options = paneOptions(pages, "", modId);
  const selected = options.find(({ content: option }) =>
    option.kind === "mod" ? option.id === modId : option.kind === content?.kind,
  );
  const name =
    content?.kind === "task"
      ? taskTitle || "Task Detail"
      : content?.kind === "epic"
        ? epicTitle || "Epic"
        : (selected?.title ?? modId ?? "Empty pane");

  function hide() {
    if (menu.current?.matches(":popover-open")) menu.current.hidePopover();
  }

  function run(action: () => void) {
    // Hiding first returns focus to the handle, so the action can still move it.
    hide();
    action();
  }

  function moveFocus(event: KeyboardEvent) {
    const items = [
      ...(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []),
    ];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = {
      ArrowDown: index + 1,
      ArrowUp: index < 0 ? -1 : index - 1,
      Home: 0,
      End: -1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items.at(next % items.length)?.focus();
  }

  const crossed = () => setNearTop(!nearTop);

  return (
    <>
      {/*
       * A mod's frame takes the pointer, so the shell can't follow it there. This covers the
       * part of the pane the pointer is not in: touching it means the pointer crossed over, and
       * it moves to the other part before a click could land on it. The key makes each side a
       * new element, so one crossing can't count twice.
       */}
      <div
        key={String(nearTop)}
        className={styles.sensor}
        data-near-top={nearTop ? "" : undefined}
        aria-hidden="true"
        onPointerEnter={crossed}
        onPointerMove={crossed}
        onDragOver={crossed}
      />
      <button
        ref={handle}
        type="button"
        data-pane-handle=""
        className={styles.handle}
        popoverTarget={menuId}
        aria-haspopup="menu"
        aria-label={`Pane menu: ${name}`}
        title={name}
      >
        <span className={styles.grip} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="menu"
        aria-label="Pane menu"
        // Focusable so a click on its background does not close it.
        tabIndex={-1}
        className={styles.menu}
        onKeyDown={moveFocus}
        onToggle={(event) => {
          if (event.newState !== "open") return;
          const checked = menu.current?.querySelector<HTMLElement>(
            '[aria-checked="true"]:not(:disabled)',
          );
          (checked ?? menu.current?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
        }}
        onBlur={(event) => {
          // Clicks inside a mod's frame never reach the shell, so the popover can't see them
          // and close itself. The handle toggles the menu on its own.
          const next = event.relatedTarget;
          if (next !== handle.current && !event.currentTarget.contains(next)) hide();
        }}
      >
        {!assignedTask && modId && !selected && (
          <button type="button" role="menuitemradio" aria-checked="true" disabled>
            <PaneIcon kind="mod" />
            <span>{modId}</span>
          </button>
        )}
        {!assignedTask &&
          options.map(({ key, title, icon, content: option }) => (
            <button
              key={key}
              type="button"
              role="menuitemradio"
              aria-checked={key === selected?.key}
              title={option.kind === "task" && key === selected?.key ? name : undefined}
              onClick={() =>
                run(() => {
                  if (option.kind === "task") onPickTask();
                  else if (key !== selected?.key) onChoose(option);
                })
              }
            >
              <PaneIcon kind={option.kind} icon={icon} />
              <span>{title}</span>
            </button>
          ))}
        {!assignedTask && content && (
          <button type="button" role="menuitem" onClick={() => run(() => onChoose(null))}>
            <span>Clear pane</span>
          </button>
        )}
        {!assignedTask && <hr />}
        <button type="button" role="menuitem" onClick={() => run(() => onSplit("row"))}>
          <i className={styles.split} aria-hidden="true" />
          <span>Split right</span>
          <kbd>⌘D</kbd>
        </button>
        <button type="button" role="menuitem" onClick={() => run(() => onSplit("column"))}>
          <i className={styles.splitDown} aria-hidden="true" />
          <span>Split down</span>
          <kbd>⌘⇧D</kbd>
        </button>
        <button type="button" role="menuitem" onClick={() => run(onClose)}>
          <CloseIcon />
          <span>{assignedTask || onlyPane ? "Close workspace" : "Close pane"}</span>
          <kbd>⌘W</kbd>
        </button>
      </div>
    </>
  );
}
