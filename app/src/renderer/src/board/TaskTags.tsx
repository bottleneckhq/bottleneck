import { MAX_TAG_LENGTH } from "#schema";
import { useRef, useState } from "react";

import styles from "../App.module.css";
import { cleanTags } from "../../../shared/task-tags";
import { hasCommand } from "./shortcuts";
import { TagIcon } from "./icons";

export function AddTagButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={styles.iconButton}
      aria-label="Add a tag"
      disabled={disabled}
      title="Add a tag"
      onClick={onClick}
    >
      <TagIcon />
    </button>
  );
}

export function TagFields({
  tags,
  disabled,
  onChange,
  adding,
  onClose,
}: {
  tags: string[];
  disabled: boolean;
  onChange: (tags: string[]) => void;
  adding: boolean;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  // Removing the focused field can blur it, which must not add a cancelled tag.
  const cancelled = useRef(false);

  function add() {
    if (disabled) return;
    // A pasted list adds several tags at once.
    const next = cleanTags([
      ...tags,
      ...text.split(",").map((tag) => tag.trim().slice(0, MAX_TAG_LENGTH)),
    ]);
    setText("");
    if (next.length !== tags.length) onChange(next);
  }

  if (!tags.length && !adding) return null;

  return (
    <div className={styles.tagEditor} role="group" aria-label="Tags">
      {adding && (
        <div className={styles.tagInputRow}>
          <input
            className={styles.tagInput}
            aria-label="New tag"
            placeholder="Tag, then Enter"
            autoFocus
            onFocus={() => {
              cancelled.current = false;
            }}
            value={text}
            // Stays focused while the previous tag saves.
            readOnly={disabled}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") {
                // Close the field, not the dialog or task around it.
                event.preventDefault();
                event.stopPropagation();
                cancelled.current = true;
                setText("");
                onClose();
              } else if (hasCommand(event.nativeEvent)) {
                // Submitting the surrounding form includes the tag being typed.
                if (event.key === "Enter" || event.key.toLowerCase() === "s") add();
              } else if (event.key === "Enter" || event.key === ",") {
                event.preventDefault();
                add();
              }
            }}
            onBlur={() => {
              if (cancelled.current || disabled) return;
              add();
              onClose();
            }}
          />
        </div>
      )}
      {tags.map((tag) => (
        <span key={tag} className={styles.tag} title={tag}>
          <span className={styles.tagText}>{tag}</span>
          <button
            type="button"
            className={styles.tagRemove}
            aria-label={`Remove tag ${tag}`}
            disabled={disabled}
            onClick={() => onChange(tags.filter((item) => item !== tag))}
          >
            ×
          </button>
        </span>
      ))}
    </div>
  );
}
