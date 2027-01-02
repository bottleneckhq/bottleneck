import { useId, useState } from "react";

import styles from "../App.module.css";
import { AttentionIcon } from "./icons";
import { isInboxItemRead } from "./inbox-items";
import { formatAgo } from "./task-display";
import { useTaskIdMenuProps } from "./TaskIdMenu";
import type { BoardState } from "./use-board";
import { useCloseOnFrameFocus } from "./use-close-on-frame-focus";
import type { useInbox } from "./use-inbox";

const pageSize = 50;

export function Inbox({
  board,
  inbox,
  projectInFilter,
  onSelect,
}: {
  board: BoardState;
  inbox: ReturnType<typeof useInbox>;
  /** Whether the project or group filter includes a project. */
  projectInFilter: (projectId: string) => boolean;
  onSelect: (id: string) => boolean;
}) {
  const { inboxMenu: menu } = board;
  const { read, error, markItemsRead } = inbox;
  const items = inbox.items.filter((item) => projectInFilter(item.task.projectId));
  const unreadItems = inbox.unreadItems.filter((item) => projectInFilter(item.task.projectId));
  const [historyLimit, setHistoryLimit] = useState(pageSize);
  const [section, setSection] = useState<"attention" | "history" | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(true);
  /** Lists the longest-waiting tasks first in Needs attention. Run history stays newest first. */
  const [oldestFirst, setOldestFirst] = useState(false);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const id = useId();
  const taskIdMenuProps = useTaskIdMenuProps();
  useCloseOnFrameFocus(menu, openedAt !== null);

  function filter(onlyUnread: boolean) {
    setUnreadOnly(onlyUnread);
    setHistoryLimit(pageSize);
    if (onlyUnread && !group.some((item) => read && !isInboxItemRead(item, read))) setSection(null);
    else setSection(active ? "attention" : "history");
  }

  const unread = unreadItems.length;
  const visible = unreadOnly ? unreadItems : items;
  const attention = visible.filter((item) => item.active);
  const history = visible.filter((item) => !item.active);
  const active = section ? section === "attention" : attention.length > 0 || !history.length;
  const group = active ? (oldestFirst ? [...attention].reverse() : attention) : history;
  const label = read ? `Inbox · ${unread} unread` : "Inbox";
  const projects = new Map(board.projects.map((project) => [project.id, project.name]));
  return (
    <div
      onKeyDown={(event) => {
        if (event.key === "Escape" && openedAt !== null && !event.nativeEvent.isComposing) {
          event.preventDefault();
          menu.current?.hidePopover();
        }
      }}
    >
      <button
        type="button"
        className={unread ? styles.pill : styles.iconButton}
        data-status="needs_input"
        popoverTarget={id}
        aria-haspopup="dialog"
        aria-label={label}
        title={label}
      >
        {unread || null}
        <AttentionIcon />
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Inbox"
        tabIndex={-1}
        className={`${styles.agentMenu} ${styles.statusMenu} ${styles.inbox}`}
        onBeforeToggle={(event) => {
          setOpenedAt(event.newState === "open" ? Date.now() : null);
          setHistoryLimit(pageSize);
          setUnreadOnly(true);
          setSection(null);
          setOldestFirst(false);
        }}
      >
        <div className={styles.inboxHeader}>
          <strong>Inbox</strong>
          <div role="group" aria-label="Filter inbox" className={styles.inboxFilter}>
            <button type="button" aria-pressed={!unreadOnly} onClick={() => filter(false)}>
              All
            </button>
            <button type="button" aria-pressed={unreadOnly} onClick={() => filter(true)}>
              Unread <span>{unread}</span>
            </button>
          </div>
          <button type="button" disabled={!unread} onClick={() => markItemsRead(unreadItems)}>
            Mark all read
          </button>
        </div>
        <div className={styles.inboxSections} role="group" aria-label="Inbox sections">
          <button
            type="button"
            aria-pressed={active}
            title={
              active
                ? oldestFirst
                  ? "Oldest first. Click to sort newest first."
                  : "Newest first. Click to sort oldest first."
                : undefined
            }
            onClick={() => {
              if (active) setOldestFirst(!oldestFirst);
              setSection("attention");
            }}
          >
            Needs attention <span className={styles.menuCount}>{attention.length}</span>
            {active && <span aria-hidden="true"> {oldestFirst ? "↑" : "↓"}</span>}
          </button>
          <button type="button" aria-pressed={!active} onClick={() => setSection("history")}>
            Run history <span className={styles.menuCount}>{history.length}</span>
          </button>
        </div>
        <div className={styles.inboxList} key={`${active} ${unreadOnly} ${oldestFirst}`}>
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          {!read && !error && unreadOnly && (
            <p role="status" className={styles.inboxEmpty}>
              Loading inbox…
            </p>
          )}
          {(read || !unreadOnly) && !group.length && (
            <p role="status" className={styles.inboxEmpty}>
              {unreadOnly && !unread
                ? "You’re all caught up."
                : active
                  ? unreadOnly
                    ? "No unread requests."
                    : "Nothing needs your attention."
                  : unreadOnly
                    ? "No unread run results."
                    : "No past run results yet."}
            </p>
          )}
          {openedAt !== null && (
            <>
              {(active ? group : group.slice(0, historyLimit)).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={styles.statusMenuTask}
                  {...taskIdMenuProps(item.task.id)}
                  onClick={() => {
                    if (onSelect(item.task.id)) menu.current?.hidePopover();
                  }}
                >
                  <span className={styles.statusMenuTitle} title={item.task.title}>
                    {read && !isInboxItemRead(item, read) && (
                      <span className={styles.inboxDot} role="img" aria-label="Unread" />
                    )}
                    {item.task.title}
                  </span>
                  <span className={styles.statusMenuMeta}>
                    <span>
                      {item.label} · {projects.get(item.task.projectId) ?? "Project"}
                    </span>
                    <time
                      dateTime={new Date(item.time).toISOString()}
                      title={new Date(item.time).toLocaleString()}
                    >
                      {formatAgo(item.time, openedAt)}
                    </time>
                  </span>
                </button>
              ))}
              {!active && group.length > historyLimit && (
                <button type="button" onClick={() => setHistoryLimit((limit) => limit + pageSize)}>
                  Show older tasks
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
