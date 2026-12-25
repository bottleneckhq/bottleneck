import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";

import styles from "../App.module.css";
import { CloseIcon } from "./icons";

export function Modal({
  title,
  busy,
  onClose,
  wide = false,
  className = "",
  actions,
  children,
  initialFocusRef,
}: {
  title: string;
  busy: boolean;
  wide?: boolean;
  className?: string | undefined;
  /** Buttons shown in the header, to the left of the close button. */
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  initialFocusRef?: RefObject<HTMLElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // Only a press that both starts and ends on the backdrop dismisses; a text-selection drag
  // that starts inside the dialog and is released outside it must not.
  const pressedBackdrop = useRef(false);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    initialFocusRef?.current?.focus();
    return () => element?.close();
  }, [initialFocusRef]);
  return (
    <dialog
      ref={dialog}
      className={`${styles.modal} ${wide ? styles.modalWide : ""} ${className}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onMouseDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        const dismiss = pressedBackdrop.current && event.target === event.currentTarget;
        pressedBackdrop.current = false;
        if (dismiss && !busy) onClose();
      }}
    >
      <div className={styles.modalHeader}>
        <h2 id={titleId}>{title}</h2>
        <div className={styles.modalHeaderActions}>
          {actions}
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Close dialog"
            disabled={busy}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
      </div>
      {children}
    </dialog>
  );
}
