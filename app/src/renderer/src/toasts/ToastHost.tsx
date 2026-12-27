import { useEffect, useRef, useState } from "react";

import { CloseIcon } from "../board/icons";
import { dialogOpen } from "../board/shortcuts";
import styles from "./ToastHost.module.css";
import type { Toast } from "./use-toasts";

const duration = 8_000;

function ToastCard({
  toast,
  paused,
  onDismiss,
  onOpenTask,
}: {
  toast: Toast;
  paused: boolean;
  onDismiss: (id: string) => void;
  onOpenTask: (taskId: string) => boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const countdown = useRef({ toast, remaining: duration });
  const waiting = paused || hovered || focused;
  const { taskId } = toast;

  useEffect(() => {
    if (countdown.current.toast !== toast) countdown.current = { toast, remaining: duration };
    if (waiting) return;
    const clock = countdown.current;
    const start = performance.now();
    const timer = window.setTimeout(() => onDismiss(toast.id), clock.remaining);
    return () => {
      window.clearTimeout(timer);
      clock.remaining = Math.max(0, clock.remaining - (performance.now() - start));
    };
  }, [toast, waiting, onDismiss]);

  return (
    <li
      className={styles.card}
      data-attention={toast.attention || undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <div className={styles.content}>
        <strong>{toast.message}</strong>
        {toast.description && <p title={toast.description}>{toast.description}</p>}
        {taskId && (
          <button
            type="button"
            className={styles.open}
            onClick={() => {
              if (onOpenTask(taskId)) onDismiss(toast.id);
            }}
          >
            Open task
          </button>
        )}
      </div>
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
  onDismiss,
  onOpenTask,
}: {
  toasts: readonly Toast[];
  announcement: Toast | undefined;
  onDismiss: (id: string) => void;
  onOpenTask: (taskId: string) => boolean;
}) {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const sync = () => setPaused(dialogOpen());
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
    sync();
    return () => observer.disconnect();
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
              onDismiss={onDismiss}
              onOpenTask={onOpenTask}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
