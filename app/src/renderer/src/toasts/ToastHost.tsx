import { useEffect, useRef, useState } from "react";

import { CloseIcon } from "../board/icons";
import { dialogOpen } from "../board/shortcuts";
import styles from "./ToastHost.module.css";
import type { Toast } from "./use-toasts";

function ToastCard({
  toast,
  paused,
  durationMs,
  canOpenTask,
  onOpenTask,
  onDismiss,
}: {
  toast: Toast;
  paused: boolean;
  durationMs: number;
  /** Whether the task is still on the board; an archived one can't be opened. */
  canOpenTask: (taskId: string) => boolean;
  /** Returns false when the user chose to stay on unsaved changes. */
  onOpenTask: (taskId: string) => boolean;
  onDismiss: (id: string) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const countdown = useRef({ toast, elapsed: 0 });
  const waiting = paused || hovered || focused;
  const { taskId } = toast;
  const content = (
    <>
      <strong>{toast.message}</strong>
      {toast.description && (
        <span className={styles.description} title={toast.description}>
          {toast.description}
        </span>
      )}
    </>
  );

  useEffect(() => {
    if (countdown.current.toast !== toast) countdown.current = { toast, elapsed: 0 };
    if (waiting) return;
    const clock = countdown.current;
    const start = performance.now();
    const timer = window.setTimeout(
      () => onDismiss(toast.id),
      Math.max(0, durationMs - clock.elapsed),
    );
    return () => {
      window.clearTimeout(timer);
      clock.elapsed += performance.now() - start;
    };
  }, [toast, waiting, durationMs, onDismiss]);

  return (
    <li
      className={styles.card}
      data-toast-card={toast.id}
      data-attention={toast.attention || undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      {taskId && canOpenTask(taskId) ? (
        <button
          type="button"
          className={`${styles.content} ${styles.open}`}
          onClick={() => {
            if (onOpenTask(taskId)) onDismiss(toast.id);
          }}
        >
          {content}
        </button>
      ) : (
        <div className={styles.content}>{content}</div>
      )}
      <button
        type="button"
        className={styles.close}
        aria-label={`Dismiss notification: ${toast.message}`}
        onClick={() => onDismiss(toast.id)}
      >
        <CloseIcon />
      </button>
    </li>
  );
}

export function ToastHost({
  toasts,
  announcement,
  durationMs,
  canOpenTask,
  onOpenTask,
  onDismiss,
}: {
  toasts: readonly Toast[];
  announcement: Toast | undefined;
  durationMs: number;
  /** Whether the task is still on the board; an archived one can't be opened. */
  canOpenTask: (taskId: string) => boolean;
  /** Returns false when the user chose to stay on unsaved changes. */
  onOpenTask: (taskId: string) => boolean;
  onDismiss: (id: string) => void;
}) {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    // A hidden or fully covered window keeps its toasts until the user can see them.
    const sync = () => setPaused(document.hidden || dialogOpen());
    const observer = new MutationObserver((changes) => {
      if (
        changes.some(({ type, target, addedNodes, removedNodes }) =>
          type === "attributes"
            ? target instanceof HTMLDialogElement
            : [...addedNodes, ...removedNodes].some(
                (node) =>
                  node instanceof Element &&
                  (node.matches("dialog") || node.querySelector("dialog")),
              ),
        )
      )
        sync();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  return (
    <div className={styles.host}>
      <div className={styles.announcer} role="status" aria-live="polite" aria-atomic="true">
        {!paused && announcement && (
          <span key={announcement.id}>
            {announcement.message}
            {announcement.description && `. ${announcement.description}`}
          </span>
        )}
      </div>
      {toasts.length > 0 && (
        <ul className={styles.stack} aria-label="Task notifications">
          {toasts.map((toast) => (
            <ToastCard
              key={toast.id}
              toast={toast}
              paused={paused}
              durationMs={durationMs}
              canOpenTask={canOpenTask}
              onOpenTask={onOpenTask}
              onDismiss={onDismiss}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
