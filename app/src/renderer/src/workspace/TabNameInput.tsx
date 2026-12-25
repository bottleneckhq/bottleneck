import { useEffect, useRef } from "react";

/** Edits a workspace tab's name in place. Leaving the field saves it, and Escape cancels. */
export function TabNameInput({
  name,
  current,
  onRename,
  onClose,
}: {
  name: string;
  current: boolean;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);

  // A shortcut can show another page without moving focus out of the field.
  useEffect(() => {
    if (!current) input.current?.blur();
  }, [current]);

  return (
    <input
      ref={input}
      aria-label="Workspace name"
      defaultValue={name}
      maxLength={60}
      spellCheck={false}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key !== "Enter" && event.key !== "Escape") return;
        // Escape would otherwise also leave the page behind the field.
        event.preventDefault();
        event.stopPropagation();
        cancelled.current = event.key === "Escape";
        event.currentTarget.blur();
      }}
      onBlur={(event) => {
        const next = event.currentTarget.value;
        if (!cancelled.current && next !== name) onRename(next);
        onClose();
      }}
    />
  );
}
