import { useRef } from "react";

import styles from "../App.module.css";
import { hasCommand } from "./shortcuts";

/** A task's or epic's title, renamed in place. Enter or leaving the field saves it, and Escape cancels. */
export function TaskTitle({
  title,
  value,
  label = "Task title",
  maxLength,
  onChange,
  onSave,
}: {
  title: string;
  /** The title being typed, or null while it isn't being renamed. */
  value: string | null;
  label?: string;
  maxLength?: number;
  onChange: (value: string | null) => void;
  onSave: () => void;
}) {
  const cancelled = useRef(false);

  if (value === null)
    return (
      <h2 className={styles.detailTitle}>
        <button
          type="button"
          className={styles.detailTitleButton}
          title="Click to rename"
          onClick={() => {
            cancelled.current = false;
            onChange(title);
          }}
        >
          {title}
        </button>
      </h2>
    );

  return (
    <input
      className={styles.detailTitleInput}
      data-task-rename
      aria-label={label}
      maxLength={maxLength}
      value={value}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        const saves =
          event.key === "Enter" ||
          (hasCommand(event.nativeEvent) && event.key.toLowerCase() === "s");
        if (!saves && event.key !== "Escape") return;
        // Escape would otherwise also close the page.
        event.preventDefault();
        event.stopPropagation();
        cancelled.current = !saves;
        event.currentTarget.blur();
      }}
      onBlur={() => {
        if (cancelled.current) onChange(null);
        else onSave();
      }}
    />
  );
}
