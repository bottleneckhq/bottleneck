import { useEffect, useId, useMemo, useState } from "react";

import { api } from "../api";
import styles from "../App.module.css";
import { AttentionIcon } from "./icons";
import { inboxItems, readInboxIds } from "./inbox-items";
import { errorMessage, formatAgo } from "./task-display";
import { useTaskIdMenuProps } from "./TaskIdMenu";
import type { BoardState } from "./use-board";
import { useCloseOnFrameFocus } from "./use-close-on-frame-focus";

const pageSize = 50;
const identity = { scope: "app", projectId: null, key: "ui.inboxRead" } as const;

export function Inbox({
  board,
  onSelect,
}: {
  board: BoardState;
  onSelect: (id: string) => boolean;
}) {
  const { tasks, runs, activityPreviews, inboxMenu: menu } = board;
  const items = useMemo(
    () => inboxItems(tasks, runs, activityPreviews),
    [tasks, runs, activityPreviews],
  );
  const [read, setRead] = useState<Set<string> | null>(null);
  const [historyLimit, setHistoryLimit] = useState(pageSize);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const id = useId();
  const taskIdMenuProps = useTaskIdMenuProps();
  useCloseOnFrameFocus(menu, openedAt !== null);

  useEffect(() => {
    let alive = true;
    void api
      .call("settings.get", identity)
      .then(({ setting }) => {
        if (alive) setRead(readInboxIds(setting?.value));
      })
      .catch((reason) => {
        if (alive) setError(errorMessage(reason));
      });
    return () => {
      alive = false;
    };
  }, []);

  async function markRead(itemId?: string) {
    if (!read || saving || (itemId && read.has(itemId))) return;
    const next = new Set(read);
    if (itemId) next.add(itemId);
    else for (const item of items) next.add(item.id);
    setSaving(true);
    setError(null);
    try {
      await api.call("settings.update", { ...identity, value: [...next] });
      setRead(next);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  const unreadItems = items.filter((item) => !read?.has(item.id));
  const unread = unreadItems.length;
  const visible = unreadOnly ? unreadItems : items;
  const label = `Inbox · ${unread} unread`;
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
          setUnreadOnly(false);
        }}
      >
        <div className={styles.inboxHeader}>
          <strong>Inbox</strong>
          <div role="group" aria-label="Filter inbox" className={styles.inboxFilter}>
            <button type="button" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>
              All
            </button>
            <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>
              Unread <span>{unread}</span>
            </button>
          </div>
          <button
            type="button"
            disabled={!read || saving || !unread}
            onClick={() => void markRead()}
          >
            Mark all read
          </button>
        </div>
        <div className={styles.inboxList}>
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          {!visible.length && (
            <p role="status" className={styles.inboxEmpty}>
              {unreadOnly ? "You’re all caught up." : "No requests or run results yet."}
            </p>
          )}
          {openedAt !== null &&
            [true, false].map((active) => {
              const group = visible.filter((item) => item.active === active);
              const heading = active ? "Needs attention" : "Run history";
              return (
                group.length > 0 && (
                  <section key={heading} aria-label={heading}>
                    <h3
                      className={styles.statusMenuHeading}
                      data-status={active ? "needs_input" : "pending_approval"}
                    >
                      {heading}
                      <span className={styles.menuCount}>{group.length}</span>
                    </h3>
                    {(active ? group : group.slice(0, historyLimit)).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={styles.statusMenuTask}
                        {...taskIdMenuProps(item.task.id)}
                        disabled={saving}
                        onClick={() => {
                          menu.current?.hidePopover();
                          if (onSelect(item.task.id)) void markRead(item.id);
                        }}
                      >
                        <span className={styles.statusMenuTitle} title={item.task.title}>
                          {!read?.has(item.id) && (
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
                      <button
                        type="button"
                        onClick={() => setHistoryLimit((limit) => limit + pageSize)}
                      >
                        Show older runs
                      </button>
                    )}
                  </section>
                )
              );
            })}
        </div>
      </div>
    </div>
  );
}
