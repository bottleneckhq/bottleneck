import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import type { PaneEntry } from "../../../contract/mod/index";
import { CloseIcon } from "../board/icons";
import type { PaneContent } from "./layout";
import { paneOptions } from "./pane-options";
import { PaneIcon } from "./PaneIcon";
import styles from "./Workspace.module.css";

export function PanePicker({
  entries,
  onlyPane = false,
  onChoose,
  onPickTask,
  onClose,
}: {
  entries: readonly PaneEntry[];
  /** Closing the workspace's only pane closes the workspace. */
  onlyPane?: boolean;
  onChoose: (content: PaneContent) => void;
  onPickTask: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const closeTitle = onlyPane ? "Close workspace" : "Close pane";
  const matches = [
    ...paneOptions(entries, query),
    ...(closeTitle.toLowerCase().includes(query.trim().toLowerCase())
      ? [{ key: "close", title: closeTitle, icon: undefined, content: null }]
      : []),
  ];
  const highlighted = Math.max(
    0,
    matches.findIndex(({ key }) => key === highlightedKey),
  );
  const activeId = matches.length ? `${listId}-${highlighted}` : undefined;

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeId, query]);

  function select({ content }: (typeof matches)[number]) {
    if (!content) onClose();
    else if (content.kind === "task") onPickTask();
    else onChoose(content);
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = matches[(highlighted + step + matches.length) % matches.length];
      if (next) setHighlightedKey(next.key);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const match = matches[highlighted];
      if (match) select(match);
    }
  }

  return (
    <div className={styles.panePicker}>
      <input
        data-pane-focus=""
        role="combobox"
        aria-label="Search panes"
        aria-autocomplete="list"
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={activeId}
        placeholder="Search panes…"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlightedKey(null);
        }}
        onKeyDown={navigate}
      />
      <div
        id={listId}
        ref={list}
        className={styles.paneOptions}
        role="listbox"
        aria-label="Available panes"
      >
        {matches.map((option, index) => (
          <Fragment key={option.key}>
            {!option.content && index > 0 && <hr aria-hidden="true" />}
            <button
              id={`${listId}-${index}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={index === highlighted}
              title={option.title}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setHighlightedKey(option.key)}
              onClick={() => select(option)}
            >
              {option.content ? (
                <PaneIcon kind={option.content.kind} icon={option.icon} />
              ) : (
                <CloseIcon />
              )}
              <span>{option.title}</span>
              {!option.content && <kbd>⌘W</kbd>}
            </button>
          </Fragment>
        ))}
      </div>
      {!matches.length && <p role="status">No matching panes</p>}
    </div>
  );
}
