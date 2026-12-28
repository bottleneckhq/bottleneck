import type { Epic, Task } from "#schema";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";

import styles from "../App.module.css";
import type { ComposerEpic } from "./composer-draft";
import { compareBoardTasks } from "./task-display";
import { useCloseOnFrameFocus } from "./use-close-on-frame-focus";

const MAX_EPIC_TITLE_LENGTH = 200;

export interface EpicOption {
  key: string;
  label: string;
  detail: string;
  /** Null leaves the task without an epic. */
  value: ComposerEpic | null;
}

/** The project's epics whose title contains the text, and a way to create one with that title. */
export function epicOptions(
  epics: readonly Epic[],
  tasks: readonly Task[],
  projectId: string,
  query: string,
  chosen?: ComposerEpic,
): EpicOption[] {
  const title = query.trim();
  const search = title.toLocaleLowerCase();
  const existing: EpicOption[] = epics
    .filter((epic) => epic.projectId === projectId)
    .sort(compareBoardTasks)
    .map((epic) => {
      const members = tasks.filter((task) => task.epicId === epic.id);
      const done = members.filter((task) => task.status === "done").length;
      return {
        key: epic.id,
        label: epic.title,
        detail: `${done}/${members.length}`,
        value: { projectId, id: epic.id, title: epic.title },
      };
    });
  // An epic typed here is not on the board until its task is saved.
  if (chosen && !existing.some((option) => option.key === chosen.id))
    existing.unshift({ key: "new", label: chosen.title, detail: "New", value: chosen });
  const options = existing.filter((option) => option.label.toLocaleLowerCase().includes(search));
  if (!search)
    return chosen
      ? [{ key: "none", label: "No epic", detail: "", value: null }, ...options]
      : options;
  if (!existing.some((option) => option.label.trim().toLocaleLowerCase() === search))
    options.push({
      key: "create",
      label: `Create “${title}”`,
      detail: "",
      value: { projectId, title },
    });
  return options;
}

/**
 * Chooses the epic a new task joins, or names a new one. The dropdown is a popover, so the dialog
 * can't clip it, and closing it returns focus to whatever opened it.
 */
export function EpicPicker({
  epics,
  tasks,
  projectId,
  value,
  disabled,
  buttonRef,
  onChange,
}: {
  epics: readonly Epic[];
  tasks: readonly Task[];
  projectId: string;
  value: ComposerEpic | undefined;
  disabled: boolean;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onChange: (epic: ComposerEpic | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightedKey, setHighlightedKey] = useState<string>();
  const menu = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const listId = useId();
  const options = useMemo(
    () => (open ? epicOptions(epics, tasks, projectId, query, value) : []),
    [open, epics, tasks, projectId, query, value],
  );
  const chosenKey = value && (options.find(({ key }) => key === value.id)?.key ?? "new");
  const title = epics.find((epic) => epic.id === value?.id)?.title ?? value?.title;
  // Start on the current choice, so Enter alone never changes it.
  const active =
    options.find(({ key }) => key === highlightedKey) ??
    (query.trim() ? undefined : options.find(({ key }) => key === chosenKey)) ??
    options[0];

  useCloseOnFrameFocus(menu, open);

  useEffect(() => {
    list.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active?.key, query]);

  function select(option: EpicOption) {
    menu.current?.hidePopover();
    onChange(option.value);
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!active) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = (options.indexOf(active) + step + options.length) % options.length;
      setHighlightedKey(options[next]?.key);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (active) select(active);
    }
  }

  return (
    <div
      className={styles.epicPicker}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open || event.nativeEvent.isComposing) return;
        // Only the dropdown closes, not the dialog around it.
        event.preventDefault();
        menu.current?.hidePopover();
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={styles.agentChip}
        popoverTarget={menuId}
        aria-haspopup="dialog"
        aria-label={title ? `Epic: ${title}` : "Epic: none"}
        title={title ? `Epic: ${title}` : "Add this task to an epic · /epic"}
        data-chosen={title ? "" : undefined}
        disabled={disabled}
      >
        <span>{title ?? "Epic"}</span>
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="dialog"
        aria-label="Epic for this task"
        // Focusable so Escape still reaches this picker after a click on its background.
        tabIndex={-1}
        className={`${styles.agentMenu} ${styles.epicMenu}`}
        onToggle={(event) => {
          const opened = event.newState === "open";
          setOpen(opened);
          setQuery("");
          setHighlightedKey(undefined);
          if (opened) search.current?.focus();
        }}
      >
        <input
          ref={search}
          className={styles.menuSearch}
          role="combobox"
          aria-label="Search or create an epic"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={active ? `${listId}-${active.key}` : undefined}
          placeholder="Search or create an epic…"
          autoComplete="off"
          spellCheck={false}
          maxLength={MAX_EPIC_TITLE_LENGTH}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlightedKey(undefined);
          }}
          onKeyDown={navigate}
        />
        <div
          id={listId}
          ref={list}
          className={styles.menuList}
          role="listbox"
          aria-label="Epics in this project"
        >
          {options.map((option) => (
            <button
              key={option.key}
              id={`${listId}-${option.key}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={option.key === chosenKey}
              data-highlighted={option.key === active?.key}
              className={styles.menuItem}
              title={option.label}
              disabled={disabled}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setHighlightedKey(option.key)}
              onClick={() => select(option)}
            >
              <span>{option.label}</span>
              {option.detail && <span className={styles.menuCount}>{option.detail}</span>}
            </button>
          ))}
        </div>
        {options.length === 0 && (
          <p className={styles.menuEmpty} role="status">
            No epics yet. Type a title to create one.
          </p>
        )}
      </div>
    </div>
  );
}
